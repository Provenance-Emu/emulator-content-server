#!/usr/bin/env bash
# Signs and notarizes one desktop disk image in CI, for the nightly and for tagged releases.
# The Developer ID identity and the notary key arrive in the environment from the
# nightly-macos-signing environment's secrets and live in a temporary keychain and directory
# that are removed when the script exits. Nothing here prints a secret.
set -euo pipefail
if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <unsigned-directory> <signed-directory> <dmg-name>" >&2
  exit 2
fi
unsigned=$1
signed=$2
name=$3
: "${RUNNER_TEMP:?This script runs in a GitHub Actions macOS job}"
: "${P12_BASE64:?Missing ECS_MACOS_SIGNING_P12}"
: "${P12_PASSWORD:?Missing ECS_MACOS_SIGNING_PASSWORD}"
: "${ASC_KEY_P8:?Missing ECS_MACOS_NOTARY_KEY}"
: "${ASC_KEY_ID:?Missing ECS_MACOS_NOTARY_KEY_ID}"
: "${ASC_ISSUER_ID:?Missing ECS_MACOS_NOTARY_ISSUER_ID}"
umask 077
credentials=$(mktemp -d "$RUNNER_TEMP/ecs-signing.XXXXXX")
keychain="$credentials/signing.keychain-db"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$credentials"
}
trap cleanup EXIT
printf '%s' "$P12_BASE64" | base64 -D > "$credentials/identity.p12"
printf '%s\n' "$ASC_KEY_P8" > "$credentials/notary.p8"
keychain_password=$(openssl rand -hex 32)
security create-keychain -p "$keychain_password" "$keychain"
# codesign also consults the user search list when locating the private key.
keychains=("$keychain")
while IFS= read -r entry; do
  entry=$(printf '%s' "$entry" | sed -E 's/^[[:space:]]*"//; s/"$//')
  if [[ -n "$entry" && "$entry" != "$keychain" ]]; then
    keychains+=("$entry")
  fi
done < <(security list-keychains -d user)
security list-keychains -d user -s "${keychains[@]}"
security default-keychain -d user -s "$keychain"
security set-keychain-settings -lut 1800 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$credentials/identity.p12" -P "$P12_PASSWORD" -f pkcs12 -k "$keychain" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
rm "$credentials/identity.p12"
unset P12_BASE64 P12_PASSWORD ASC_KEY_P8 keychain_password
identities=$(security find-identity -p codesigning "$keychain")
identity=$(printf '%s\n' "$identities" |
  awk '/Valid identities only/ {valid=1}
    valid && /Developer ID Application:/ {hash=$2; count++}
    END {if (count != 1) exit 1; print hash}') || {
  echo '::error::ECS_MACOS_SIGNING_P12 must hold exactly one valid Developer ID Application identity. It has probably expired: run scripts/rotate-macos-signing-secret.sh on a Mac that holds the certificate.'
  printf '%s\n' "$identities" | grep 'Developer ID Application:' >&2 || true
  exit 1
}
(cd "$unsigned" && shasum -a 256 --check SHA256SUMS-desktop-darwin-arm64.txt)
mkdir "$signed"
icloud_profile=
if [[ -n "${ICLOUD_PROFILE_BASE64:-}" ]]; then
  icloud_profile="$credentials/icloud-reader.provisionprofile"
  printf '%s' "$ICLOUD_PROFILE_BASE64" | base64 -D > "$icloud_profile"
fi
APPLE_SIGNING_IDENTITY="$identity" ECS_MACOS_ICLOUD_PROFILE_PATH="$icloud_profile" \
  ASC_KEY_PATH="$credentials/notary.p8" bash scripts/sign-nightly-macos.sh \
  "$unsigned/$name" "$signed/$name"
