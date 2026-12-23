#!/usr/bin/env bash
# Signs an unsigned Android file with the key in ANDROID_KEYSTORE_BASE64 and ANDROID_KEYSTORE_PASSWORD, then checks it.
# One that is refused is not left behind.
#   sign.sh <unsigned.apk> <Life.apk> <x.y.z> [<signer file>]
set -euo pipefail

[ -n "${ANDROID_KEYSTORE_BASE64:-}" ] && [ -n "${ANDROID_KEYSTORE_PASSWORD:-}" ] || { echo "Refused: no signing key" >&2; exit 1; }
umask 077
folder=$(mktemp -d)
trap 'code=$?; rm -rf "$folder"; [ $code = 0 ] || rm -f "$2"' EXIT
base64 --decode <<< "$ANDROID_KEYSTORE_BASE64" > "$folder/key.p12"
"${ANDROID_HOME:?}/build-tools/36.0.0/apksigner" sign --min-sdk-version 33 --ks "$folder/key.p12" --ks-type PKCS12 \
  --ks-key-alias life --ks-pass env:ANDROID_KEYSTORE_PASSWORD --out "$2" "$1"
"$(dirname "$0")/check.sh" "$2" "$3" ${4:+"$4"}
