#!/bin/bash
# heavy.sh <cmd...>: run heavy local jobs (check, tests, xcodebuild, simulator) across the Mac:
# one heavy job at a time, whether default, sim or mac (the owner's Mac, 23 Dec: three at once), and one per other lane
# (land, light, release, push) beside it.
# First come, first served in that one queue (HEAVY_PRIORITY=1 and mac jump ahead; sorted numerically per dot-separated field).
# A default or sim job starts whenever memory/swap are safe and no release build or landing is running (never gated on vm.loadavg,
# which a booted iOS Simulator inflates to 300+).
# Fast commands (bun check, bun lint, bun run lint:changed, or bun test on 1-10 explicit test files) auto-route to light when HEAVY_LANE is unset;
# I/O-bound evals (bun scripts/evals/*) auto-route to eval;
# plain `git push` serializes pushes separately (use HEAVY_LANE=land to land).
# push leaves HEAVY_HELD unset so pre-push's `bun run check` still queues in default or light instead of bypassing the gate.
# Never hold HEAVY_LANE=sim across LLM turns with sleep loops: it holds every heavy job. Wrap only the simulator command.
# HEAVY_LANE=land: a landing run; its own lane, one at a time.
# HEAVY_LANE=release: the phone install; starts at once and pauses queued default and sim jobs.
# HEAVY_LANE=mac: a Life.app build: next in the queue, and never behind a phone build, which can hold `release` for an hour.
# HEAVY_LANE=sim: iOS Simulator jobs (e2e:phone, e2e:demo, mock screenshots); queues like default, under its own lock name.
# HEAVY_LANE=light: a fast job (one test file, one bun check, lint:changed, already-passed check); up to 3 concurrent slots, memory-guarded.
# HEAVY_LANE=eval: I/O-bound LLM/network evals (scripts/evals/*); up to 3 concurrent slots, memory-guarded, never blocks default.
# The locks are shared by every session's builders, and by any repo on the Mac: run this script by its absolute path.
# A job already inside a slot (HEAVY_HELD) runs at once: waiting would deadlock on its own parent's lock (28 Nov: a
# build-and-swap wrapped in heavy.sh waited 35 minutes on the release lock it held, and every push queued behind it).
if [ -n "${HEAVY_HELD:-}" ]; then
  case "${1:-}" in
    --release-remote|--release-local|--release-fallback) ;;
    *) exec "$@" ;;
  esac
fi
# Delegate to the main checkout's heavy.sh when running from a worktree (skipped in isolated test states) so worktrees inherit fixes.
if [ -z "${HEAVY_DELEGATED:-}" ] && [ -z "${LIFE_TOOLS_STATE:-}" ]; then
  self_dir=$(cd "$(dirname "$0")" && pwd -P)
  main_git=$(env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR git -C "$self_dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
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
# Fast commands auto-route to light and I/O-bound evals auto-route to eval when HEAVY_LANE is unset.
if [ -z "${HEAVY_LANE:-}" ]; then
  case "$*" in
    "git push"|"git push "*) HEAVY_LANE="push" ;;
    "bun check"|"bun check "*|"bun lint"|"bun lint "*|"bun run lint:changed"|"bun run lint:changed "*|"bun lint:changed"|"bun lint:changed "*|"bun scripts/gates/changed-lint.ts"|"bun scripts/gates/changed-lint.ts "*) HEAVY_LANE="light" ;;
    "bun scripts/evals/"*|"bun ./scripts/evals/"*|"bun run scripts/evals/"*|"bun run ./scripts/evals/"*) HEAVY_LANE="eval" ;;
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
# Swift and Xcode compile on every core, so they are never light or eval; non-simulator swift test/build never uses sim.
case "${HEAVY_LANE:-} $*" in
  "light swift "*|light*"swift test"*|light*"swift build"*|light*xcodebuild*|light*gradlew*) HEAVY_LANE="" ;;
  "eval swift "*|eval*"swift test"*|eval*"swift build"*|eval*xcodebuild*|eval*gradlew*) HEAVY_LANE="" ;;
  "sim swift "*|sim*"swift test"*|sim*"swift build"*) HEAVY_LANE="" ;;
