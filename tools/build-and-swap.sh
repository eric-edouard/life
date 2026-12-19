#!/bin/zsh
# Build Life.app from main (or the revision given, from a clean checkout), verify, wait until no agent turn is open,
# swap with rollback.
set -o pipefail
: ${LIFE_SIGN_IDENTITY:=8FAFA5E5A85BE2903317DB3CB253478D856C37EE}
SP=$(cd "$(dirname "$0")" && pwd); S=${LIFE_TOOLS_STATE:-/private/tmp/life-tools}; mkdir -p "$S"
cd "${LIFE_RELEASE_REPO:-$HOME/Work/life}" || exit 1
EXPECTED=${1:-$(git rev-parse origin/main)}
[[ $(git rev-parse HEAD) == $EXPECTED ]] || { echo HEAD_CHANGED; exit 1; }
bun install >/dev/null 2>&1 || { echo INSTALL_FAILED; exit 1; }
rm -rf $S/life-build && mkdir -p $S/life-build
# The owner's builds report error categories like release builds (his yes of 19 Dec 2026): the repo's public PostHog
# ingestion token (SECURITY.md, developer reporting). An unreadable variable builds without it, as before.
: ${POSTHOG_PROJECT_TOKEN:=$(gh variable get POSTHOG_PROJECT_TOKEN 2>/dev/null)}
POSTHOG_PROJECT_TOKEN=$POSTHOG_PROJECT_TOKEN LIFE_SIGN_IDENTITY=$LIFE_SIGN_IDENTITY bun scripts/packaging/app.ts $S/life-build 2>&1 | bun scripts/gates/scrub-check.ts --mask > $S/build.log || { echo BUILD_BAD; exit 1; }
codesign --verify --deep --strict $S/life-build/Life.app || { echo BUILD_BAD; exit 1; }
STATE="$HOME/Library/Application Support/Life/state"
D="$STATE/agent-service/agent-service.sqlite"
PRIOR="$STATE/desk/desk.sqlite"
if [[ -f "$PRIOR" ]]; then
  [[ ! -f "$D" ]] || { echo MIXED_SERVICE_STORES; exit 1; }
  D="$PRIOR"
fi
n=0
# With no agent service running, an open turn is a killed run's leftover, closed at its next start.
if [[ -e "$D" ]] && pgrep -f "Life.app/Contents/Helpers/life (agent-service|desk)([[:space:]]|$)" >/dev/null; then
  # Bound the wait, but never replace a binary while work is open or the store cannot be read.
  for i in {1..36}; do
    n=$(sqlite3 -readonly "$D" < "$SP/swap-wait.sql") || { echo DRAIN_UNREADABLE; exit 1; }
    [[ "$n" = 0 ]] && break
    sleep 10
  done
fi
[[ "$n" = 0 ]] || { echo DRAIN_BUSY; exit 1; }
echo "open turns: $n"
swap_rc=0
zsh "$SP/swap-life.sh" "$S/life-build/Life.app" 2>&1 | tail -1 || swap_rc=$?
[ "$swap_rc" = "0" ] || sleep 20
pgrep -fl "Life.app/Contents/Helpers/life" | awk '{print $1,$3}' || true
git log --oneline -1
exit "$swap_rc"
