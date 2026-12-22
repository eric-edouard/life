#!/bin/bash
# The Mac recovery rehearsal, on a disposable runner only: the real, signed and stapled apps of two published releases in
# /Applications, the watcher from this checkout under launchd, and an agent-service store the new version can't open.
#   check-mac-recovery.sh <rollback|repair> <previous Life zip> <new Life zip>
# rollback: the new version fails before its first durable write, so the watcher puts the previous app back.
# repair:   it fails after that write, so the watcher parks for repair and never puts an older app over converted data.
# Published apps keep phone installs off, so nothing here asks them to arm an update or report health: the hand-over from
# the phone's tap and the 90-second healthy window (`updated`, `rolledBack`) stay unproven by this script.
set -euo pipefail
mode=$1 old_zip=$2 new_zip=$3
[[ ${GITHUB_ACTIONS:-} == true && $(uname) == Darwin && ! -e /Applications/Life.app ]] ||
  { echo "Only run on a clean disposable Mac runner." >&2; exit 1; }
[[ $mode == rollback || $mode == repair ]] || { echo "Unknown mode $mode" >&2; exit 1; }

app=/Applications/Life.app
support="$HOME/Library/Application Support/Life"
state="$support/state"
people="$support/data/truth/people.yaml"
root="$state/host-update"
store="$state/agent-service/agent-service.sqlite"
work=$(mktemp -d "$RUNNER_TEMP/recovery.XXXXXX")

