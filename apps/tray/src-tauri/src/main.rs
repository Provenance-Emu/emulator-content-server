// Prevents a console window from opening alongside the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg_attr(debug_assertions, allow(dead_code))]
mod app_update;
mod cli_tools;
mod companion_apps;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod desktop_update;
mod downloads;
mod icloud_reader;
mod local_endpoint;
mod local_owner;
mod navigation;
mod service;
mod setup;
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

type LocalState = Mutex<local_endpoint::Verifications>;
#[derive(Default)]
struct SetupState(Mutex<()>);
fn require_library_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window
        .url()
        .is_ok_and(|url| navigation::trusted_library(window.label(), &url))
    {
        Ok(())
    } else {
        Err("Folder dialogs require the bundled library window.".into())
    }
}
#[tauri::command]
async fn managed_endpoint(window: tauri::WebviewWindow) -> Result<serde_json::Value, String> {
    require_library_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        require_library_window(&window)?;
        let state = window.state::<LocalState>();
        let mut state = state
            .lock()
            .map_err(|_| "Local service verification is unavailable.")?;
        Ok(state.endpoint())
    })
    .await
    .map_err(|_| "Local service verification is unavailable.".to_string())?
}
#[tauri::command]
async fn install_local_server(window: tauri::WebviewWindow) -> Result<String, String> {
    require_library_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        require_library_window(&window)?;
        let state = window.state::<SetupState>();
        let _installing = state
            .0
            .try_lock()
            .map_err(|_| "Local setup is already running.")?;
        let home = window
            .path()
            .home_dir()
            .map_err(|_| "Your home folder is unavailable.")?;
        setup::install(&home)
    })
    .await
    .map_err(|_| "Local setup could not finish.".to_string())?
}
#[tauri::command]
async fn reveal_local_setup_code(
    window: tauri::WebviewWindow,
    verification_id: String,
) -> Result<(), String> {
    require_library_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let current = local_endpoint::current()?;
        {
            let state = window.state::<LocalState>();
            let mut state = state
                .lock()
                .map_err(|_| "Local service verification is unavailable.")?;
            if !state.validate(&verification_id, Some(&current)) {
                return Err("Verify the local service again before finding its setup code.".into());
            }
        }
        let path = current.mac_setup_code_path()?;
        require_library_window(&window)?;
        tauri_plugin_opener::reveal_item_in_dir(path).map_err(|_| {
            "The setup code file is unavailable. It is removed after owner setup.".into()
        })
    })
    .await
    .map_err(|_| "The setup code file could not be located.".to_string())?
}
/// Signs the bundled windows in to this computer's own server. `null` means it offers no
/// local sign-in, and the ordinary sign-in form is what to show.
#[tauri::command]
async fn local_owner_session(
    window: tauri::WebviewWindow,
    origin: String,
) -> Result<Option<serde_json::Value>, String> {
    let trusted = |window: &tauri::WebviewWindow| {
        window.url().is_ok_and(|url| {
            navigation::trusted_library(window.label(), &url)
                || navigation::trusted_status(window.label(), &url)
        })
    };
    if !trusted(&window) {
        return Err("Local sign-in requires a bundled window.".into());
    }
    let prepared = tauri::async_runtime::spawn_blocking(local_owner::prepare)
        .await
        .map_err(|_| "Local service verification is unavailable.".to_string())??;
    let Some((server, key)) = prepared else {
        return Ok(None);
    };
    // The page says which server it is showing only so nothing is minted for another one.
    // It is compared here and never used as a destination.
    if server.origin() != origin {
        return Ok(None);
    }
    let session = local_owner::exchange(&server.origin(), key).await?;
    // The window may have navigated while the server answered.
    if !trusted(&window) {
        return Err("Local sign-in requires a bundled window.".into());
    }
    Ok(session)
}
#[tauri::command]
async fn validate_managed_selection(
    window: tauri::WebviewWindow,
    verification_id: String,
) -> Result<bool, String> {
    require_library_window(&window)?;
    if verification_id.len() > 64 {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        require_library_window(&window)?;
        let current = local_endpoint::current().ok();
        let state = window.state::<LocalState>();
        let mut state = state
            .lock()
            .map_err(|_| "Local service verification is unavailable.")?;
        Ok(state.validate(&verification_id, current.as_ref()))
    })
    .await
    .map_err(|_| "Local service verification is unavailable.".to_string())?
}
#[tauri::command]
async fn choose_managed_directory(
    window: tauri::WebviewWindow,
    verification_id: String,
    purpose: String,
) -> Result<Option<String>, String> {
    require_library_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        require_library_window(&window)?;
        let state = window.state::<LocalState>();
        let mut state = state
            .lock()
            .map_err(|_| "Local service verification is unavailable.")?;
        let result = local_endpoint::choose_verified(
            &mut state,
            &verification_id,
            &purpose,
            || local_endpoint::current().ok(),
            || {
                require_library_window(&window)?;
                let title = if purpose == "library-folder" {
                    "Add library folder"
                } else {
                    "Add upload destination"
                };
                window
                    .dialog()
                    .file()
                    .set_parent(&window)
                    .set_title(title)
                    .blocking_pick_folder()
                    .map(|path| {
                        path.into_path()
                            .map_err(|_| "The selected folder path is unavailable.".into())
                            .and_then(|path| {
                                path.into_os_string()
                                    .into_string()
                                    .map_err(|_| "The selected folder path is unavailable.".into())
                            })
                    })
                    .transpose()
            },
        )?;
        require_library_window(&window)?;
        Ok(result)
    })
    .await
    .map_err(|_| "Local service verification is unavailable.".to_string())?
}

