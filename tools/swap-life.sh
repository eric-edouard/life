#!/bin/zsh
# Gated swap: keep the previous app, roll back if the helpers don't come up in 10 min or crash-loop in their first 90 s.
NEW=$1
EXPECTED=$(plutil -extract CFBundleVersion raw -o - "$NEW/Contents/Info.plist") || exit 1
[[ -n $EXPECTED ]] || exit 1
# Overridable for its test (scripts/release/swap-life.test.ts), which also stubs osascript, pkill, pgrep, open and sleep.
APPS=${LIFE_APPS_DIR:-/Applications}
LOGS=${LIFE_LOG_DIR:-"$HOME/Library/Application Support/Life/state/log"}
# Kept without `.app`: macOS sends `life-setup://` links to any app that answers them, and on 23 Dec 2026 it started the
# kept copy, whose helpers ran beside the real ones on his data.
PREVIOUS_APP="$APPS/Life-previous"
PREVIOUS=$(plutil -extract CFBundleVersion raw -o - "$APPS/Life.app/Contents/Info.plist") || exit 1
[[ -n $PREVIOUS ]] || exit 1
MACHINE="$HOME/Library/Application Support/Life"
previous_service=agent-service
[[ -d "$MACHINE/state/desk" ]] && previous_service=desk
helpers_ready() {
  local service=$1 key=agentService h off
  [[ "$service" = desk ]] && key=desk
  for h in archive watch; do
    pgrep -f "Life.app/Contents/Helpers/life ${h}([[:space:]]|$)" >/dev/null || return 1
  done
  off=$(plutil -extract "$key.off" raw -o - "$MACHINE/state/settings.json" 2>/dev/null)
  [[ "$off" = true || "$off" = 1 ]] && return 0
  pgrep -f "Life.app/Contents/Helpers/life ${service}([[:space:]]|$)" >/dev/null
}
# Escape dots in $APPS and match the exact embedded Catalyst bundle path (never a lookalike like LifeXapp).
CATALYST_PATTERN="^${APPS//./\\.}/Life\\.app/Contents/Helpers/Life\\.app/"
stop_catalyst_client() {
  pkill -TERM -f "$CATALYST_PATTERN"
  for _ in {1..10}; do
    pgrep -f "$CATALYST_PATTERN" >/dev/null || return 0
    sleep 1
  done
  pkill -KILL -f "$CATALYST_PATTERN"
  sleep 1
}
# In the background and marked as a machine's launch: Life opens no window (`LaunchArgument.byMachine`, MacRecovery).
open_life() { open -g $APPS/Life.app --args --by-machine; }
had_backup=0
[[ -d "$MACHINE/naming-backup" ]] && had_backup=1
rollback() {
  # An older binary cannot read a partially published or newly upgraded installation.
  if [[ -e "$MACHINE/naming-in-progress" || ( $had_backup = 0 && -e "$MACHINE/naming-backup" ) ]]; then
    echo "$1: SWAP_RECOVERY_REQUIRED keeping both apps for data recovery"
    exit 1
  fi
  echo "$1: rolling back"
  osascript -e 'quit app "Life"'; sleep 8; stop_catalyst_client; pkill -f "^$APPS/Life.app/Contents/Helpers/life "
  if rm -rf $APPS/Life.app && mv $PREVIOUS_APP $APPS/Life.app && open_life &&
    [[ $(plutil -extract CFBundleVersion raw -o - "$APPS/Life.app/Contents/Info.plist") == $PREVIOUS ]]; then
    START=$(date -u +%Y-%m-%dT%H:%M:%S)
    for i in {1..120}; do
      sleep 5
      if helpers_ready "$previous_service"; then
        sleep 90
        local crashes
        crashes=$(crashes_since) || break
        if [[ -n $crashes ]] && (( crashes < 3 )); then
          echo "SWAP_ROLLBACK_OK previous $PREVIOUS"; exit 1
        fi
        break
      fi
    done
  fi
  echo "SWAP_RECOVERY_FAILED previous $PREVIOUS"; exit 1
}
# Helper crashes logged since $START (log lines stamp `time`); with an argument, only that command's, and fails when none.
# The log is one file a UTC day: the start's day and, past midnight, today's.
crashes_since() {
  local -a logs=("$LOGS/${START[1,10]}.jsonl")
  [[ $(date -u +%Y-%m-%d) != ${START[1,10]} ]] && logs+=("$LOGS/$(date -u +%Y-%m-%d).jsonl")
  local count
  count=$(grep -h '\"step\":\"crash\"' $logs 2>/dev/null |
    awk -v start="$START" -v command="$1" '
      { stamp=$0; if (!sub(/^.*"time":"/, "", stamp)) { bad=1; exit }
        sub(/".*$/, "", stamp)
        if (substr(stamp,1,19) >= start && (command == "" || index($0, "\"command\":\"" command "\""))) n++ }
      END { if (bad) exit 1; print n+0 }') || return 1
  print -r -- "$count"
  [[ $1 == "" || $count != 0 ]]
}
osascript -e 'quit app "Life"'; sleep 8
stop_catalyst_client
pkill -f "^$APPS/Life.app/Contents/Helpers/life " ; sleep 2
rm -rf $PREVIOUS_APP $APPS/Life-previous.app && mv $APPS/Life.app $PREVIOUS_APP || { echo SWAP_STOPPED; exit 1; }
START=$(date -u +%Y-%m-%dT%H:%M:%S)
# Copy beside the build, then one rename into place: once LaunchServices registers a half-copied Life.app, App Management
# denies the release job's writes inside it (the 20 Dec 2026 rollback). The build folder is on /Applications' volume.
INCOMING="${NEW:h}/Life-incoming"
rm -rf "$INCOMING" && ditto "$NEW" "$INCOMING" && mv "$INCOMING" $APPS/Life.app && open_life
[[ $(plutil -extract CFBundleVersion raw -o - "$APPS/Life.app/Contents/Info.plist") == $EXPECTED ]] || rollback "BUNDLE VERSION MISMATCH"
up=0
# Up to 10 min: the app runs this release's memory migrations (each committed in his data repo) before any helper starts.
for i in {1..120}; do
  sleep 5
  helpers_ready agent-service && { up=$((i*5)); break; }
  crashes_since 'app' >/dev/null && rollback "APP START CRASHED"
done
[ $up = 0 ] && rollback "HELPERS DID NOT START"
sleep 90
crashes=$(crashes_since) || rollback "CRASH LOG UNREADABLE"
[ "$crashes" -ge 3 ] && rollback "HELPERS CRASH-LOOP ($crashes crashes)"
echo "SWAP_OK after ${up}s, no crash loop in 90 s"
exit 0