esac
# These lanes run beside the heavy job. Any other name queues for the one heavy slot, so a made-up lane never skips it.
is_side_lane=0
case "${HEAVY_LANE:-}" in
  release|land|push|light|eval) is_side_lane=1 ;;
  sim|mac) ;;
  *) HEAVY_LANE="" ;;
esac
L=""
queued_at=$(date +%s)
cmd_label=$(printf '%s' "$*" | tr '\n\r\t' '   ' | cut -c1-120)
cwd_label=$(basename "$PWD")
# Take a lock folder atomically; a dead holder's lock (or a pid-less one older than 10 s) is reaped under a reap guard.
mtime() {
  if [ "$(uname)" = Darwin ]; then
    stat -f %m "$1" 2>/dev/null || echo 0
  else
    stat -c %Y "$1" 2>/dev/null || echo 0
  fi
}
take() {
  local d="$1" p age
  if ! mkdir "$d" 2>/dev/null; then
    p=$(cat "$d/pid" 2>/dev/null)
    if [ -n "$p" ]; then
      kill -0 "$p" 2>/dev/null && return 1
    else
      age=$(( $(date +%s) - $(mtime "$d") ))
      [ "$age" -lt 10 ] && return 1
    fi
    if mkdir "$d.reap" 2>/dev/null; then
      p=$(cat "$d/pid" 2>/dev/null)
      if [ -n "$p" ] && ! kill -0 "$p" 2>/dev/null; then
        rm -rf "$d"
      elif [ -z "$p" ] && [ $(( $(date +%s) - $(mtime "$d") )) -ge 10 ]; then
        rm -rf "$d"
      fi
      rmdir "$d.reap" 2>/dev/null
    else
      [ $(( $(date +%s) - $(mtime "$d.reap") )) -ge 10 ] && rmdir "$d.reap" 2>/dev/null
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
slot_active() {
  local d="$1" p age
  [ -d "$d" ] || return 1
  p=$(cat "$d/pid" 2>/dev/null)
  if [ -n "$p" ]; then
    kill -0 "$p" 2>/dev/null
    return $?
  fi
  age=$(( $(date +%s) - $(mtime "$d") ))
  [ "$age" -lt 10 ]
}
release_lock() {
  [ -n "${L:-}" ] && [ "$(cat "$L/pid" 2>/dev/null)" = "$$" ] && rm -rf "$L"
  return 0
}
# Older copies may still hold the two retired slots. Never take them or remove their locks.
legacy_slots=("$D/check.lock.2" "$D/check.lock.3")
is_land_or_release_active() {
  if slot_active "$D/check.lock.release"; then
    local owner
    owner=$(cat "$D/check.lock.release/pid" 2>/dev/null)
    [ -n "$owner" ] && [ -f "$D/check.lock.release/remote.$owner" ] || return 0
  fi
  slot_active "$D/check.lock.land" && return 0
  local lf
  for lf in "$D"/land.waiting.*; do
    [ -f "$lf" ] || continue
    kill -0 "${lf##*.}" 2>/dev/null && return 0 || rm -f "$lf"
  done
  return 1
}
release_priority_waiting() {
  local pf
  for pf in "$D"/release.priority.*; do
    [ -f "$pf" ] || continue
    kill -0 "${pf##*.}" 2>/dev/null && return 0 || rm -f "$pf"
  done
  return 1
}
# default, sim and mac keep their own lock names, so older copies still see them, but exclude each other.
heavy_slots=("$D/check.lock" "$D/check.lock.sim" "$D/check.lock.mac" "${legacy_slots[@]}")
heavy_holder() {
  local d
  for d in "${heavy_slots[@]}"; do
    [ "$d" != "$L" ] && slot_active "$d" && { echo "$d"; return 0; }
  done
  return 1
}
heavy_blocked() {
  heavy_holder >/dev/null && return 0
  [ "${HEAVY_LANE:-}" != mac ] && is_land_or_release_active
}
waited=0
# How often a waiting job looks again; its test (scripts/gates/heavy-lane-wait.test.ts) shortens it.
POLL=${LIFE_HEAVY_POLL:-2}
# Only the OTA child of the owning release may lend the default slot. Keep mutual
# exclusion between releases. Closing admission before draining pairs with the
# default worker's second check after it takes its slot.
if [[ ${1:-} = --release-remote || ${1:-} = --release-local || ${1:-} = --release-fallback ]]; then
  release="$D/check.lock.release"
  owns_release() {
    [ "${HEAVY_LANE:-}" = release ] && [ -n "${HEAVY_RELEASE_OWNER:-}" ] &&
      [ "$(cat "$release/pid" 2>/dev/null)" = "$HEAVY_RELEASE_OWNER" ] && kill -0 "$HEAVY_RELEASE_OWNER" 2>/dev/null
  }
  owns_release || { echo "Release lock lost" >&2; exit 1; }
  if [ "$1" = --release-remote ]; then
    touch "$release/remote.$HEAVY_RELEASE_OWNER" || exit 1
    exit 0
  fi
  rm -f "$release/remote.$HEAVY_RELEASE_OWNER" || exit 1
  # Download and signing only need exclusion. A new local compile also needs headroom.
  while owns_release; do
    if slot_active "$D/check.lock" || slot_active "${legacy_slots[0]}" || slot_active "${legacy_slots[1]}"; then
      reason="default jobs finish"
    elif [ "$1" = --release-fallback ] && read_memory_guard && is_memory_blocked; then
      reason="memory pressure clears for fallback"
    else
      owns_release && exit 0
      break
    fi
    [ "$waited" -eq 1 ] || echo "[heavy] resuming release after $reason" >&2
    waited=1
    sleep "$POLL"
  done
  echo "Release lock lost during resume" >&2
  exit 1
fi
if [ "$is_side_lane" -eq 1 ]; then
  poll=$POLL; { [ "$HEAVY_LANE" = "light" ] || [ "$HEAVY_LANE" = "eval" ]; } && [ -z "${LIFE_HEAVY_POLL:-}" ] && poll=1
  lane_slots=("$D/check.lock.${HEAVY_LANE}")
  use_mem_guard=0
  case "$HEAVY_LANE" in
    light|eval)
      lane_slots+=("$D/check.lock.${HEAVY_LANE}.2" "$D/check.lock.${HEAVY_LANE}.3")
      use_mem_guard=1
      ;;
  esac
  lw=""
  rp=""
  if [ "$HEAVY_LANE" = "land" ]; then
    lw="$D/land.waiting.$$"; : >"$lw"
  elif [ "$HEAVY_LANE" = "release" ] && [ "${HEAVY_PRIORITY:-0}" = "1" ]; then
    rp="$D/release.priority.$$"; : >"$rp"
  fi
  trap 'rm -f "$lw" "$rp"; release_lock' EXIT
  until [ -n "$L" ]; do
    if [ "$HEAVY_LANE" = "release" ] && [ -z "$rp" ] && release_priority_waiting; then
      [ "$waited" -eq 0 ] && { waited=1; echo "[heavy] waiting (lane=release, yielding to priority release)" >&2; }
      sleep "$poll"
      continue
    fi
    if [ "$use_mem_guard" -eq 1 ]; then
      read_memory_guard
      if is_memory_blocked; then
        [ "$waited" -eq 0 ] && { waited=1; echo "[heavy] waiting (lane=$HEAVY_LANE, guard=mem/swap)" >&2; }
        sleep "$poll"
        continue
      fi
    fi
    for slot in "${lane_slots[@]}"; do
      if take "$slot"; then
        L="$slot"
        break
      fi
    done
    if [ -n "$L" ]; then
      if [ "$HEAVY_LANE" = "release" ] && [ -z "$rp" ] && release_priority_waiting; then
        release_lock
        L=""
        [ "$waited" -eq 0 ] && { waited=1; echo "[heavy] waiting (lane=release, yielding to priority release)" >&2; }
        sleep "$poll"
        continue
      fi
    else
      [ "$waited" -eq 0 ] && { waited=1; echo "[heavy] waiting (lane=$HEAVY_LANE, holder=$(holder_info "${lane_slots[0]}"))" >&2; }
      sleep "$poll"
    fi
  done
  [ -n "$rp" ] && rm -f "$rp"
  # A landing waits for any already-running default build (including legacy numbered slots during rollout) to drain so both don't peg 100% CPU and time out tests.
  if [ "$HEAVY_LANE" = "land" ]; then
    for d in "$D/check.lock" "${legacy_slots[@]}"; do
      waited=0
      while slot_active "$d"; do
        [ "$waited" -eq 0 ] && { waited=1; echo "[heavy] waiting (lane=land, slot=$(basename "$d"), draining default=$(holder_info "$d"))" >&2; }
        sleep "$POLL"
      done
    done
    rm -f "$lw"
  fi
