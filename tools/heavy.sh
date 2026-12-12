#!/bin/bash
# heavy.sh <cmd...>: run heavy local jobs (check, tests, tsc, xcodebuild, simulator) across the Mac:
# three default jobs, one per other lane (land, sim, light, release, push).
# First come, first served in the default queue (HEAVY_PRIORITY=1 jumps ahead, backwards-compatible with sort -n).
# A default slot starts whenever memory/swap are safe and no release build is running (never gated on vm.loadavg,
# which a booted iOS Simulator inflates to 300+).
# Fast commands (tsc, or bun test on 1-10 explicit test files) auto-route to light when HEAVY_LANE is unset;
# plain `git push` auto-routes to push so branch pushes never stall behind xcodebuild in default (use HEAVY_LANE=land to land).
# Never hold HEAVY_LANE=sim across LLM turns with sleep loops: wrap only the actual simulator command so sim stays free.
# HEAVY_LANE=land: a landing run; its own lane, one at a time.
# HEAVY_LANE=release: an owner-facing build (Life.app, the phone install); starts at once and pauses queued default jobs.
# HEAVY_LANE=sim: iOS Simulator jobs (e2e:phone, e2e:demo, mock screenshots); serializes e2e-1 without blocking checks.
# HEAVY_LANE=light: a job under a minute (one test file, one tsc, already-passed check); its own lane, one at a time.
# The locks are shared by every session's builders, and by any repo on the Mac: run this script by its absolute path.
readonly DEFAULT_SLOTS=3
# A job already inside a slot (HEAVY_HELD) runs at once: waiting would deadlock on its own parent's lock (28 Nov: a
# build-and-swap wrapped in heavy.sh waited 35 minutes on the release lock it held, and every push queued behind it).
[ -n "${HEAVY_HELD:-}" ] && exec "$@"
# Delegate to the main checkout's heavy.sh when running from a worktree (skipped in isolated test states) so worktrees inherit fixes.
if [ -z "${HEAVY_DELEGATED:-}" ] && [ -z "${LIFE_TOOLS_STATE:-}" ]; then
  self_dir=$(cd "$(dirname "$0")" && pwd)
  main_git=$(git -C "$self_dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  main_heavy="${main_git%/.git}/tools/heavy.sh"
  self_heavy="$self_dir/$(basename "$0")"
  if [ -n "$main_git" ] && [ -x "$main_heavy" ] && [ "$main_heavy" != "$self_heavy" ]; then
    export HEAVY_DELEGATED=1
    exec bash "$main_heavy" "$@"
  fi
fi
# `bun run check` / `bun scripts/gates/check.ts` runs its own fast lint/types preflight before taking a lane via
# scripts/gates/heavy-lane.ts: pass it through unqueued when preflight has not run yet so trivial errors never sit in default.
if [ -z "${LIFE_CHECK_PREFLIGHT_DONE:-}" ]; then
  case "$*" in
    "bun run check"|"bun run check "*|"bun scripts/gates/check.ts"|"bun scripts/gates/check.ts "*|*"/bun scripts/gates/check.ts"|*"/bun scripts/gates/check.ts "*)
      unset HEAVY_DELEGATED
      exec "$@" ;;
  esac
fi
source "$(dirname "$0")/memory-guard.sh"
D=${LIFE_TOOLS_STATE:-/private/tmp/life-tools}
Q="$D/queue"; mkdir -p "$Q"
# Fast commands auto-route to light when HEAVY_LANE is unset so 2-5 s checks never queue behind full checks.
if [ -z "${HEAVY_LANE:-}" ]; then
  case "$*" in
    "git push"|"git push "*) HEAVY_LANE="push" ;;
    "tsc"|"tsc "*|"bunx tsc"|"bunx tsc "*|"bun x tsc "*|"bun x --bun tsc "*) HEAVY_LANE="light" ;;
    "bun test "*)
      files=0; ok=1; skip=0
      for a in "${@:3}"; do
        if [ "$skip" -eq 1 ]; then skip=0; continue; fi
        case "$a" in
          --timeout|--preload|--test-name-pattern|-t) skip=1 ;;
          -*) ;;
          *.test.ts|*.test.tsx) files=$((files + 1)) ;;
          *) ok=0; break ;;
        esac
      done
      [ "$ok" -eq 1 ] && [ "$files" -ge 1 ] && [ "$files" -le 10 ] && HEAVY_LANE="light" ;;
  esac
fi
# Swift and Xcode compile on every core, so they are never light; non-simulator swift test/build never uses sim.
case "${HEAVY_LANE:-} $*" in
  "light swift "*|light*"swift test"*|light*"swift build"*|light*xcodebuild*) HEAVY_LANE="" ;;
  "sim swift "*|sim*"swift test"*|sim*"swift build"*) HEAVY_LANE="" ;;
