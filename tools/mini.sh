#!/bin/bash
# The build Mac: a second Mac compiles and tests so the owner's Mac does not (docs/operations.md, "The build Mac").
#   mini.sh run [--first] [--limit <minutes>] <cmd...>  run a command on this worktree's files, uncommitted ones included
#   mini.sh status                                      both slots, who waits, and GitHub's macOS jobs
#   mini.sh snapshot                                    print the commit `run` would send
# Privacy: sends this worktree's tracked and untracked files (never ignored ones) over SSH to the owner's own build Mac
# (the `life-build` alias in his private SSH config). Without the alias nothing is sent.
# `mini: ... is unreachable` with exit 75: nothing ran. Pick another place; never fall back to the owner's Mac.
# A command's own exit code passes through, 75 included.
set -uo pipefail
HOST=${LIFE_MINI_HOST:-life-build}
SLOTS=2
die() { echo "mini: $*" >&2; exit 1; }
unreachable() { echo "mini: $HOST is unreachable, nothing ran" >&2; exit 75; }
remote() { ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 "$@"; }

# Seeded from HEAD in its own index, so a force-staged ignored file (.env) can never be in it.
snapshot() {
  local tmp tree
  tmp=$(mktemp -u "${TMPDIR:-/tmp}/mini-index.XXXXXX")
  tree=$(cd "$(git rev-parse --show-toplevel)" &&
    GIT_INDEX_FILE="$tmp" git read-tree HEAD && GIT_INDEX_FILE="$tmp" git add -A && GIT_INDEX_FILE="$tmp" git write-tree)
  local rc=$?
  rm -f "$tmp"
  [ "$rc" -eq 0 ] || return "$rc"
  git commit-tree "$tree" -p HEAD -m "mini snapshot"
}

# ---- everything from here to "local" runs on the build Mac ----

busy() { [ -e "$1" ] && ! lockf -k -s -t 0 "$1" true; }

# Every process of this user that belongs to slot $1: by its marker, its program's path or its working directory. A path
# merely named in arguments does not count: a log line quoted back would kill the other slot's job. An
# Apple-signed process that left the slot and names no slot path escapes; it can waste CPU, not touch the checkout.
slot_pids() {
  local n="$1" dir="$HOME/slots/$1" me=$$ all
  # Read before filtering: a filter running beside ps would find its own pattern and never end.
  all=$(ps -U "$(id -u)" -Eww -o pid=,command=)
  {
    printf '%s\n' "$all" | grep -E "LIFE_MINI_SLOT=$n( |\$)|^ *[0-9]+ $dir/" | awk '{print $1}'
    lsof -a -u "$(id -u)" -d cwd -Fpn 2>/dev/null | awk -v d="$dir" '/^p/{p=substr($0,2)} /^n/{if (index(substr($0,2)"/", d"/")==1) print p}'
  } | sort -u | grep -vx "$me"
}
clear_slot() {
  cd "$HOME" || return 1
  local signal=TERM i pids
  for i in $(seq 1 30); do
    pids=$(slot_pids "$1")
    [ -n "$pids" ] || return 0
    [ "$i" -gt 5 ] && signal=KILL
    # shellcheck disable=SC2086
    kill -"$signal" $pids 2>/dev/null
    sleep 1
  done
  return 1
}

# Holds ticket $1 (its lockf is our parent) until a slot takes us.
queued() {
  local ticket="$1" state="$HOME/mini" head n f rc said=""
  while :; do
    head=""
    for f in $(ls "$state/tickets" | sort); do
      if [ "$f" = "$ticket" ] || busy "$state/tickets/$f"; then head="$f"; break; fi
      rm -f "$state/tickets/$f"
    done
    if [ "$head" = "$ticket" ]; then
      for n in $(seq 1 $SLOTS); do
        busy "$state/slots/$n.lock" && continue
        rm -f "$state/started.$ticket"
        lockf -k -s -t 0 "$state/slots/$n.lock" bash "$0" __hold "$n" "$ticket" "${@:2}"
        rc=$?
        # 75 is lockf's "taken" and also any command's own 75: only the started file tells them apart.
        [ -e "$state/started.$ticket" ] && { rm -f "$state/started.$ticket"; return "$rc"; }
        [ "$rc" -eq 75 ] || return "$rc"
      done
    fi
    [ -n "$said" ] || { echo "mini: waiting, $(ls "$state/tickets" | sort | grep -n -x "$ticket" | cut -d: -f1) in line" >&2; said=1; }
    sleep 2
  done
}

