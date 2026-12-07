#!/usr/bin/env bash

# The rolling release keeps the tag "nightly" so download links never change.
# Each published commit also gets a dated snapshot that the site lists.
nightly_release_title() {
  local commit=$1 date=$2 tag=${3:-nightly}
  if [[ $tag == nightly ]]; then
    echo "Emulation Server nightly (latest) — $date · ${commit:0:7}"
  else
    echo "Emulation Server nightly — $date · ${commit:0:7}"
  fi
}

nightly_snapshot_tag() {
  echo "nightly-${1//-/.}"
}

# Reads tag names on stdin and prints the dated snapshots beyond the newest $1.
# Anything that is not a dated snapshot is never printed.
nightly_snapshots_to_prune() {
  { grep -E '^nightly-[0-9]{4}\.[0-9]{2}\.[0-9]{2}$' || true; } | sort -r | tail -n +"$(($1 + 1))"
}

nightly_status_start='<!-- nightly-status:start -->'
nightly_status_end='<!-- nightly-status:end -->'

nightly_status_block() {
  local repo=$1 commit=$2 run_id=$3 date=$4
  local home="https://github.com/$repo"
  cat <<STATUS
$nightly_status_start
The current nightly was published on **$date** from [\`${commit:0:7}\`]($home/commit/$commit) by [this build run]($home/actions/runs/$run_id). It replaces the files behind the download links above. Earlier builds are on the [releases page]($home/releases?q=nightly&expanded=true) and the [website](https://provenance-emu.com/emulator-content-server/#install). The Windows and Linux desktop packages are unsigned.
$nightly_status_end
STATUS
}

# Prints the text on stdin with the marked status block replaced by the file $1.
# Fails when the markers are missing so the caller leaves the text alone.
nightly_replace_status() {
  awk -v block="$1" -v start="$nightly_status_start" -v end="$nightly_status_end" '
    $0 == start { while ((getline line < block) > 0) print line; skipping = 1; found = 1; next }
    $0 == end && skipping { skipping = 0; closed = 1; next }
    !skipping { print }
    END { exit !(found && closed) }'
}

nightly_asset_label() {
  case "$1" in
    Emulation-Server-nightly-macos-arm64.dmg) echo 'Mac (Apple Silicon) – Notarized Desktop App (.dmg)' ;;
    Emulation-Server-nightly-macos-arm64.tar.gz) echo 'Mac (Apple Silicon) – Server Archive (.tar.gz)' ;;
    Emulation-Server-nightly-windows-x64.msi) echo 'Windows (64-bit) – Desktop App (.msi)' ;;
    Emulation-Server-nightly-windows-x64.zip) echo 'Windows (64-bit) – Server Archive (.zip)' ;;
    Emulation-Server-nightly-linux-x64.deb) echo 'Linux (64-bit) – Ubuntu Desktop App (.deb)' ;;
    Emulation-Server-nightly-linux-x64.AppImage) echo 'Linux (64-bit) – Desktop App (.AppImage)' ;;
    Emulation-Server-nightly-linux-x64.tar.gz) echo 'Linux (64-bit) – Server Archive (.tar.gz)' ;;
  esac
}

write_nightly_notes() {
  local repo=$1 commit=$2 run_id=$3 mac_status=$4 other_commit=${5:-}
  local tag=${NIGHTLY_TAG:-nightly} date=${NIGHTLY_DATE:-}
  local home="https://github.com/$repo"
  local download="$home/releases/download/$tag"
  local site=https://provenance-emu.com/emulator-content-server/
  local mac_download mac_setup mac_build build build_link summary
  local guide="$home/blob/main/docs/operations/nightly-builds.md"

  case "$mac_status" in
    fresh)
      mac_download="[**Download for Mac (.dmg)**]($download/Emulation-Server-nightly-macos-arm64.dmg)"
      mac_setup='Drag the app into Applications and open it. The setup guide opens on first launch. Choose **Set up this computer** or **Connect to another computer**.'
      mac_build='Apple notarized this Mac download.'
      ;;
    retained)
      mac_download="[**Download for Mac (.dmg)**]($download/Emulation-Server-nightly-macos-arm64.dmg)"
      mac_setup='Drag the app into Applications. To host a library here, follow the one-command server setup below.'
      mac_build='The Mac desktop app is the most recent notarized build.'
      ;;
    *)
      mac_download="[**Server setup guide**]($guide#install-with-one-command)"
      mac_setup='Use the one-command installer to host a library on this Mac.'
      mac_build='A notarized Mac desktop app is currently unavailable.'
      ;;
  esac
  if [[ -n $other_commit ]]; then
    build="Apple Silicon downloads were built from commit [${commit:0:7}]($home/commit/$commit). Windows and Linux downloads are from commit [${other_commit:0:7}]($home/commit/$other_commit)."
    build_link="[Nightly build workflow]($home/actions/workflows/nightly.yml)"
  else
    build="This nightly was built from commit [${commit:0:7}]($home/commit/$commit)."
    build_link="[Build and smoke tests]($home/actions/runs/$run_id)"
  fi

  if [[ $tag == nightly ]]; then
    summary="This is the newest nightly${date:+, built on **$date**}. Its download links stay the same and always fetch the newest build. Earlier nightlies are listed on the [website]($site#install)."
  else
    summary="Nightly${date:+ from **$date**}, kept as it was built. For the newest build use the [latest nightly]($home/releases/tag/nightly)."
  fi

  cat <<NOTES
$summary

## Download the desktop app

| Your computer | Download | After downloading |
| --- | --- | --- |
| **Mac with an Apple chip** (M1, M2, or newer) | $mac_download | $mac_setup |
| **Windows (64-bit)** | [**Download for Windows (.msi)**]($download/Emulation-Server-nightly-windows-x64.msi) | Run the installer and open Emulation Server. |
| **Linux (64-bit)** | [**Ubuntu (.deb)**]($download/Emulation-Server-nightly-linux-x64.deb) or [**AppImage**]($download/Emulation-Server-nightly-linux-x64.AppImage) | Install the DEB or make the AppImage executable and open it. |

**Already have a server?** In **Open Library**, choose **Connect to another computer**. If a library is already open, choose **Add another computer**. Enter the computer’s name or server address and follow the sign-in steps.

## Set up a server

On Windows, Linux, or a computer you manage from Terminal, use the **one-command installer**. It starts the server and offers the desktop app where available. [Copy the install command]($guide#install-with-one-command)

If you prefer to install the server manually, download the archive for your system and follow the [manual start instructions]($guide#start-the-server).

- [Mac with an Apple chip (.tar.gz)]($download/Emulation-Server-nightly-macos-arm64.tar.gz)
- [Windows (64-bit) (.zip)]($download/Emulation-Server-nightly-windows-x64.zip)
- [Linux (64-bit) (.tar.gz)]($download/Emulation-Server-nightly-linux-x64.tar.gz)

<details>
<summary>Build information and checksums</summary>

$build $mac_build The Windows and Linux desktop installers are unsigned.

$build_link · [Download checksums]($download/SHA256SUMS.txt)

Nightly builds are for testing. Back up your library data before upgrading. The update metadata and checksum files in the Assets list are used by the updater or for verification.

</details>

**Building an app?** The Swift client SDK (EmulatorContentClient and RomMClient) is published separately under plain version tags such as \`0.1.8\`. [Swift client SDK releases]($home/releases?q=%22Swift+client+SDK%22&expanded=true) · [Website]($site)
NOTES
}
