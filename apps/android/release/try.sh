#!/usr/bin/env bash
# Starts the minified app on an emulator and pairs with a computer that does not exist: iroh's native half must load,
# bind and dial, which only a missing keep rule breaks. The unit tests run the code before R8.
#   try.sh <Life.apk>
set -euo pipefail

app=com.ericedouard.life
adb install "$1"
adb logcat -c
# A valid key of nobody's (RFC 8032's first test vector), and a relay that never answers.
key=d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a
link="life://pair?token=abc_DEF-123-xyz_789&url=http%3A%2F%2F127.0.0.1%3A46200%2Fvoice&mac=$key&relay=https%3A%2F%2Frelay.example.%2F"
adb shell "am start -W -a android.intent.action.VIEW -d '$link' $app"

screen() { adb exec-out uiautomator dump /dev/tty 2> /dev/null || true; }
fail() {
  echo "$1" >&2
  adb logcat -d | grep -E "AndroidRuntime|MacLink|$app|DEBUG " | tail -80 >&2 || true
  screen >&2
  exit 1
}
tap() { # <words on a button>
  local at
  for _ in $(seq 30); do
    at=$(screen | grep -oE "text=\"$1\"[^>]*bounds=\"\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]\"" | grep -oE '[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+' | tr ',][' '   ' || true)
    if [ -n "$at" ]; then
      read -r left top right bottom <<< "$at"
      adb shell input tap $(((left + right) / 2)) $(((top + bottom) / 2))
      return
    fi
    sleep 2
  done
  fail "No \"$1\" on screen"
}

tap "Pair this phone"
again=0
for _ in $(seq 45); do
  log=$(adb logcat -d)
  grep -qE "FATAL EXCEPTION|UnsatisfiedLinkError|Fatal signal" <<< "$log" && fail "The app crashed"
  # iroh sometimes never ends its first bind on this emulator. The next one must: a missing keep rule breaks them all.
  if [ "$(grep -c "MacLink *: not bound in" <<< "$log")" -gt "$again" ] && [ "$again" -lt 2 ]; then
    again=$((again + 1))
    tap "Try again"
  fi
  if grep -q "MacLink *: not reached in" <<< "$log"; then
    adb shell pidof "$app" > /dev/null || fail "The app is gone"
    grep "MacLink" <<< "$log"
    exit
  fi
  sleep 2
done
fail "The Mac link never dialed"
