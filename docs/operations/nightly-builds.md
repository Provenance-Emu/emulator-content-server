# Nightly installation and testing

Download from the stable [nightly release](https://github.com/Provenance-Emu/emulator-content-server/releases/tag/nightly). CI refreshes the server packages and desktop installers after the nightly matrix passes. The release notes link the exact source commit and build run. A failed matrix leaves the previous nightly in place. Each published commit is also kept under a dated tag such as `nightly-2026.12.07`; the ten most recent stay on the [releases page](https://github.com/Provenance-Emu/emulator-content-server/releases) and the [website](https://provenance-emu.com/emulator-content-server/#install). The Swift client SDK is released separately under plain version tags such as `0.1.8`. Back up your data before upgrading. Restoring that backup is required to downgrade a database.

## Install with one command

On Apple Silicon macOS or Linux x64, paste this in Terminal.

```sh
curl -qfsSL https://raw.githubusercontent.com/Provenance-Emu/emulator-content-server/main/scripts/install-server.sh | bash
```

On Windows x64, paste this in PowerShell.

```powershell
& ([ScriptBlock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/Provenance-Emu/emulator-content-server/main/scripts/install-server.ps1')))
```

Choose **Nightly** or **Release**. Release selects the most recent tagged server package for your platform when one is available. On macOS, choose **Login** or **Boot before login**. The boot option requests administrator authorization once and runs the server under your own account after the startup disk unlocks. To select it explicitly, append `-s -- nightly server --boot` to the `bash` command. This also converts an existing portable login service and keeps its data directory and server arguments.

The installer verifies the download and offers the desktop app if the selected build includes one and your session supports it. On Linux, run as your own user with systemd and Python 3 available. A headless Linux install enables systemd lingering when the account has permission so the server can stay up after logout.

Open <http://127.0.0.1:8473/ui/> on the host and use the one-time setup code from the file named by the installer. Running the installer again uses the existing service and app, and can install the app on its own. For upgrades, use **Settings → Updates** or the [upgrade instructions](#upgrades-and-maintainer-operation).

For a read-only diagnostic report, append `-s -- doctor` to `bash` on macOS or Linux, or append `-Doctor` to the PowerShell command. The report shows the service, whether the server answers, the installed app, and paths to any pending setup code and server log.

To install a fresh headless nightly without prompts, append `-s -- nightly server` to `bash` on macOS or Linux, or `-Channel nightly -Components server` to the PowerShell command.

## Choose a download

| System | Standalone server (includes Node and web UI) | Desktop app |
| --- | --- | --- |
| Linux x64 | `Emulation-Server-nightly-linux-x64.tar.gz` | `Emulation-Server-nightly-linux-x64.deb` or `.AppImage` |
| Windows x64 | `Emulation-Server-nightly-windows-x64.zip` | `Emulation-Server-nightly-windows-x64.msi` |
| macOS Apple Silicon | `Emulation-Server-nightly-macos-arm64.tar.gz` | `Emulation-Server-nightly-macos-arm64.dmg` |

No source checkout, pnpm, Rust or separate Node installation is needed for the server archive. Intel macOS, ARM Linux/Windows and other distributions are not verified by this matrix. Linux packages are built on Ubuntu 24.04. Server builds contain no emulator cores, ROMs, BIOS files or personal libraries; optional cores are installed separately.

Download `SHA256SUMS.txt` from the same release and verify the file before extraction. Linux: `sha256sum --ignore-missing --check SHA256SUMS.txt`. macOS: `shasum -a 256 --check --ignore-missing SHA256SUMS.txt`. On Windows, use `Get-FileHash .\Emulation-Server-nightly-windows-x64.zip -Algorithm SHA256` and compare the full digest to its line in `SHA256SUMS.txt`. Files are replaced in place, so if verification fails during a refresh, download both again. Checksums verify download integrity; they are not code signatures.

## Start the server

On Apple Silicon Macs, the desktop app opens a setup guide on first launch. Choose **Set up this computer** to download and configure the server, or use an existing local installation. The steps below are for the standalone server archive and headless installations.

On macOS/Linux, extract your platform archive in Terminal (replace the filename for your system):

```sh
tar -xzf Emulation-Server-nightly-macos-arm64.tar.gz
cd Emulation-Server-nightly-macos-arm64
./ecs serve --data "$HOME/EmulationServerData" --host 127.0.0.1
```

On Windows, open PowerShell in your Downloads directory:

```powershell
Expand-Archive .\Emulation-Server-nightly-windows-x64.zip -DestinationPath .
cd .\Emulation-Server-nightly-windows-x64
.\ecs.cmd serve --data "$env:LOCALAPPDATA\EmulationServerData" --host 127.0.0.1
```

Open <http://127.0.0.1:8473/ui/>. The first run prints a one-time setup token; enter it privately in setup to create the owner account. Add a collection and scan a folder you own, or upload a small file. Keep the data directory outside the extracted application so upgrades preserve your collection. Stop with Ctrl+C. For LAN access, services, backup and remote TLS configuration, follow the [installation guide](install.md) and [service guide](service.md). The portable launcher runs all CLI commands; use `./ecs --help` or `.\ecs.cmd --help`.

## Desktop app

On macOS, open the DMG and drag Emulation Server to Applications. Open the app and follow the setup guide. Choose **Set up this computer** for a local library or **Connect to another computer** for an existing server. The guide covers your account, library, games, suggested emulators and optional library helpers. **Finish later** saves your progress. Reopen **Setup guide** from the sidebar whenever you need it.

On Windows, run the MSI. On Linux, install the DEB with your package manager or make the AppImage executable and run it on a tray-capable desktop. On Windows and Linux, start the standalone server separately or connect to an existing server.

Signed Apple Silicon nightlies installed in Applications check for updates at launch and hourly while the app is running. The app verifies the new build, installs it, and relaunches. An older desktop build needs a one-time installation from the downloads page to enable this.

**Settings → Updates → Desktop app updates** shows the installed build, last check, and available installer date. Windows and Linux check for a new installer while the library window is open. Use the downloads page to install it. The server's **Automatic** setting controls updates to the server and its bundled web interface.

A nightly whose jobs fail or are cancelled, for example because no Mac runner was available, has its failed jobs run again automatically, twice at most (`.github/workflows/nightly-retry.yml`).

### Desktop updates on every platform

Open **Status and settings** from the tray or **Settings › Updates** in the desktop library. **Check and install now** starts the same native updater as the hourly check, even when the content server is offline. The display shows the installed build, channel, last completed check, and whether a failure occurred during the feed check, download, signature verification, or installation. Failed checks retry in ten minutes. A successful update restarts the app. Server update settings are separate.

Once the update key below is set, each desktop build updates itself on macOS, on Windows, and from a Linux AppImage. A nightly follows the nightly builds; a build made for a tagged release follows the newest tagged release, and takes a pre-release only when it is one itself. The app checks at launch and hourly, verifies the download against the public key built into it, installs it, and relaunches. On Windows the installer runs briefly. A Linux DEB install does not update itself; use the package from the downloads page. A build made without the key behaves as described above.

The publishing job attaches `desktop-update.json` to the release. It lists, for each platform, the file to download and its signature (`scripts/desktop-update-manifest.mjs`). On macOS the file is the notarized app as `ecs-desktop-macos-arm64.app.tar.gz`.

To turn this on, make one key pair and store it. The private key never goes in the repository:

```sh
pnpm --filter @ecs/tray tauri signer generate -w ~/.tauri/ecs-updater.key
gh variable set ECS_UPDATER_PUBKEY < ~/.tauri/ecs-updater.key.pub
gh secret set ECS_UPDATER_PRIVATE_KEY < ~/.tauri/ecs-updater.key
gh secret set ECS_UPDATER_PRIVATE_KEY_PASSWORD
```

Keep a copy of the private key and its password somewhere safe. If it is lost, installed apps cannot be given a new key: everyone has to install once more from the downloads page. The first build after the key is set still arrives the old way; builds after that use the manifest.

Linux and Windows nightly desktop installers are unsigned. When macOS signing is enabled, the macOS desktop installer is Developer ID signed and Apple notarized from the same commit as the server archives. Repositories with signing disabled retain their last notarized DMG and can download the unsigned desktop build as a workflow test artifact.

When the signing certificate expires, the signing job fails and nothing is published. On a Mac whose login keychain holds a valid Developer ID Application certificate, run `scripts/rotate-macos-signing-secret.sh`. It picks the certificate that expires last, packs it alone under a password made for the occasion, and replaces `ECS_MACOS_SIGNING_P12` and `ECS_MACOS_SIGNING_PASSWORD` in the `nightly-macos-signing` environment. `--dry-run` uploads nothing. Then re-run the failed job.

## What CI proves and what to test

Every server archive is extracted into a clean temporary directory on its native OS/architecture, then tested using its bundled Node runtime: launcher help, SQLite initialization, `/health`, `/ui/`, referenced JavaScript/CSS assets and `doctor`. Desktop jobs run interface checks, generated native service/process tests, and package the installers. CI verifies every archive/installer checksum before publishing the complete set.

Interactive desktop installation, real hardware, emulator playback and app-to-server integration still need tester coverage. Start with a temporary data directory and a small lawful test file. Check setup, folder scanning/upload, browser library access, restart/persistence, and connection from your app. Record the `BUILD.json` commit (or release source commit for desktop), platform, steps and expected/actual behavior in a GitHub issue. Never post tokens, credentials, private game files or your database.

## Upgrades and maintainer operation

In a portable package that includes the updater, sign in as the server owner
and open **Settings → Updates**. Choose **Release** for tagged server builds
(including tagged alphas during pre-release) or **Nightly** for the moving
nightly build. **Off** disables checks. **Manual** checks hourly and offers
**Update now**, **Later** (24 hours), or **Skip this version**. **Automatic**
checks hourly and installs eligible builds even when the web UI is closed.
The server keeps serving during download and restarts to activate the verified
archive. If the new build fails to start, the launcher restores the previous
build and its pre-update catalog.

**Settings → Updates** shows the server build date, last completed check, available build, and recent installations and rollbacks. History begins when an update-aware build records activity. If the exact installation time is unknown, the first entry shows when the build was first observed.

For unattended operation, keep the extracted launcher in a permanent
location and install the per-user service using the same data path and listen
options as the current installation. On macOS or Linux:

```sh
./ecs service install --data "$HOME/EmulationServerData" --host 127.0.0.1
```

On Windows, run `ecs.cmd service install` with the corresponding Windows data
path and listen options. Select **Nightly → Automatic** in the web UI once the
service starts. The launcher retains update preferences and managed builds
in the server's data directory. Source checkouts, externally managed
deployments and desktop companions use their existing installation methods.

For a one-time migration from an older installation, back up the data directory,
extract an updater-enabled package into a fresh directory and install its
service using the existing data path and flags. For a foreground installation,
stop the old server first and start the new package with `ecs serve`. Keep the
old build and matching data backup until testing passes.

The [Nightly distributions workflow](https://github.com/Provenance-Emu/emulator-content-server/actions/workflows/nightly.yml) builds only committed source and production dependencies. Pull requests retain the regular Linux verification. The full distribution matrix runs only on the nightly schedule or manual dispatch. Publication requires the main-branch builds and any enabled signing job to succeed. Release assets retain stable names and include per-platform and combined SHA-256 manifests. A manual run on a branch provides Actions artifacts only.

### Enable macOS signing in GitHub Actions

Create the `nightly-macos-signing` environment and restrict its deployment branches to `main`. Store a dedicated CI Developer ID Application identity and a notarization-capable App Store Connect team key as environment secrets.

| Environment secret | Value |
| --- | --- |
| `ECS_MACOS_SIGNING_P12` | Base64-encoded, password-protected PKCS#12 with a single Developer ID Application identity |
| `ECS_MACOS_SIGNING_PASSWORD` | PKCS#12 export password |
| `ECS_MACOS_NOTARY_KEY` | App Store Connect private key in PEM format |
| `ECS_MACOS_NOTARY_KEY_ID` | App Store Connect key ID |
| `ECS_MACOS_NOTARY_ISSUER_ID` | App Store Connect team issuer ID |

`ECS_MACOS_ICLOUD_PROFILE` is a sixth, optional secret: the base64 of a Developer ID provisioning profile for the iCloud reader. With it, the signing job builds the reader (`apps/icloud-reader`), places it in `Emulation Server.app/Contents/Helpers/`, and signs it with the iCloud entitlement before signing the app (`scripts/embed-icloud-reader.sh`). Without it the desktop app is built with no reader, and a server reports that none is there. To make the profile, in the Apple developer portal: register the App ID `org.provenance.contentserver.icloud-reader` with the iCloud capability (CloudKit) and assign it the container `iCloud.org.provenance-emu.provenance`; create a Developer ID provisioning profile for that App ID with the same Developer ID Application certificate the nightly signs with; then `base64 -i reader.provisionprofile | gh secret set ECS_MACOS_ICLOUD_PROFILE --env nightly-macos-signing`. The profile names the certificate, so make a new one whenever `scripts/rotate-macos-signing-secret.sh` installs a different certificate. A profile for another App ID, or without the container, fails the signing job with a message saying which. A newly registered App ID is refused by iCloud ("Invalid bundle ID for container") for several minutes before it starts working; wait before concluding the setup is wrong.

Set the repository Actions variable `ECS_NIGHTLY_MACOS_SIGNING` to `true` after adding all five secrets. The signing job uses the macOS installer built by the same workflow run. It imports the identity into a temporary keychain, signs the app and disk image, submits the DMG to Apple, staples the ticket, and checks both the mounted app and disk image with Gatekeeper before generating checksums. A signing or notarization failure leaves the previous nightly available.

To attach update-enabled archives to a tagged server release, run the same
workflow on the tag after creating the GitHub release. Use a tag that includes
the updater and workflow changes:

```sh
gh workflow run nightly.yml --ref v0.2.0 -f release_tag=v0.2.0
```

The workflow adds platform archives and updater manifests to the tagged
release after native package smoke tests. Each manifest identifies a build
and the expected SHA-256 of its archive. The updater selects compatible
server assets from the project repository, so catalog, core and desktop-only
releases do not enter the server update feed.

Desktop installers for a tagged release come from a second workflow. Start it
on `main` and name the tag:

```sh
gh workflow run tray-native.yml --ref main -f release_tag=v0.2.0
```

The run checks out and builds the tag. Because it runs on `main`, the
`nightly-macos-signing` environment gives it the signing secrets, and the Mac
installer and the app archive the updater installs are Developer ID signed and
Apple notarized with the same script the nightly uses
(`scripts/ci-sign-macos-dmg.sh`). The signing scripts are taken from `main`,
not from the tag. A run started on the tag itself (`--ref v0.2.0`) cannot
reach those secrets and publishes the Mac installer unsigned. Running the
workflow again for the same tag replaces that release's installers and its
`desktop-update.json`.
