#!/usr/bin/env bash
# Refuses any Android file but Life's own release: signed by the one key in `signer`, of this version, not debuggable.
#   check.sh <Life.apk> <x.y.z> [<signer file>]
set -euo pipefail

apk=$1 version=$2 signer=${3:-$(dirname "$0")/signer.sha256}
tools=${ANDROID_HOME:?}/build-tools/36.0.0
refuse() { echo "Refused: $*" >&2; exit 1; }

[ -f "$signer" ] || refuse "no signer is written in $signer"
expected=$(tr -d '[:space:]' < "$signer")
[[ $expected =~ ^[0-9a-f]{64}$ ]] || refuse "$signer holds no SHA-256 fingerprint"

# An unsigned file, or one changed after signing, fails here. Every signer it names must be the one.
certificates=$("$tools/apksigner" verify --min-sdk-version 33 --print-certs "$apk") || refuse "$apk is not signed"
found=$(sed -n 's/.*certificate SHA-256 digest: //p' <<< "$certificates" | sort -u)
[ "$found" = "$expected" ] || refuse "$apk is signed by ${found:-nobody}, not $expected"

about=$("$tools/aapt2" dump badging "$apk")
grep -q '^application-debuggable' <<< "$about" && refuse "$apk is debuggable"
IFS=. read -r major minor patch <<< "$version"
code=$((major * 10000000 + minor * 10000 + patch))
grep -q "^package: name='com.ericedouard.life' versionCode='$code' versionName='$version' " <<< "$about" ||
  refuse "$apk is not Life $version ($code): $(head -1 <<< "$about")"
"$tools/zipalign" -c -P 16 4 "$apk" > /dev/null || refuse "$apk is not aligned"
echo "Life $version ($code), signed by $found, $(wc -c < "$apk" | tr -d ' ') bytes"
