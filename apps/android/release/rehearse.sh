#!/usr/bin/env bash
# Signs with a key made here and thrown away, and proves each file that must be refused is. No secret: it runs on every build.
#   rehearse.sh <unsigned.apk> <debug.apk> <x.y.z> <Life.apk>
set -euo pipefail

here=$(dirname "$0")
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
make_key() {
  keytool -genkeypair -storetype PKCS12 -keystore "$folder/$1.p12" -alias life -keyalg RSA -keysize 2048 -validity 2 \
    -dname "CN=Rehearsal" -storepass rehearsal 2> /dev/null
  keytool -exportcert -keystore "$folder/$1.p12" -alias life -storepass rehearsal 2> /dev/null | sha256sum | cut -d' ' -f1 > "$folder/$1.sha256"
}
sign() { ANDROID_KEYSTORE_BASE64=$(base64 < "$folder/$1.p12") ANDROID_KEYSTORE_PASSWORD=rehearsal "$here/sign.sh" "${@:2}"; }
refused() { # <words expected> <command…>
  local said
  if said=$("${@:2}" 2>&1); then echo "Not refused: ${*:2}" >&2; exit 1; fi
  grep -qF "$1" <<< "$said" || { echo "Refused for another reason than \"$1\": $said" >&2; exit 1; }
  echo "$said" | tail -1
}

make_key ours
make_key other
sign ours "$1" "$4" "$3" "$folder/ours.sha256"
refused "is not signed" "$here/check.sh" "$1" "$3" "$folder/ours.sha256"
refused "is signed by" "$here/check.sh" "$2" "$3" "$folder/ours.sha256"
refused "is signed by" sign other "$1" "$folder/other.apk" "$3" "$folder/ours.sha256"
[ ! -e "$folder/other.apk" ] || { echo "A refused file was left behind" >&2; exit 1; }
refused "is not Life" "$here/check.sh" "$4" 9.9.9 "$folder/ours.sha256"
refused "no signer is written" "$here/check.sh" "$4" "$3" "$folder/none"
refused "no signing key" "$here/sign.sh" "$1" "$folder/none.apk" "$3"
keytool -exportcert -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android 2> /dev/null | sha256sum | cut -d' ' -f1 > "$folder/debug.sha256"
refused "is debuggable" "$here/check.sh" "$2" "$3" "$folder/debug.sha256"