esac
L=""
queued_at=$(date +%s)
cmd_label=$(printf '%s' "$*" | tr '\n\r\t' '   ' | cut -c1-120)
cwd_label=$(basename "$PWD")
# Take a lock folder atomically; a dead holder's lock (or a pid-less one older than 10 s) is reaped under a reap guard.
take() {
  local d="$1" p age
  if ! mkdir "$d" 2>/dev/null; then
    p=$(cat "$d/pid" 2>/dev/null)
    if [ -n "$p" ]; then
      kill -0 "$p" 2>/dev/null && return 1
    else
      age=$(( $(date +%s) - $(stat -f %m "$d" 2>/dev/null || echo 0) ))
      [ "$age" -lt 10 ] && return 1
    fi
    if mkdir "$d.reap" 2>/dev/null; then
      p=$(cat "$d/pid" 2>/dev/null)
      if [ -n "$p" ] && ! kill -0 "$p" 2>/dev/null; then
        rm -rf "$d"
      elif [ -z "$p" ] && [ $(( $(date +%s) - $(stat -f %m "$d" 2>/dev/null || echo 0) )) -ge 10 ]; then
        rm -rf "$d"
      fi
      rmdir "$d.reap" 2>/dev/null
    else
      [ $(( $(date +%s) - $(stat -f %m "$d.reap" 2>/dev/null || echo 0) )) -ge 10 ] && rmdir "$d.reap" 2>/dev/null
      return 1
    fi
    mkdir "$d" 2>/dev/null || return 1
  fi
  echo $$ >"$d/pid"
  printf '%s\t%s\t%s\n' "$(date +%s)" "$cwd_label" "$cmd_label" >"$d/meta"
}
holder_info() {
  local d="$1" ts cwd cmd age
  [ -f "$d/meta" ] || { printf 'pid %s' "$(cat "$d/pid" 2>/dev/null || echo '?')"; return; }
  IFS=$'\t' read -r ts cwd cmd <"$d/meta"
  age=$(( $(date +%s) - ${ts:-$(date +%s)} ))
  printf '%s in %s (%ds)' "${cmd:-?}" "${cwd:-?}" "$age"
}
default_slot() {
  if [ "$1" -eq 1 ]; then
    printf '%s/check.lock' "$D"
  else
    printf '%s/check.lock.%s' "$D" "$1"
  fi
}
waited=0
# How often a waiting job looks again; its test (scripts/gates/heavy-lane-wait.test.ts) shortens it.
POLL=${LIFE_HEAVY_POLL:-2}
if [ -n "${HEAVY_LANE:-}" ]; then
  poll=$POLL; [ "$HEAVY_LANE" = "light" ] && [ -z "${LIFE_HEAVY_POLL:-}" ] && poll=1
  lw=""
  if [ "$HEAVY_LANE" = "land" ]; then
    lw="$D/land.waiting.$$"; : >"$lw"
    trap 'rm -f "$lw"' EXIT
  fi
  until take "$D/check.lock.${HEAVY_LANE}"; do
    [ "$waited" -eq 0 ] && { waited=1; echo "[heavy] waiting (lane=$HEAVY_LANE, holder=$(holder_info "$D/check.lock.${HEAVY_LANE}"))" >&2; }
    sleep "$poll"
  done
  L="$D/check.lock.${HEAVY_LANE}"
  trap 'rm -f "$lw"; rm -rf "$L"' EXIT
  # A landing waits for any already-running default build to drain so both don't peg 100% CPU and time out tests.
  if [ "$HEAVY_LANE" = "land" ]; then
    for ((slot=1; slot<=DEFAULT_SLOTS; slot++)); do
      d=$(default_slot "$slot")
      waited=0
      while kill -0 "$(cat "$d/pid" 2>/dev/null)" 2>/dev/null; do
        [ "$waited" -eq 0 ] && { waited=1; echo "[heavy] waiting (lane=land, slot=$(basename "$d"), draining default=$(holder_info "$d"))" >&2; }
        sleep "$POLL"
      done
    done
    rm -f "$lw"
  fi
else
  if [ "${HEAVY_PRIORITY:-0}" = "1" ]; then
    me="$Q/0.$(date +%s).$$"
  else
    me="$Q/$(date +%s).$$"
  fi
  : >"$me"
  trap 'rm -f "$me"' EXIT
  until [ -n "$L" ]; do
    first=""
    for f in $(ls "$Q" | sort -n); do
      kill -0 "${f##*.}" 2>/dev/null && { first="$Q/$f"; break; } || rm -f "$Q/$f"
    done
    if [ "$first" = "$me" ]; then
      # Crash guard (his ask, 21 Nov): no new heavy job while memory is short or swap is large.
      read_memory_guard
      blocked=0
      is_memory_blocked && blocked=1
      # An owner-facing build (release lane) or active/waiting landing (land lane) goes first: no queued default job starts until it ends.
      kill -0 "$(cat "$D/check.lock.release/pid" 2>/dev/null)" 2>/dev/null && blocked=1
      kill -0 "$(cat "$D/check.lock.land/pid" 2>/dev/null)" 2>/dev/null && blocked=1
      for lf in "$D"/land.waiting.*; do
        [ -f "$lf" ] || continue
        kill -0 "${lf##*.}" 2>/dev/null && blocked=1 || rm -f "$lf"
      done
      if [ "$blocked" -eq 0 ]; then
        for ((slot=1; slot<=DEFAULT_SLOTS; slot++)); do
          d=$(default_slot "$slot")
          take "$d" && { L="$d"; break; }
        done
      fi
    fi
    if [ -z "$L" ]; then
      if [ "$waited" -eq 0 ]; then
        waited=1
        full=1
        for ((slot=1; slot<=DEFAULT_SLOTS; slot++)); do
          kill -0 "$(cat "$(default_slot "$slot")/pid" 2>/dev/null)" 2>/dev/null || { full=0; break; }
        done
        if [ "$full" -eq 1 ]; then
          echo "[heavy] waiting (lane=default, slots=$DEFAULT_SLOTS, slot=check.lock, holder=$(holder_info "$D/check.lock"))" >&2
        elif [ -n "$first" ] && [ "$first" != "$me" ]; then
          echo "[heavy] waiting (lane=default, ahead=pid ${first##*.})" >&2
        else
          echo "[heavy] waiting (lane=default, guard=mem/swap/release/land)" >&2
        fi
      fi
      sleep "$POLL"
    fi
  done
  rm -f "$me"
