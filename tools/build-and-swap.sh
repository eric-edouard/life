#!/bin/zsh
# Build Life.app from main (or the revision given, from a clean checkout), verify, wait until no agent turn is open and
# no night runs, swap with rollback.
set -o pipefail
: ${LIFE_SIGN_IDENTITY:=8FAFA5E5A85BE2903317DB3CB253478D856C37EE}
SP=$(cd "$(dirname "$0")" && pwd); S=${LIFE_TOOLS_STATE:-/private/tmp/life-tools}
REPO=${LIFE_RELEASE_REPO:-$HOME/Work/life}
cd "$REPO" || exit 1
EXPECTED=${1:-$(git rev-parse origin/main)}
STATE="$HOME/Library/Application Support/Life/state"
PARKED="$HOME/Library/Application Support/Life/move-parked.json"
# A swap restarts the night from its beginning, and the daily backup waits for the night (24 Dec 2026: two days of nights
# cut short by swaps, no backup). So a running tick holds the swap until today's night and backup are done or out of tries
# (`isDoneFor`), and no longer than a night may take (8 h, `NIGHT_MAX_HOURS`): a hung one is freed by the swap.
night_running() {
  local pid part up
  pid=$(pgrep -f "Life.app/Contents/Helpers/life memory nightly([[:space:]]|$)" | head -1)
  [[ -n $pid ]] || return 1
  up=$(ps -o etime= -p "$pid" | tr -d ' ')
  [[ $up == *-* || $up == (0[89]|[12]?):??:?? ]] && return 1
  for part in nightly backup; do
    [[ -e "$STATE/memory/$part.json" ]] || continue
    jq -e --arg today "$(date +%F)" '.date == $today and (.status == "ok" or .attempts >= 3)' "$STATE/memory/$part.json" >/dev/null 2>&1 || return 0
  done
  return 1
}
# A parked Mac intentionally leaves Life's helpers stopped for migration, so a swap would always fail health & recovery.
[[ -s "$PARKED" ]] && { echo SWAP_PARKED; exit 1; }
# Before the build, so a long night costs no build every 15 min; again before the swap, for one that began meanwhile.
night_running && { echo NIGHT_BUSY; exit 1; }
# Build from a standing worktree outside Life's folder (and without spaces) at the exact commit, so pulls in the shared checkout can't change it mid-build (#4727).
TREE="$HOME/Library/Caches/life-build/mac-build"
OLD_TREE="$REPO/derived/mac-build"
git worktree prune
if [[ -e "$TREE/.git" ]]; then
  git -C "$TREE" checkout --quiet --force --detach "$EXPECTED" || { echo BUILD_BAD; exit 1; }
else
  mkdir -p "${TREE:h}"
  git worktree add --detach --quiet "$TREE" "$EXPECTED" || { echo BUILD_BAD; exit 1; }
fi
if [[ -e "$OLD_TREE" ]]; then
  old_real=${OLD_TREE:A}
  old_wt=""
  while IFS= read -r line; do
    [[ $line == "worktree "* ]] || continue
    wt=${line#worktree }
    if [[ ${wt:A} == "$old_real" ]]; then
      old_wt=$wt
      break
    fi
  done < <(git worktree list --porcelain)
  if [[ -n "$old_wt" ]]; then
    git worktree remove --force "$old_wt" 2>/dev/null || print -u2 -- "build-and-swap: could not remove old worktree $OLD_TREE; continuing"
  fi
fi
cd "$TREE" || exit 1
mkdir -p "$S"
bun install >/dev/null 2>&1 || { echo INSTALL_FAILED; exit 1; }
rm -rf $S/life-build && mkdir -p $S/life-build
# The owner's builds report error categories like release builds (his yes of 19 Dec 2026): the repo's public PostHog
# ingestion token (SECURITY.md, developer reporting). An unreadable variable builds without it, as before.
: ${POSTHOG_PROJECT_TOKEN:=$(gh variable get POSTHOG_PROJECT_TOKEN 2>/dev/null)}
# Local owner auto-updates embed the Catalyst app even before a Developer ID profile is provisioned on this Mac;
# distribution releases (`scripts/packaging/app.ts`) still strictly require LIFE_CATALYST_PROVISIONING_PROFILE.
catalyst_args=()
rm -f $S/build.log
if [[ -z "${LIFE_CATALYST_PROVISIONING_PROFILE:-}" && "${LIFE_SKIP_CATALYST:-}" != "1" ]]; then
  catalyst_warn="CATALYST_UNPROVISIONED: build-and-swap: LIFE_CATALYST_PROVISIONING_PROFILE not set; building local Mac Catalyst app with --allow-unprovisioned-catalyst"
  echo "$catalyst_warn"
  echo "$catalyst_warn" > $S/build.log
  catalyst_args+=(--allow-unprovisioned-catalyst)
fi
# LIFE_MAIN_UPDATER: this build has no update feed, so its menu asks release-main.sh instead (MainUpdate.swift).
POSTHOG_PROJECT_TOKEN=$POSTHOG_PROJECT_TOKEN LIFE_SIGN_IDENTITY=$LIFE_SIGN_IDENTITY LIFE_CATALYST_PROVISIONING_PROFILE=${LIFE_CATALYST_PROVISIONING_PROFILE:-} LIFE_MAIN_UPDATER=$SP/release-main.sh bun scripts/packaging/app.ts $S/life-build "${catalyst_args[@]}" 2>&1 | bun scripts/gates/scrub-check.ts --mask >> $S/build.log || { echo BUILD_BAD; exit 1; }
codesign --verify --deep --strict $S/life-build/Life.app || { echo BUILD_BAD; exit 1; }
D="$STATE/agent-service/agent-service.sqlite"
n=0
# With no agent service running, an open turn is a killed run's leftover, closed at its next start.
if [[ -e "$D" ]] && pgrep -f "Life.app/Contents/Helpers/life agent-service([[:space:]]|$)" >/dev/null; then
  # Bound the wait, but never replace a binary while work is open or the store cannot be read.
  for i in {1..36}; do
    n=$(sqlite3 -readonly "$D" < "$SP/swap-wait.sql") || { echo DRAIN_UNREADABLE; exit 1; }
    [[ "$n" = 0 ]] && break
    sleep 10
  done
fi
[[ "$n" = 0 ]] || { echo DRAIN_BUSY; exit 1; }
echo "open turns: $n"
night_running && { echo NIGHT_BUSY; exit 1; }
# A hold placed during the build stops it here. The mark comes before the read: `release-main.sh hold mac` writes its
# hold, then waits out a live mark, so one of the two always sees the other.
R=${LIFE_RELEASE_STATE:-$HOME/.local/state/life-release}; mkdir -p "$R"
print $$ >"$R/mac.swapping"; trap 'rm -f "${R:?}/mac.swapping"' EXIT
[[ -s "$R/hold" || -s "$R/mac.hold" ]] && { echo SWAP_HELD; exit 1; }
[[ -s "$PARKED" ]] && { echo SWAP_PARKED; exit 1; }
date +%s >"$R/mac.swap-at"
swap_rc=0
zsh "$SP/swap-life.sh" "$S/life-build/Life.app" 2>&1 | tail -5 || swap_rc=$?
if [ "$swap_rc" = "0" ]; then print -r -- "${EXPECTED:0:9} at $(date '+%F %T')" >"$R/mac.swapped"; else sleep 20; fi
pgrep -fl "Life.app/Contents/Helpers/life" | awk '{print $1,$3}' || true
git log --oneline -1
exit "$swap_rc"
