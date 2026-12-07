#!/usr/bin/env bash

# The Swift client SDK is tagged with a plain version such as 0.1.8 because Swift
# Package Manager requires it. The title and the first lines of the notes say what
# the release is and where the server and desktop app are.
sdk_release_marker='<!-- sdk-release-header -->'

sdk_release_title() {
  echo "Swift client SDK $1"
}

sdk_release_header() {
  local repo=$1 version=$2
  local home="https://github.com/$repo"
  cat <<HEADER
$sdk_release_marker
**For app developers.** This release is the Swift client SDK: \`EmulatorContentClient\` and \`RomMClient\` as XCFrameworks for Swift Package Manager. It does not contain the Emulation Server app.

**Looking for the server or desktop app?** [Download the latest nightly]($home/releases/tag/nightly) · [All downloads](https://provenance-emu.com/emulator-content-server/#install) · [Setup guide]($home/blob/main/docs/operations/nightly-builds.md)

Add \`$home.git\` in Xcode or \`Package.swift\` with version \`$version\`. [How an app talks to the server]($home/blob/main/docs/protocol/client-integration.md) · [API reference](https://provenance-emu.com/emulator-content-server/api/)

HEADER
}

# Prints the notes on stdin with the header in front. Notes that already carry it
# are printed unchanged.
sdk_release_notes() {
  local body
  body=$(cat)
  if [[ $body != *"$sdk_release_marker"* ]]; then
    sdk_release_header "$1" "$2"
  fi
  printf '%s\n' "$body"
}
