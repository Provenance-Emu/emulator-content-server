//! Keeps the desktop app current on macOS, Windows, and a Linux AppImage.
//!
//! A build made with an update key checks its channel's signed manifest every hour, installs
//! what it finds, and restarts. The key, the channel, and the commit are fixed at build time,
//! so a development build, or one made without the key, never updates itself.
use semver::Version;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri_plugin_updater::UpdaterExt;

const REPOSITORY: &str = "Provenance-Emu/emulator-content-server";
/// The name of the signed manifest attached to the nightly release and to each tagged one.
const MANIFEST: &str = "desktop-update.json";
const KEY: Option<&str> = option_env!("ECS_UPDATER_PUBKEY");
const CHANNEL: Option<&str> = option_env!("ECS_DESKTOP_CHANNEL");
const COMMIT: Option<&str> = option_env!("GITHUB_SHA");
/// The tag a release build was made from, such as `v0.1.7-alpha.1`. The installer's own
/// version cannot carry `-alpha.1` on Windows, so it is recorded separately.
const RELEASE: Option<&str> = option_env!("ECS_DESKTOP_RELEASE");

#[derive(Clone, Copy, Debug, PartialEq)]
enum Channel {
    Nightly,
    Release,
}

fn channel(key: Option<&str>, channel: Option<&str>, commit: Option<&str>) -> Option<Channel> {
    if key.is_none_or(|key| key.trim().is_empty()) {
        return None;
    }
    match channel {
        // A nightly keeps one version number, so it is told apart by its commit.
        Some("nightly") if commit.is_some_and(|commit| commit.len() == 40) => {
            Some(Channel::Nightly)
        }
        Some("release") => Some(Channel::Release),
        _ => None,
    }
}

/// Whether this build updates itself. When it does not, the caller leaves the plugin out.
pub fn enabled() -> bool {
    #[cfg(target_os = "linux")]
    if std::env::var_os("APPIMAGE").is_none() {
        return false; // DEB installs are managed by the package manager.
    }
    channel(KEY, CHANNEL, COMMIT).is_some()
}

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R, tauri_plugin_updater::Config> {
    tauri_plugin_updater::Builder::new()
        .pubkey(KEY.unwrap_or_default())
        .build()
}

/// A nightly manifest carries the commit as build metadata: `0.1.6+<commit>`.
fn nightly_differs(installed: &str, published: &Version) -> bool {
    let published = published.build.as_str();
    published.len() == 40 && published != installed
}

/// The version a release build compares against: its tag when it was built from one.
fn installed_release(tag: Option<&str>, packaged: &Version) -> Version {
    tag.and_then(|tag| Version::parse(tag.trim().trim_start_matches('v')).ok())
        .unwrap_or_else(|| packaged.clone())
}

/// The manifest of the newest tagged release that has one. Pre-releases are offered only to
/// someone already running a pre-release.
fn release_manifest(releases: &serde_json::Value, installed: &Version) -> Option<String> {
    releases
        .as_array()?
        .iter()
        .filter(|release| release["draft"] != true)
        .filter(|release| release["prerelease"] != true || !installed.pre.is_empty())
        .filter_map(|release| {
            let version = Version::parse(release["tag_name"].as_str()?.strip_prefix('v')?).ok()?;
            let url = release["assets"]
                .as_array()?
                .iter()
                .find(|asset| asset["name"] == MANIFEST)?["browser_download_url"]
                .as_str()?;
            Some((version, url.to_owned()))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, url)| url)
}

async fn releases() -> Result<serde_json::Value, String> {
    let response = reqwest::Client::new()
        .get(format!(
            "https://api.github.com/repos/{REPOSITORY}/releases?per_page=100"
        ))
        .header("User-Agent", "emulation-server-desktop")
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("release list answered {}", response.status()));
    }
    let body = response.bytes().await.map_err(|error| error.to_string())?;
    serde_json::from_slice(&body).map_err(|error| error.to_string())
}

async fn install(app: &tauri::AppHandle, channel: Channel) -> Result<bool, String> {
    let installed = installed_release(RELEASE, &app.package_info().version);
    let endpoint = match channel {
        Channel::Nightly => {
            format!("https://github.com/{REPOSITORY}/releases/download/nightly/{MANIFEST}")
        }
        Channel::Release => match release_manifest(&releases().await?, &installed) {
            Some(url) => url,
            None => return Err("No compatible release manifest".into()),
        },
    };
    let endpoint = endpoint.parse().map_err(|_| "invalid manifest address")?;
    let mut builder = app
        .updater_builder()
        .timeout(Duration::from_secs(180))
        .endpoints(vec![endpoint])
        .map_err(|error| error.to_string())?;
    builder = match channel {
        Channel::Nightly => {
            let commit = COMMIT.unwrap_or_default();
            builder
                .version_comparator(move |_, published| nightly_differs(commit, &published.version))
        }
        Channel::Release => {
            builder.version_comparator(move |_, published| published.version > installed)
        }
    };
    let updater = builder.build().map_err(|error| error.to_string())?;
    let Some(update) = updater.check().await.map_err(|error| error.to_string())? else {
        return Ok(false);
    };
    // The download is checked against the key built into this app before anything is replaced.
    set_phase("downloading");
    let bytes = update
        .download(|_, _| {}, || set_phase("verifying"))
        .await
        .map_err(|error| error.to_string())?;
    set_phase("installing");
    update.install(bytes).map_err(|error| error.to_string())?;
    Ok(true)
}

// The timer and the library window wake the same worker. Never run two installers.
#[derive(Clone, Copy)]
struct State {
    phase: &'static str,
    checked: Option<u64>,
    failed_at: Option<&'static str>,
}