fail() {
  echo "FAILED: $*" >&2
  cat "$root/transaction.json" "$root"/*/migration.json >&2 2>/dev/null || true
  pgrep -fl "^$app/" >&2 || true
  tail -n 40 "$HOME"/Library/Logs/life-*.log >&2 2>/dev/null || true
  exit 1
}
# wait_for <seconds> <what> <command...>
wait_for() {
  local end=$((SECONDS + $1)) what=$2
  shift 2
  until "$@" 2>/dev/null; do
    ((SECONDS < end)) || fail "timed out waiting for $what"
    sleep 2
  done
}
version_of() { /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$1/Contents/Info.plist"; }
shape_of() { tr -d '[:space:]' <"$1/Contents/Resources/rollback-shape.txt"; }
is_running() { pgrep -f "^$app/Contents/MacOS/Life" >/dev/null; }
is_stopped() { ! pgrep -f "^$app/" >/dev/null; }
# What an unpaired caller of the phone's own update route is told: the gateway answers, not just listens.
is_answering() { [[ $(curl -s -m 5 -w ' %{http_code}' http://127.0.0.1:46200/host-update) == "unauthorized 401" ]]; }
phase() { jq -r .phase "$root/transaction.json"; }
is_phase() { [[ $(phase) == "$1" ]]; }
watcher() { cat "$dir/watcher"; }
is_watched_anew() { [[ $(watcher) != "$1" ]] && kill -0 "$(watcher)"; }

ditto -x -k "$old_zip" "$work/old"
ditto -x -k "$new_zip" "$work/new"
old=$(version_of "$work/old/Life.app") new=$(version_of "$work/new/Life.app")
for one in "$work/old/Life.app" "$work/new/Life.app"; do
  spctl --assess --type execute "$one"
  xcrun stapler validate -q "$one"
done

# The previous release is set up and runs once, so the update meets the state it really leaves. The environment is the
# app's own (`Helper.environment`): Life starts nothing before setup made its data.
ditto "$work/old/Life.app" "$app"
helpers="$app/Contents/Helpers"
mkdir -p "$support"
(
  cd "$support"
  PATH="$helpers/tools/bin:$helpers:$PATH" GIT_TEMPLATE_DIR="" LIFE_CODE_DIR="$app/Contents/Resources/life" \
    LIFE_OWNER_DATA_DIR="$support/data" LIFE_STATE_DIR="$state" \
    "$helpers/life" init --name Sample --engine codex --language English
) || fail "$old could not be set up"
open "$app"
wait_for 120 "$old to serve" is_answering
osascript -e 'quit app id "app.life.mac"'
wait_for 60 "$old to stop" is_stopped
echo "$old ran from /Applications and stopped"

mkdir -p "$(dirname "$store")"
rm -f "$store"*
# A file that is no database stops admission before it asks for the write boundary; an empty one, inside the conversion.
if [[ $mode == rollback ]]; then printf 'not a database, on purpose' >"$store"; else : >"$store"; fi
before=$(shasum "$store" "$people")

# What Transaction.arm writes.
id=$(uuidgen)
dir="$root/$id"
label="app.life.mac.recovery.$id"
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$dir" "$HOME/Library/LaunchAgents"
chmod 700 "$root" "$dir"
ditto "$app" "$dir/Previous.app"
cp "$LIFE_RECOVERY" "$dir/LifeRecovery"
now=$(($(date +%s) * 1000))
jq -n --arg id "$id" --arg old "$old" --arg new "$new" --arg shape "$(shape_of "$work/old/Life.app")" \
  --arg next "$(shape_of "$work/new/Life.app")" --argjson now "$now" \
  '{id: $id, old: $old, target: $new, shape: $shape, targetShape: $next, recoveryProtocol: 2, started: $now, phase: "prepared", since: $now}' \
  >"$root/transaction.json"
plutil -create xml1 "$plist"
plutil -insert Label -string "$label" "$plist"
plutil -insert ProgramArguments -json "$(jq -cn --arg exe "$dir/LifeRecovery" '[$exe]')" "$plist"
plutil -insert RunAtLoad -bool true "$plist"
plutil -insert KeepAlive -json '{"SuccessfulExit":false}' "$plist"
plutil -insert ThrottleInterval -integer 10 "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
wait_for 60 "the watcher" test -s "$dir/ready"

printf '"%s"' "$id" >"$dir/begin"
wait_for 30 "installing" is_phase installing
first=$(watcher)
kill -9 "$first"
wait_for 60 "launchd to restart the watcher" is_watched_anew "$first"
echo "launchd restarted the killed watcher"

rm -rf "$app"
mv "$work/new/Life.app" "$app"
open "$app"
wait_for 60 "$new to start" is_running

if [[ $mode == rollback ]]; then
  # The watcher gives a version that says nothing ten minutes before it goes back.
  wait_for 900 "the rollback" is_phase restored
  [[ $(version_of "$app") == "$old" ]] || fail "expected $old back"
  codesign --verify --deep --strict "$app"
  wait_for 60 "$old to start again" is_running
  wait_for 120 "$old to serve again" is_answering
  [[ ! -e $dir/write-boundary.ack ]] || fail "the write boundary was crossed"
  [[ $(shasum "$store" "$people") == "$before" ]] || fail "the rollback touched the data"
  echo "$new failed before its first write: $old is back, signed, serving, with its data untouched"
else
  wait_for 300 "the park" is_phase repairNeeded
  jq -e '.writeBoundaryAt > 0' "$root/transaction.json" >/dev/null || fail "no write boundary stamped"
  [[ $(jq -r . "$dir/write-boundary.ack") == "$id" ]] || fail "no write boundary acknowledged"
  jq -e '.stage == "failed"' "$dir/migration.json" >/dev/null || fail "the conversion did not fail"
  wait_for 30 "the watcher to retire" test ! -e "$plist"
  sleep 60
  is_phase repairNeeded || fail "left repairNeeded"
  [[ $(version_of "$app") == "$new" ]] || fail "an older app replaced $new"
  [[ $(shasum "$people") == "$(tail -n 1 <<<"$before")" ]] || fail "the data changed"
  if ! is_running || ! is_answering; then fail "$new stopped serving"; fi
  echo "$new failed after its first write: parked for repair, no rollback, still serving"
fi
