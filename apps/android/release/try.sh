#!/usr/bin/env bash
# Starts the minified app on an emulator and pairs with a computer that does not exist: iroh's native half must load,
# bind and dial, which only a missing keep rule breaks. The unit tests run the code before R8. Last, it crashes the app
# itself: a check that would miss a crash fails too.
#   try.sh <Life.apk>
set -euo pipefail

app=com.ericedouard.life
crashes=$(dirname "$0")/crashes.sh
adb install "$1"
adb logcat -c
# A valid key of nobody's (RFC 8032's first test vector), and a relay that never answers.
key=d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a
link="life://pair?life=http%3A%2F%2F127.0.0.1%3A46200&code=ABC234&phoneProof=ppppppppppppppppppppppppppppppppppppppppppp&mac=$key&relay=https%3A%2F%2Frelay.example.%2F"
adb shell "am start -W -a android.intent.action.VIEW -d '$link' $app"
pid=$(adb shell pidof "$app" || true)

log=$(mktemp)
trap 'rm -f "$log"' EXIT
screen() { adb exec-out uiautomator dump /dev/tty 2> /dev/null || true; }
fail() {
  echo "$1" >&2
  adb logcat -d > "$log" || true
  echo "Life's crash, process ${pid:-none}:" >&2
  "$crashes" "$pid" < "$log" >&2
  echo "Every crash on this phone:" >&2
  grep -E "FATAL EXCEPTION|Fatal signal|UnsatisfiedLinkError|>>> .* <<<" "$log" >&2 || true
  echo "Life's log:" >&2
  grep -E "AndroidRuntime|MacLink|$app|DEBUG |^[^ ]+ +[^ ]+ +${pid:-none} " "$log" | tail -120 >&2 || true
  screen >&2
  exit 1
}
tap_once() { # <words on a button>: taps if present now, else returns 1
  local at left top right bottom x y
  at=$(screen | grep -oE "text=\"$1\"[^>]*bounds=\"\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]\"" | grep -oE '[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+' | tr ',][' '   ' || true)
  [ -n "$at" ] || return 1
  read -r left top right bottom <<< "$at"
  x=$(((left + right) / 2))
  y=$(((top + bottom) / 2))
  echo "Tapping \"$1\" at $x $y"
  adb shell input tap "$x" "$y"
}
tap() { # <words on a button>
  for _ in $(seq 30); do
    tap_once "$1" && return
    sleep 2
  done
  fail "No \"$1\" on screen"
}

# Gone only when several reads in a row miss its process: one can come back empty, and a child the app just forked carries
# its name too, so the answer can hold two.
is_gone() {
  local pids
  for _ in 1 2 3; do
    pids=$(adb shell pidof "$app" || true)
    [ "$pids" = "$pid" ] || echo "Life is process $pid, the phone says \"$pids\""
    [[ " $pids " != *" $pid "* ]] || return 1
    sleep 1
  done
}

[ -n "$pid" ] || fail "The app did not start"
tap "Pair this phone"
taps=0
dialed=
for _ in $(seq 45); do
  adb logcat -d > "$log"
  [ -z "$("$crashes" "$pid" < "$log")" ] || fail "The app crashed"
  ! is_gone || fail "The app is gone"
  if grep -q "MacLink *: not reached in" "$log"; then
    dialed=yes
    break
  fi
  # iroh sometimes never ends its first bind on this emulator. Tap again while the error screen stays (bounded), so a
  # lost tap cannot strand the check; a missing keep rule or permanent hang still fails it.
  failed_binds=$(grep -c "MacLink *: not bound in" "$log" || true)
  binds=$(grep -c "MacLink *: binding" "$log" || true)
  if [ "$failed_binds" -gt 0 ] && [ "$failed_binds" -le 2 ] && [ "$binds" -le "$failed_binds" ] && [ "$taps" -lt 6 ]; then
    if tap_once "Try again"; then
      taps=$((taps + 1))
    fi
  fi
  sleep 2
done
[ -n "$dialed" ] || fail "The Mac link never dialed"
grep "MacLink" "$log"

adb shell am crash "$app"
for _ in $(seq 15); do
  adb logcat -d > "$log"
  if [ -n "$("$crashes" "$pid" < "$log")" ]; then
    echo "A crash of Life is seen:"
    "$crashes" "$pid" < "$log"
    echo "Every crash on this phone:"
    grep -E "FATAL EXCEPTION|Fatal signal|UnsatisfiedLinkError|>>> .* <<<" "$log"
    exit
  fi
  sleep 2
done
fail "A crash of Life was not seen"
