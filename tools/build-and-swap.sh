#!/bin/zsh
# Build Life.app from main, verify, wait until no agent turn is open, swap with rollback.
set -o pipefail
: ${LIFE_SIGN_IDENTITY:=8FAFA5E5A85BE2903317DB3CB253478D856C37EE}
SP=$(cd "$(dirname "$0")" && pwd); S=${LIFE_TOOLS_STATE:-/private/tmp/life-tools}; mkdir -p "$S"
cd "${LIFE_RELEASE_REPO:-$HOME/Work/life}" || exit 1
EXPECTED=${1:-$(git rev-parse origin/main)}
[[ $(git rev-parse HEAD) == $EXPECTED ]] || { echo HEAD_CHANGED; exit 1; }
bun install >/dev/null 2>&1 || { echo INSTALL_FAILED; exit 1; }
rm -rf $S/life-build && mkdir -p $S/life-build
LIFE_SIGN_IDENTITY=$LIFE_SIGN_IDENTITY bun scripts/packaging/app.ts $S/life-build 2>&1 | bun scripts/gates/scrub-check.ts --mask > $S/build.log || { echo BUILD_BAD; exit 1; }
codesign --verify --deep --strict $S/life-build/Life.app || { echo BUILD_BAD; exit 1; }
D="$HOME/Library/Application Support/Life/state/desk/desk.sqlite"
# Wait (6 min at most) for running turns, his asks' included (swap-wait.sql).
for i in {1..36}; do n=$(sqlite3 "$D" < "$SP/swap-wait.sql"); [ "$n" = "0" ] && break; sleep 10; done
[ "$n" = "0" ] || echo "swapping anyway after 6 min: $n turn(s) still running"
echo "open turns: $n"
swap_rc=0
zsh "$SP/swap-life.sh" "$S/life-build/Life.app" 2>&1 | tail -1 || swap_rc=$?
[ "$swap_rc" = "0" ] || sleep 20
pgrep -fl "Life.app/Contents/Helpers/life" | awk '{print $1,$3}' || true
git log --oneline -1
exit "$swap_rc"