# Holds slot $1. Args: slot ticket commit limit-minutes subdir command...
hold() {
  local n="$1" ticket="$2" commit="$3" limit="$4" sub="$5"
  shift 5
  local state="$HOME/mini" slot="$HOME/slots/$n" rc job watch
  : >"$state/started.$ticket"
  rm -f "$state/tickets/$ticket"
  printf '%s\t%s\n' "$(date +%s)" "$(printf '%s' "$*" | tr '\n\t' '  ' | cut -c1-100)" >"$state/slots/$n.meta"
  clear_slot "$n" || { echo "mini: slot $n has processes that will not die" >&2; return 1; }
  [ -e "$slot/.git" ] || git -C "$HOME/life" worktree add -q --force --detach "$slot" "$commit" || return 1
  rm -f "$(git -C "$slot" rev-parse --absolute-git-dir)/index.lock"
  # The runner itself sits in the slot, so the next holder finds it if this connection dies.
  cd "$slot" || return 1
  echo "mini: slot $n" >&2
  # Setup runs inside the job, so the limit covers a stalled download too.
  (
    git checkout -q -f --detach "$commit" && git clean -qffdx -e .build -e node_modules &&
      bun install --frozen-lockfile --ignore-scripts >/dev/null && cd "$slot/$sub" || exit 1
    exec env LIFE_MINI_SLOT="$n" HEAVY_HELD=1 XCODE_XCCONFIG_FILE="$slot/tools/compile-cache.xcconfig" "$@" </dev/null
  ) &
  job=$!
  rm -f "$state/timeout.$ticket"
  (
    cd "$HOME" && sleep $((10#$limit * 60)) && : >"$state/timeout.$ticket" && clear_slot "$n"
  ) >/dev/null 2>&1 &
  watch=$!
  wait "$job"
  rc=$?
  pkill -P "$watch" 2>/dev/null
  kill "$watch" 2>/dev/null
  wait "$watch" 2>/dev/null
  if [ -e "$state/timeout.$ticket" ]; then
    rm -f "$state/timeout.$ticket"
    echo "mini: stopped at the $limit minute limit" >&2
    rc=124
  fi
  clear_slot "$n"
  return "$rc"
}

remote_status() {
  local state="$HOME/mini" n at cmd f waiting=0
  for n in $(seq 1 $SLOTS); do
    if busy "$state/slots/$n.lock"; then
      IFS=$'\t' read -r at cmd <"$state/slots/$n.meta"
      echo "slot $n: busy $((($(date +%s) - at) / 60)) min: $cmd"
    else
      echo "slot $n: free"
    fi
  done
  for f in "$state"/tickets/*; do busy "$f" && waiting=$((waiting + 1)); done
  echo "waiting: $waiting"
  echo "load: $(uptime | sed 's/.*averages*: //')"
}

case "${1:-}" in
  __run)
    # Args: priority(0 first, 1 normal) run-id commit limit subdir command...
    mkdir -p "$HOME/mini/tickets" "$HOME/mini/slots" "$HOME/slots"
    # What a dropped connection left behind.
    find "$HOME/mini/run" "$HOME/mini" -maxdepth 1 -type f -mtime +1 -delete 2>/dev/null
    ticket="$2.$(date +%s).$3"
    lockf -k -s -t 0 "$HOME/mini/tickets/$ticket" bash "$0" __queued "$ticket" "${@:4}"
    exit $?
    ;;
  __queued) queued "${@:2}"; exit $? ;;
  __hold) hold "${@:2}"; exit $? ;;
  __status) remote_status; exit 0 ;;
esac

# Single quotes mean the same to every remote shell; bash 3.2's %q leaves `==` and `~` for zsh to expand.
quoted() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# ---- local ----

# One queue, one protocol: a worktree's copy runs the main checkout's.
self=$(cd "$(dirname "$0")" && pwd -P)/$(basename "$0")
if [ -z "${MINI_DELEGATED:-}" ]; then
  main_git=$(git -C "$(dirname "$self")" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  main_self="${main_git%/.git}/tools/mini.sh"
  if [ -n "$main_git" ] && [ -x "$main_self" ] && [ "$main_self" != "$self" ]; then
    MINI_DELEGATED=1 exec "$main_self" "$@"
  fi
fi

# Copies this script there under its own name, so a run keeps the version it started with.
upload() { remote "$HOST" "mkdir -p mini/run && cat > mini/run/$1.sh" <"$self"; }

case "${1:-}" in
  snapshot) snapshot ;;
  status)
    if upload "status-$$" 2>/dev/null; then
      remote "$HOST" "bash mini/run/status-$$.sh __status; rm -f mini/run/status-$$.sh"
    else
      echo "build Mac: unreachable"
    fi
    echo "GitHub macOS jobs (queued or running):"
    if runs=$(gh run list --limit 60 --json databaseId,status,headBranch -q '.[] | select(.status!="completed") | "\(.databaseId) \(.headBranch)"' 2>/dev/null); then
      found=0
      while read -r id branch; do
        [ -n "$id" ] || continue
        jobs=$(gh api "repos/{owner}/{repo}/actions/runs/$id/jobs" -q '.jobs[] | select(.status!="completed") | select(.labels|join(" ")|test("macos|xcode")) | "  \(.status): \(.name)"' 2>/dev/null) || continue
        [ -n "$jobs" ] || continue
        printf '%s\n' "$jobs" | sed "s|\$| ($branch)|"
        found=1
      done <<<"$runs"
      [ "$found" -eq 1 ] || echo "  none"
    else
      echo "  unknown (gh failed)"
    fi
    ;;
  run)
    shift
    prio=1
    limit=45
    while :; do
      case "${1:-}" in
        --first) prio=0; shift ;;
        --limit) [ $# -ge 2 ] || die "--limit takes whole minutes"; limit="$2"; shift 2 ;;
        *) break ;;
      esac
    done
    [ $# -gt 0 ] || die "usage: mini.sh run [--first] [--limit <minutes>] <command...>"
    case "$limit" in '' | *[!0-9]*) die "--limit takes whole minutes" ;; esac
    sub=$(git rev-parse --show-prefix) || die "run it inside a checkout"
    commit=$(snapshot) || die "could not snapshot this worktree"
    id="$(hostname -s | tr -cd 'a-zA-Z0-9')-$$-$(date +%s)"
    upload "$id" || unreachable
    git ls-files --others --exclude-standard --full-name :/ | sed 's/^/mini: sending untracked /' >&2
    git push -q "$HOST:life" "$commit:refs/mini/$id" || die "could not push the snapshot to $HOST"
    args=""
    for a in "$prio" "$id" "$commit" "$limit" "./$sub" "$@"; do args="$args $(quoted "$a")"; done
    # A terminal, so a dropped or killed connection ends the job, queued or running.
    remote -q -tt "$HOST" "bash mini/run/$id.sh __run$args; rc=\$?; rm -f mini/run/$id.sh; git -C life update-ref -d refs/mini/$id; exit \$rc"
    rc=$?
    [ "$rc" -ne 255 ] || echo "mini: the connection to $HOST was lost; the job was stopped or did not finish" >&2
    exit "$rc"
    ;;
  *) die "usage: mini.sh run|status|snapshot" ;;
esac