else
  own="$D/check.lock${HEAVY_LANE:+.$HEAVY_LANE}"
  # A Life.app build is always next: a head paused by a release, a landing or low memory must not hold it.
  if [ "${HEAVY_LANE:-}" = mac ]; then
    me="$Q/0.0.$(date +%s).$$"
  elif [ "${HEAVY_PRIORITY:-0}" = "1" ]; then
    me="$Q/0.$(date +%s).$$"
  else
    me="$Q/$(date +%s).$$"
  fi
  : >"$me"
  trap 'rm -f "$me"; release_lock' EXIT
  until [ -n "$L" ]; do
    first=""
    for f in $(ls "$Q" | sort -t. -k1,1n -k2,2n -k3,3n -k4,4n); do
      kill -0 "${f##*.}" 2>/dev/null && { first="$Q/$f"; break; } || rm -f "$Q/$f"
    done
    if [ "$first" = "$me" ]; then
      # Crash guard (his ask, 21 Nov): no new default or sim job while memory is short or swap is large.
      read_memory_guard
      if { [ "${HEAVY_LANE:-}" = mac ] || ! is_memory_blocked; } && ! heavy_blocked && take "$own"; then
        L="$own"
        # A landing or a job that jumped the queue may have started between the guard and mkdir. Yield if it won the race.
        if heavy_blocked; then
          release_lock
          L=""
        fi
      fi
    fi
    if [ -z "$L" ]; then
      if [ "$waited" -eq 0 ]; then
        waited=1
        holder_slot=$(heavy_holder)
        if [ -n "$holder_slot" ]; then
          echo "[heavy] waiting (lane=${HEAVY_LANE:-default}, slots=1, slot=$(basename "$holder_slot"), holder=$(holder_info "$holder_slot"))" >&2
        elif [ -n "$first" ] && [ "$first" != "$me" ]; then
          echo "[heavy] waiting (lane=${HEAVY_LANE:-default}, ahead=pid ${first##*.})" >&2
        else
          echo "[heavy] waiting (lane=${HEAVY_LANE:-default}, guard=mem/swap/release/land)" >&2
        fi
      fi
      sleep "$POLL"
    fi
  done
  rm -f "$me"
