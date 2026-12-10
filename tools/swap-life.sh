#!/bin/zsh
# Gated swap: keep the previous app, roll back if the helpers don't come up in 10 min or crash-loop in their first 90 s.
NEW=$1
# Overridable for its test (scripts/release/swap-life.test.ts), which also stubs osascript, pkill, pgrep, open and sleep.
APPS=${LIFE_APPS_DIR:-/Applications}
LOGS=${LIFE_LOG_DIR:-"$HOME/Library/Application Support/Life/state/log"}
rollback() {
  echo "$1: rolling back"
  osascript -e 'quit app "Life"'; sleep 8; pkill -f "^$APPS/Life.app/Contents/Helpers/life "
  rm -rf $APPS/Life.app && mv $APPS/Life-previous.app $APPS/Life.app && open $APPS/Life.app
  exit 1
}
# Helper crashes logged since $START (log lines stamp `time`); with an argument, only that command's, and fails when none.
# The log is one file a UTC day: the start's day and, past midnight, today's.
crashes_since() {
  local -a logs=("$LOGS/${START[1,10]}.jsonl")
  [[ $(date -u +%Y-%m-%d) != ${START[1,10]} ]] && logs+=("$LOGS/$(date -u +%Y-%m-%d).jsonl")
  grep -h '"step":"crash"' $logs 2>/dev/null | python3 -I -c "
import sys,json
n=sum(1 for l in sys.stdin if (e:=json.loads(l))['time'][:19]>='$START' and ('$1'=='' or e.get('command')=='$1'))
print(n); sys.exit(0 if n or '$1'=='' else 1)"
}
osascript -e 'quit app "Life"'; sleep 8
pkill -f "^$APPS/Life.app/Contents/Helpers/life " ; sleep 2
rm -rf $APPS/Life-previous.app && mv $APPS/Life.app $APPS/Life-previous.app
START=$(date -u +%Y-%m-%dT%H:%M:%S)
ditto "$NEW" $APPS/Life.app && open $APPS/Life.app
up=0
# Up to 10 min: the app runs this release's memory migrations (each committed in his data repo) before any helper starts.
for i in {1..120}; do
  sleep 5; ok=0
  for h in archive watch desk; do pgrep -f "Life.app/Contents/Helpers/life $h" >/dev/null && ok=$((ok+1)); done
  [ $ok = 3 ] && { up=$((i*5)); break; }
  crashes_since 'app' >/dev/null && rollback "APP START CRASHED"
done
[ $up = 0 ] && rollback "HELPERS DID NOT START"
sleep 90
crashes=$(crashes_since)
[ "$crashes" -ge 3 ] && rollback "HELPERS CRASH-LOOP ($crashes crashes)"
echo "SWAP_OK after ${up}s, no crash loop in 90 s"
exit 0