fi
trap 'rm -rf "$L"' EXIT
started_at=$(date +%s)
# Xcode's compile cache is keyed by content, so it is shared safely (his "do build cache now", 21 Nov). Never a shared
# .build folder: a reused test build reads another worktree's files through #filePath. HEAVY_NO_CACHE=1 skips it.
[ -n "${HEAVY_NO_CACHE:-}" ] || export XCODE_XCCONFIG_FILE="$(cd "$(dirname "$0")" && pwd)/compile-cache.xcconfig"
# A push inside this slot (`tools/heavy.sh git push`, a landing) runs its pre-push check here, never queued again.
export HEAVY_HELD=1
# Cap manual xcodebuild / swift builds to 8 jobs (leaving headroom on 12-core Macs) unless the caller set -jobs/--jobs/-j.
# Also rewrite compile-only `xcodebuild ... build` simulator UDID destinations to generic/platform=iOS Simulator so a build
# in `default` never boots a duplicate 300-process iOS Simulator beside `sim` (load 845 on 9 Dec).
if [ "${1:-}" = "xcodebuild" ]; then
  has_jobs=0; is_build=0; is_test=0
  for a in "$@"; do
    case "$a" in
      -jobs) has_jobs=1 ;;
      build) is_build=1 ;;
      test|test-without-building|build-for-testing) is_test=1 ;;
    esac
  done
  new_args=("xcodebuild")
  [ "$has_jobs" -eq 0 ] && new_args+=("-jobs" "8")
  shift 1
  rewrite_next=0
  for a in "$@"; do
    if [ "$rewrite_next" -eq 1 ]; then
      rewrite_next=0
      case "$a" in
        id=*|"platform=iOS Simulator,id="*|"platform=iOS Simulator,name="*)
          new_args+=("generic/platform=iOS Simulator") ;;
        *) new_args+=("$a") ;;
      esac
    elif [ "$is_build" -eq 1 ] && [ "$is_test" -eq 0 ] && [ "$a" = "-destination" ]; then
      new_args+=("$a")
      rewrite_next=1
    else
      new_args+=("$a")
    fi
  done
  set -- "${new_args[@]}"
elif [ "${1:-}" = "swift" ] && { [ "${2:-}" = "build" ] || [ "${2:-}" = "test" ]; }; then
  has_jobs=0; for a in "$@"; do case "$a" in -j|-j*|--jobs|--jobs=*) has_jobs=1 ;; esac; done
  if [ "$has_jobs" -eq 0 ]; then c2="$2"; shift 2; set -- swift "$c2" --jobs 8 "$@"; fi
fi
# Builds never starve his live Life (dictation took 10 s under load, 21 Nov): niceness 10, never stacked past it (a test
# spawning heavy.sh inside the niced check ran at 19 and starved past its timeout under load).
n=$(ps -o nice= -p $$)
rc=0
nice -n $(( n < 10 ? 10 - n : 0 )) "$@" || rc=$?
ended_at=$(date +%s)
if command -v jq >/dev/null 2>&1; then
  until take "$D/history.lock"; do sleep 0.1; done
  jq -nc --argjson at "$ended_at" --arg lane "${HEAVY_LANE:-default}" --arg slot "$(basename "$L")" \
    --argjson wait_s "$((started_at - queued_at))" --argjson run_s "$((ended_at - started_at))" \
    --argjson rc "$rc" --arg cwd "$cwd_label" --arg cmd "$cmd_label" \
    '{at:$at,lane:$lane,slot:$slot,wait_s:$wait_s,run_s:$run_s,rc:$rc,cwd:$cwd,cmd:$cmd}' \
    >>"$D/history.jsonl" 2>/dev/null || true
  if [ "$(wc -l <"$D/history.jsonl")" -gt 2200 ]; then
    tail -n 2000 "$D/history.jsonl" >"$D/history.$$.tmp" && mv "$D/history.$$.tmp" "$D/history.jsonl"
    rm -f "$D/history.$$.tmp"
  fi
  rm -rf "$D/history.lock"
fi
exit "$rc"