impl State {
    fn request(&mut self) -> bool {
        if !matches!(self.phase, "current" | "failed") {
            return false;
        }
        self.failed_at = None;
        self.phase = "checking";
        true
    }
}

static STATE: Mutex<State> = Mutex::new(State {
    phase: "checking",
    checked: None,
    failed_at: None,
});
static WAKE: Condvar = Condvar::new();

fn set_phase(phase: &'static str) {
    STATE.lock().unwrap().phase = phase;
}

#[tauri::command]
pub fn desktop_update_status(
    window: tauri::WebviewWindow,
    check: bool,
) -> Result<serde_json::Value, String> {
    super::require_library_window(&window).or_else(|_| super::require_status_window(&window))?;
    let channel = if cfg!(debug_assertions) || !enabled() {
        None
    } else {
        channel(KEY, CHANNEL, COMMIT)
    };
    let mut state = STATE.lock().unwrap();
    if check && channel.is_some() && state.request() {
        WAKE.notify_one();
    }
    Ok(serde_json::json!({
        "channel": match channel {Some(Channel::Nightly)=>"nightly",Some(Channel::Release)=>"release",None=>"disabled"},
        "installed": RELEASE.filter(|tag| !tag.is_empty()).or(COMMIT),
        "phase": if channel.is_some() {state.phase} else {"disabled"},
        "checked": state.checked,
        "failedAt": state.failed_at,
    }))
}

pub fn start(app: tauri::AppHandle) {
    let Some(channel) = channel(KEY, CHANNEL, COMMIT) else {
        return;
    };
    std::thread::spawn(move || loop {
        let result = tauri::async_runtime::block_on(install(&app, channel));
        if matches!(result, Ok(true)) {
            set_phase("restarting");
            app.request_restart();
            return;
        }
        let mut state = STATE.lock().unwrap();
        state.checked = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()
            .map(|v| v.as_secs());
        // Avoid forwarding transport errors (which may include signed URLs) to the webview.
        let delay = if result.is_err() {
            state.failed_at = Some(state.phase);
            state.phase = "failed";
            600
        } else {
            state.phase = "current";
            3600
        };
        let (mut state, _) = WAKE
            .wait_timeout_while(state, Duration::from_secs(delay), |s| s.phase != "checking")
            .unwrap();
        state.failed_at = None;
        state.phase = "checking";
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn manual_checks_only_wake_an_idle_worker() {
        for phase in [
            "failed",
            "current",
            "checking",
            "downloading",
            "verifying",
            "installing",
            "restarting",
        ] {
            let mut state = State {
                phase,
                checked: None,
                failed_at: None,
            };
            assert_eq!(state.request(), matches!(phase, "failed" | "current"));
            assert!(!state.request());
        }
    }

    const COMMIT_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const COMMIT_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn a_build_without_a_key_or_channel_never_updates() {
        assert_eq!(channel(None, Some("nightly"), Some(COMMIT_A)), None);
        assert_eq!(channel(Some(" "), Some("release"), None), None);
        assert_eq!(channel(Some("key"), None, Some(COMMIT_A)), None);
        assert_eq!(channel(Some("key"), Some("nightly"), None), None);
        assert_eq!(
            channel(Some("key"), Some("nightly"), Some(COMMIT_A)),
            Some(Channel::Nightly)
        );
        assert_eq!(
            channel(Some("key"), Some("release"), None),
            Some(Channel::Release)
        );
    }

    #[test]
    fn a_nightly_updates_only_to_a_different_commit() {
        let published = Version::parse(&format!("0.1.6+{COMMIT_B}")).unwrap();
        assert!(nightly_differs(COMMIT_A, &published));
        assert!(!nightly_differs(COMMIT_B, &published));
        assert!(!nightly_differs(
            COMMIT_A,
            &Version::parse("0.1.7").unwrap()
        ));
    }

    fn release(tag: &str, prerelease: bool, manifest: bool) -> serde_json::Value {
        let assets = if manifest {
            json!([{ "name": MANIFEST, "browser_download_url": format!("https://example.test/{tag}") }])
        } else {
            json!([{ "name": "notes.txt", "browser_download_url": "https://example.test/notes" }])
        };
        json!({ "tag_name": tag, "draft": false, "prerelease": prerelease, "assets": assets })
    }

    #[test]
    fn the_release_channel_reads_the_newest_tagged_release_with_a_manifest() {
        let list = json!([
            release("nightly", true, true),
            release("0.1.9", false, true),
            release("v0.3.0", false, false),
            release("v0.2.0", false, true),
            release("v0.10.0", false, true),
            release("v0.11.0-beta.1", true, true),
        ]);
        let stable = Version::parse("0.1.6").unwrap();
        assert_eq!(
            release_manifest(&list, &stable).as_deref(),
            Some("https://example.test/v0.10.0")
        );
        let testing = Version::parse("0.1.6-alpha.1").unwrap();
        assert_eq!(
            release_manifest(&list, &testing).as_deref(),
            Some("https://example.test/v0.11.0-beta.1")
        );
        assert_eq!(release_manifest(&json!({}), &stable), None);
    }

    #[test]
    fn a_release_build_compares_its_tag_not_the_installer_version() {
        let packaged = Version::parse("0.1.7").unwrap();
        let installed = installed_release(Some("v0.1.7-alpha.1"), &packaged);
        assert_eq!(installed, Version::parse("0.1.7-alpha.1").unwrap());
        assert!(Version::parse("0.1.7-alpha.2").unwrap() > installed);
        assert!(Version::parse("0.1.7").unwrap() > installed);
        assert!(!installed.pre.is_empty());
        assert_eq!(installed_release(None, &packaged), packaged);
        assert_eq!(
            installed_release(Some("not a version"), &packaged),
            packaged
        );
    }
}