fi
trap 'release_lock' EXIT
started_at=$(date +%s)
# Xcode's compile cache is keyed by content, so it is shared safely (his "do build cache now", 21 Nov). Never a shared
# .build folder: a reused test build reads another worktree's files through #filePath. HEAVY_NO_CACHE=1 skips it.
[ -n "${HEAVY_NO_CACHE:-}" ] || export XCODE_XCCONFIG_FILE="$(cd "$(dirname "$0")" && pwd)/compile-cache.xcconfig"
# A job inside a heavy slot runs nested commands here without re-queuing. Plain `git push` (lane=push) only serializes
# pushes and leaves HEAVY_HELD unset so pre-push's `bun run check` still queues in default or light (and re-delegates).
lane="${HEAVY_LANE:-default}"
if [ "$lane" = release ]; then export HEAVY_RELEASE_OWNER=$$; fi
if [ "$lane" = "push" ]; then
  unset HEAVY_HELD HEAVY_LANE HEAVY_DELEGATED
else
  export HEAVY_HELD=1
fi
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
# Builds never starve his live Life (dictation took 10 s under load, 21 Nov). Not `nice`: macOS schedules by QoS and
# ignores it (30 Dec 2026, core/platform.ts). Everything the command starts inherits this, and it never stacks.
behind=(); [ -x /usr/sbin/taskpolicy ] && behind=(/usr/sbin/taskpolicy -c utility)
rc=0
${behind[@]+"${behind[@]}"} "$@" || rc=$?
ended_at=$(date +%s)
if command -v jq >/dev/null 2>&1; then
  until take "$D/history.lock"; do sleep 0.1; done
  jq -nc --argjson at "$ended_at" --arg lane "$lane" --arg slot "$(basename "$L")" \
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