async fn service_command(action: service::Action) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || service::execute(action))
        .await
        .map_err(|_| "The local service command failed.".to_string())?
}

#[tauri::command]
async fn service_status(window: tauri::WebviewWindow) -> Result<String, String> {
    require_status_window(&window)?;
    service_command(service::Action::Status).await
}

#[tauri::command]
async fn service_start(window: tauri::WebviewWindow) -> Result<String, String> {
    require_status_window(&window)?;
    service_command(service::Action::Start).await
}

#[tauri::command]
async fn service_stop(window: tauri::WebviewWindow) -> Result<String, String> {
    require_status_window(&window)?;
    service_command(service::Action::Stop).await
}

#[tauri::command]
async fn service_restart(window: tauri::WebviewWindow) -> Result<String, String> {
    require_status_window(&window)?;
    service_command(service::Action::Restart).await
}

#[tauri::command]
async fn service_repair(window: tauri::WebviewWindow) -> Result<String, String> {
    require_status_window(&window)?;
    let home = window
        .path()
        .home_dir()
        .map_err(|_| "Your home folder is unavailable.")?;
    tauri::async_runtime::spawn_blocking(move || service::repair(&home))
        .await
        .map_err(|_| "The local service repair could not finish.".to_string())?
}

#[tauri::command]
async fn install_cli_tools(window: tauri::WebviewWindow) -> Result<bool, String> {
    require_status_window(&window)?;
    let home = window
        .path()
        .home_dir()
        .map_err(|_| "Your home folder is unavailable.")?;
    tauri::async_runtime::spawn_blocking(move || cli_tools::install(&home))
        .await
        .map_err(|_| "CLI tools installation could not finish.".to_string())?
}

fn require_status_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window
        .url()
        .is_ok_and(|url| navigation::trusted_status(window.label(), &url))
    {
        Ok(())
    } else {
        Err("Local service controls require the bundled status window.".into())
    }
}

