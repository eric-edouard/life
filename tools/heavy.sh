#!/bin/bash
# heavy.sh <cmd...>: run a heavy local job (check, tests, tsc, xcodebuild, simulator), Mac-wide, one at a time.
# First come, first served: a job takes a slot only when no older job is still waiting.
# It starts under 1-minute load 60. One slot plus the land, light and release lanes: his cap of 21 Nov (a saturated Mac
# times tests out and reruns them).
# HEAVY_LANE=land: the landing push of the branch holding the landing lock; its own lane, no load wait, one at a time.
# HEAVY_LANE=release: an owner-facing build (Life.app, the phone install); it starts at once and queued jobs wait for it (its lock holds its pid; a dead holder blocks no one).
# HEAVY_LANE=light: a job under a minute (one test file, one tsc): its own lane, no load wait, one at a time.
# The locks are shared by every session's builders.
# A job already inside a slot (HEAVY_HELD) runs at once: waiting would deadlock on its own parent's lock (28 Nov: a
# build-and-swap wrapped in heavy.sh waited 35 minutes on the release lock it held, and every push queued behind it).
[ -n "${HEAVY_HELD:-}" ] && exec "$@"
D=${LIFE_TOOLS_STATE:-/private/tmp/life-tools}
Q="$D/queue"; mkdir -p "$Q" || exit 1
# Swift and Xcode compile on every core, so they are never light, even with a test filter.
case "${HEAVY_LANE:-} $*" in "light swift "*|light*"swift test"*|light*"swift build"*|light*xcodebuild*) HEAVY_LANE="" ;; esac
L=""
# Legacy wrappers still honor the directory and pid file. Drain old wrappers before recovering an abandoned lock:
# they can unlink a marker after reading a stale pid, without taking the acquisition guard.
# A UTC-specific stamp distinguishes this protocol from the preview that wrote local-time stamps.
G="$D/lane.acquire"
started() { LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1"; }
laneError() { printf 'heavy: %s\n' "$*" >&2; return 1; }
available() {
  local lock=$1 pid stamp current
  [ -d "$lock" ] || return 0
  pid=$(cat "$lock/pid" 2>/dev/null)
  case "$pid" in
    ""|0*|*[!0-9]*)
      [ -d "$lock" ] || return 0
      laneError "no published pid for $lock; drain older jobs before clearing this marker"
      return 1 ;;
  esac
  if [ ! -f "$lock/start-utc" ]; then
    kill -0 "$pid" 2>/dev/null && return 75
    laneError "stale legacy marker $lock; drain older jobs before clearing this marker"
    return 1
  fi
  stamp=$(cat "$lock/start-utc") && [ -n "$stamp" ] ||
    { laneError "cannot read process start from $lock"; return 1; }
  if kill -0 "$pid" 2>/dev/null; then
    current=$(started "$pid") && [ -n "$current" ] ||
      { laneError "cannot read start of lane holder $pid"; return 1; }
    [ "$stamp" = "$current" ] && return 75
  fi
  if [ "${2:-}" = reap ]; then
    rm -rf "$lock" || return 1
  fi
  return 0
}
claim() {
  local lock=$1 pid=$2 stamp
  [ -z "$3" ] || { available "$3" || return "$?"; }
  stamp=$(started "$pid") && [ -n "$stamp" ] ||
    { laneError "cannot read start of wrapper $pid"; return 1; }
  # Claim first. A legacy wrapper can create its marker without taking the guard.
  if ! mkdir "$lock" 2>/dev/null; then
    available "$lock" reap || return "$?"
    if ! mkdir "$lock"; then
      [ -d "$lock" ] && return 75
      return 1
    fi
  fi
  if ! { printf '%s\n' "$stamp" >"$lock/start-utc" && printf '%s\n' "$pid" >"$lock/pid"; }; then
    rm -rf "$lock"
    laneError "cannot publish owner of $lock"
    return 1
  fi
}
drop() {
  [ "$(cat "$1/pid" 2>/dev/null)" = "$2" ] ||
    { laneError "lost ownership of $1"; return 1; }
  rm -rf "$1"
}
guarded() (
  export -f started laneError available claim drop
  # File-and-command syntax is supported on macOS 14. Keep the guard inode linked, even when idle.
  exec /usr/bin/lockf -k -s -t 5 "$G" "$BASH" -c '"$@"' lane-marker "$@"
)
take() {
  local release=""
  [ -n "${HEAVY_LANE:-}" ] || release="$D/check.lock.release"
  guarded claim "$1" "$$" "$release"
  case $? in
    0) L="$1" ;;
    75) return 1 ;;
    *) laneError "cannot acquire $1"; exit 1 ;;
  esac
}
release() {
  local status=$?
  if ! guarded drop "$L" "$$"; then
    laneError "cannot release $L"
    [ "$status" -ne 0 ] || exit 1
  fi
}
if [ -n "${HEAVY_LANE:-}" ]; then
  until take "$D/check.lock.${HEAVY_LANE}"; do sleep 5; done
else
  me="$Q/$(date +%s).$$"; : >"$me" || exit 1
  trap 'rm -f "$me"' EXIT
  until [ -n "$L" ]; do
    first=""
    for f in $(ls "$Q" | sort -n); do
      kill -0 "${f##*.}" 2>/dev/null && { first="$Q/$f"; break; } || rm -f "$Q/$f"
    done
    if [ "$first" = "$me" ]; then
      load=$(sysctl -n vm.loadavg | awk '{print int($2)}')
      # Crash guard (his ask, 21 Nov): no new heavy job while memory is short or swap is large; treat it as full load.
      memf=$(memory_pressure | awk -F': ' '/free percentage/{print int($2)}'); swapm=$(sysctl -n vm.swapusage | awk '{print int($6)}')
      { [ "${memf:-100}" -lt 10 ] || [ "${swapm:-0}" -gt 20000 ]; } && load=999
      [ "$load" -lt 60 ] && take "$D/check.lock"
      # second slot while the Mac is idle enough (velocity tick, 21 Nov evening)
      [ -z "$L" ] && [ "$load" -lt 30 ] && take "$D/check.lock.2"
    fi
    [ -n "$L" ] || sleep 10
  done
  rm -f "$me"
fi
trap release EXIT
# Xcode's compile cache is keyed by content, so it is shared safely (his "do build cache now", 21 Nov). Never a shared
# .build folder: a reused test build reads another worktree's files through #filePath. HEAVY_NO_CACHE=1 skips it.
[ -n "${HEAVY_NO_CACHE:-}" ] || export XCODE_XCCONFIG_FILE="$(cd "$(dirname "$0")" && pwd)/compile-cache.xcconfig"
# A push inside this slot (`tools/heavy.sh git push`, a landing) runs its pre-push check here, never queued again.
export HEAVY_HELD=1
# Builds never starve his live Life (dictation took 10 s under load, 21 Nov): niceness 10, never stacked past it (a test
# spawning heavy.sh inside the niced check ran at 19 and starved past its timeout under load).
n=$(ps -o nice= -p $$); nice -n $(( n < 10 ? 10 - n : 0 )) "$@"