// Keep a native menu available even if a hidden webview fails to load or its
// first IPC request fails. The status page may replace it with live controls.
fn install_startup_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let library = MenuItem::with_id(app, "startup-library", "Open library", true, None::<&str>)?;
    let status = MenuItem::with_id(
        app,
        "startup-status",
        "Server status and settings",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "startup-quit", "Quit", true, None::<&str>)?;
    let cli = MenuItem::with_id(
        app,
        "startup-cli-tools",
        "Install CLI Tools…",
        setup::available(),
        None::<&str>,
    )?;
    // These two work with no interface at all, which is when they are needed most.
    let restart = MenuItem::with_id(
        app,
        "startup-service-restart",
        "Start or restart local service",
        true,
        None::<&str>,
    )?;
    let repair = MenuItem::with_id(
        app,
        "startup-service-repair",
        "Repair local service…",
        cfg!(target_os = "macos"),
        None::<&str>,
    )?;
    let menu = Menu::with_items(
        app,
        &[
            &library,
            &status,
            &PredefinedMenuItem::separator(app)?,
            &restart,
            &repair,
            &cli,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    companion_apps::install_menu(app.handle(), menu)
}

fn startup_menu_action(app: &tauri::AppHandle, id: &str) {
    if id.starts_with("companion-") {
        let handle = app.clone();
        let id = id.to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(Err(error)) = companion_apps::menu_action(&handle, &id) {
                handle
                    .dialog()
                    .message(error)
                    .title("Companion apps")
                    .show(|_| {});
            }
        });
        return;
    }
    if id == "startup-service-restart" || id == "startup-service-repair" {
        let handle = app.clone();
        let repair = id == "startup-service-repair";
        tauri::async_runtime::spawn(async move {
            let home = handle.path().home_dir();
            let result = tauri::async_runtime::spawn_blocking(move || {
                if repair {
                    service::repair(&home.map_err(|_| "Your home folder is unavailable.")?)
                } else {
                    service::execute(service::Action::Restart)
                }
            })
            .await
            .unwrap_or_else(|_| Err("The local service command could not finish.".into()));
            let (message, kind) = match result.as_deref() {
                Ok("running" | "starting" | "boot-running") => (
                    "The local service is starting.".to_string(),
                    tauri_plugin_dialog::MessageDialogKind::Info,
                ),
                Ok(_) => (
                    "The local service is not running yet. Open Server status and settings for the reason.".to_string(),
                    tauri_plugin_dialog::MessageDialogKind::Warning,
                ),
                Err(error) => (
                    error.to_string(),
                    tauri_plugin_dialog::MessageDialogKind::Error,
                ),
            };
            handle
                .dialog()
                .message(message)
                .title("Local service")
                .kind(kind)
                .show(|_| {});
        });
        return;
    }
    if id == "startup-cli-tools" {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let home = handle
                .path()
                .home_dir()
                .map_err(|_| "Your home folder is unavailable.".to_string());
            let result = match home {
                Ok(home) => tauri::async_runtime::spawn_blocking(move || cli_tools::install(&home))
                    .await
                    .unwrap_or_else(|_| Err("CLI tools installation could not finish.".into())),
                Err(error) => Err(error),
            };
            let (message, kind) = match result {
                Ok(true) => ("Installed ecs and ecs-plugins. Open a new Terminal window to use them.".to_string(),
                    tauri_plugin_dialog::MessageDialogKind::Info),
                Ok(false) => ("Installed ecs and ecs-plugins in ~/.local/bin. Add that folder to your shell PATH.".to_string(),
                    tauri_plugin_dialog::MessageDialogKind::Info),
                Err(error) => (error, tauri_plugin_dialog::MessageDialogKind::Error),
            };
            handle
                .dialog()
                .message(message)
                .title("Install CLI Tools")
                .kind(kind)
                .show(|_| {});
        });
        return;
    }
    let label = match id {
        "startup-library" => "library",
        "startup-status" => "status",
        "startup-quit" => {
            app.exit(0);
            return;
        }
        _ => return,
    };
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// The native shell owns OS services, application discovery, and the tray menu.
fn main() {
    tauri::Builder::default()
        .manage(LocalState::default())
        .manage(SetupState::default())
        .on_menu_event(|app, event| startup_menu_action(app, event.id().as_ref()))
        .setup(|app| {
            app.manage(companion_apps::State::new(app.handle()));
            install_startup_menu(app)?;
            companion_apps::refresh(app.handle());
            icloud_reader::supervise();
            // Build only the two configured windows, with explicit denial of popup inheritance.
            for config in app.config().app.windows.clone() {
                tauri::WebviewWindowBuilder::from_config(app, &config)?
                    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                    .on_download(|webview, event| {
                        if let tauri::webview::DownloadEvent::Requested { url, destination } = event
                        {
                            let Ok(document) = webview.url() else {
                                return false;
                            };
                            let Ok(directory) = webview.app_handle().path().download_dir() else {
                                return false;
                            };
                            // Wry picks a non-colliding filename. Also reject existing
                            // directory entries such as dangling symlinks before handing
                            // its native downloader a destination.
                            return downloads::allowed(
                                webview.label(),
                                &document,
                                &url,
                                destination,
                                &directory,
                            ) && destination
                                .symlink_metadata()
                                .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound);
                        }
                        true
                    })
                    .build()?;
            }
            // A build made with an update key uses the signed manifest on every platform.
            // One made without it keeps the earlier macOS nightly updater.
            #[cfg(not(debug_assertions))]
            if app_update::enabled() {
                app.handle().plugin(app_update::plugin())?;
                app_update::start(app.handle().clone());
            }
            #[cfg(all(target_os = "macos", target_arch = "aarch64", not(debug_assertions)))]
            if !app_update::enabled() {
                desktop_update::start(app.handle().clone());
            }
            Ok(())
        })
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("trusted-navigation")
                .on_navigation(|webview, url| {
                    navigation::trusted_status(webview.label(), url)
                        || navigation::trusted_library(webview.label(), url)
                })
                .build(),
        )
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_update::desktop_update_status,
            service_status,
            service_start,
            service_stop,
            service_restart,
            service_repair,
            local_owner_session,
            install_cli_tools,
            managed_endpoint,
            install_local_server,
            reveal_local_setup_code,
            choose_managed_directory,
            validate_managed_selection,
            companion_apps::companion_apps,
            companion_apps::open_companion_app,
            companion_apps::install_companion_app,
            companion_apps::install_live_tray_menu,
            companion_apps::set_live_tray_tooltip
        ])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .build(tauri::generate_context!())
        .expect("the tray application failed to start")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::TrayIconEvent(event) = &event {
                companion_apps::on_tray_click(app, event);
            }
            // The tray starts hidden, but reopening it from Finder/Dock must
            // reveal a window after both windows have been closed (hidden).
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                if let Some(library) = app.get_webview_window("library") {
                    let _ = library.show();
                    let _ = library.set_focus();
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
