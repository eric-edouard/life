#!/bin/zsh
# release-main.sh [tick|status|install <mail-to>]: the owner's Life follows main with no one at the keys.
# tick (its LaunchAgent, every 2 min): once origin/main has rested 10 min, release what its new commits touch, one target
# at a time: the Mac app (build-and-swap.sh, a BUILD_BAD retried once), the phone (OTA, at most one per 3 h unless a PR
# says "phone-urgent"), the push relay and the web relay (fly; the web relay since the owner's yes of 10 Dec 2026). Each target keeps the last sha it released and the last that failed: a
# failed sha is never retried and mails him once. Skipped on battery under 20 %, low memory or high swap, or beside a release.
source ~/.zshrc >/dev/null 2>&1; unset GITHUB_TOKEN GH_TOKEN
source ${0:A:h}/release-targets.zsh
source ${0:A:h}/memory-guard.sh
REPO=${LIFE_RELEASE_REPO:-$HOME/Work/life}
ST=${LIFE_RELEASE_STATE:-$HOME/.local/state/life-release}; mkdir -p $ST
LOG=$ST/release.log; LABEL=com.ericedouard.life-release
say() { print -r -- "$(date '+%F %T') $*" >>$LOG }
mail() { [[ -s $ST/mail-to ]] && RESEND_API_KEY=$RESEND_PERSONAL_API_KEY resend emails send --from "Claude <alerts@send.ericedouard.com>" \
  --to "$(<$ST/mail-to)" --subject "$1" --text "$(print -r -- $2 | bun $REPO/scripts/gates/scrub-check.ts --mask)" >/dev/null 2>&1 || say "mail failed: $1" }

case ${1:-tick} in
status)
  for t in mac phone relay web; do
    print -r -- "$t: released $(cut -c1-9 $ST/$t.released 2>/dev/null)${$(cat $ST/$t.failed 2>/dev/null):+, failed at $(cut -c1-9 $ST/$t.failed)}"
  done
  [[ -f $ST/waiting ]] && print -r -- "waiting: $(<$ST/waiting)"
  print "last releases:"; grep -E "released|FAILED" $LOG 2>/dev/null | tail -5
  exit 0 ;;
install)
  [[ $2 == *@* ]] || { print "usage: release-main.sh install <mail-to>"; exit 1 }
  print -r -- $2 >$ST/mail-to
  git -C $REPO fetch -q origin
  for t in mac phone relay web; do [[ -s $ST/$t.released ]] || git -C $REPO rev-parse origin/main >$ST/$t.released; done
  P=~/Library/LaunchAgents/$LABEL.plist
  cat >$P <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/zsh</string><string>$REPO/tools/release-main.sh</string><string>tick</string></array>
  <key>StartInterval</key><integer>120</integer>
  <key>StandardOutPath</key><string>$ST/agent.log</string>
  <key>StandardErrorPath</key><string>$ST/agent.log</string>
</dict></plist>
EOF
  launchctl bootout gui/$UID/$LABEL 2>/dev/null; launchctl bootstrap gui/$UID $P && print "installed $LABEL"
  exit 0 ;;
tick) ;;
*) print "usage: release-main.sh [tick|status|install <mail-to>]"; exit 1 ;;
esac

# One release at a time: the lock holds its pid; a dead holder's lock is taken over.
mkdir $ST/lock 2>/dev/null || { kill -0 $(cat $ST/lock/pid 2>/dev/null) 2>/dev/null && exit 0; rm -rf $ST/lock; mkdir $ST/lock || exit 0 }
print $$ >$ST/lock/pid; trap 'rm -rf $ST/lock' EXIT
wait_for() { print -r -- "$(date '+%F %T') $*" >$ST/waiting; exit 0 }
cd $REPO && git fetch -q origin || wait_for "fetch failed"
HEAD=$(git rev-parse origin/main)

# The targets whose files changed since their last release (release-targets.zsh); one with nothing to do moves to HEAD
# silently.
DUE=()
for t in mac phone relay web; do
  # A target added after install (the web relay, 10 Dec 2026) starts from HEAD: its next change releases it.
  [[ -s $ST/$t.released || ! -s $ST/mac.released ]] || print $HEAD >$ST/$t.released
  from=$(cat $ST/$t.released 2>/dev/null); [[ -n $from ]] || { print "run install first" >&2; exit 1 }; [[ $from == $HEAD ]] && continue
  if git diff --name-only $from $HEAD | touches $t; then [[ $(cat $ST/$t.failed 2>/dev/null) == $HEAD ]] || DUE+=($t); else print $HEAD >$ST/$t.released; fi
done
(( ${#DUE} )) || { rm -f $ST/waiting; exit 0 }

(( $(date +%s) - $(git log -1 --format=%ct $HEAD) < 600 )) && wait_for "main moved under 10 min ago (${DUE[*]})"
batt=$(pmset -g batt); [[ $batt != *"AC Power"* ]] && (( ${${batt%%\%*}##*[^0-9]} < 20 )) && wait_for "on battery under 20 % (${DUE[*]})"
read_memory_guard
is_memory_blocked && wait_for "low memory or high swap (${DUE[*]})"
pgrep -f "tools/build-and-swap.sh|scripts/(release/)?install-phone" >/dev/null && wait_for "another release is running"
rm -f $ST/waiting
if ! git merge -q --ff-only origin/main; then
  [[ $(cat $ST/ff.failed 2>/dev/null) == $HEAD ]] || { print $HEAD >$ST/ff.failed; say "FAILED: $REPO does not fast-forward to main"
    mail "Life release stopped: the checkout does not follow main" "$REPO does not fast-forward to main (${HEAD:0:9}), so nothing is released until it does." }
  exit 1
fi

# The PRs merged since a sha: "#n title", most recent first; their bodies too with -b. A train's PR lists the PRs it
# landed. Each long step below has a time limit (`timeout` signals its whole tree); a timeout fails like any error.
prs() { git log --first-parent --format='%s' $1..$HEAD | pr_numbers |
  while read n; do gh pr view $n --json title,body,state -q "select(.state==\"MERGED\") | \"#$n \" + .title${2:+ + \" \" + .body}" 2>/dev/null; done | grep -v '^#[0-9]* Land train' }
fail() { # target, what failed, its last output lines, the sha that failed (default HEAD)
  local sha=${4:-$HEAD}; print $sha >$ST/$1.failed; say "$1 FAILED at ${sha:0:9}: $2"
  mail "Life release failed: $2" "$2, building main at ${sha:0:9}. Your Life keeps the last good version and the next merge is tried again.

PRs in this release:
$(prs $(<$ST/$1.released))

Last lines:
$3"
}

for t in $DUE; do
  from=$(<$ST/$t.released)
  case $t in
  mac)
    ID=$(grep '^LIFE_SIGN_IDENTITY=' .env | cut -d= -f2- | tr -d '"')
    [[ -n $ID ]] || { fail mac "no LIFE_SIGN_IDENTITY in .env" ""; continue }
    # Day-to-day builds never sign with the Developer ID: that one is for published releases only.
    security find-identity -v -p codesigning | grep -F $ID | grep -q "Developer ID" && { fail mac "LIFE_SIGN_IDENTITY in .env is the Developer ID" ""; continue }
    # A hung build (bun install, scripts/packaging/app.ts) would hold $ST/lock: bounded, and a timeout fails like any non-swap.
    swap_rc=0
    for i in 1 2; do
      swap_rc=0
      out=$(LIFE_SIGN_IDENTITY="$ID" /usr/bin/timeout -k 30 45m zsh tools/build-and-swap.sh 2>&1) || swap_rc=$?
      [[ $out == *BUILD_BAD* ]] || break
    done
    if (( swap_rc == 0 )) && [[ $out == *SWAP_OK* ]]; then
      git rev-parse HEAD >$ST/mac.released; say "mac released ${HEAD:0:9}: $(print -r -- $out | grep SWAP_OK)"
    else fail mac "the Mac app did not swap ($(print -r -- $out | grep -E 'BAD|FAILED|rolling back' | tail -1))" "$(print -r -- $out | tail -8)" $(git rev-parse HEAD); fi ;;
  phone)
    if [[ -f $ST/phone.at ]] && (( $(date +%s) - $(<$ST/phone.at) < 10800 )) && ! prs $from -b | grep -qi phone-urgent; then
      print -r -- "$(date '+%F %T') phone waits for 3 h since the last phone build" >$ST/waiting; continue
    fi
    titles=$(prs $from)
    news=$(cd /tmp && /usr/bin/timeout -k 30 120 claude -p --model haiku "Rewrite these merged pull request titles as a short list of what's new in an iPhone app, for someone who isn't technical: plain words, no jargon, no numbers, one line each starting with '- ', only the changes a user could notice (or '- Fixes and polish' if none). Output only the list.

$titles" </dev/null 2>/dev/null | grep '^- ')
    [[ -n $news ]] || news=$titles
    out=$(/usr/bin/timeout -k 30 2700 bun run install:phone:ota --notes "$news" 2>&1)
    link=$(print -r -- $out | sed -n 's/^Install page: //p')
    if [[ -n $link ]]; then
      git rev-parse HEAD >$ST/phone.released; date +%s >$ST/phone.at
      version=$(print -r -- $out | grep -E '^Life ' | tail -1)
      say "phone released ${HEAD:0:9}: $version $link"
      mail "New Life for your iPhone" "A new phone build is ready ($version).

What's new:
$news

Install it from your iPhone: $link"
    else fail phone "the phone build failed" "$(print -r -- $out | tail -8)"; fi ;;
  relay)
    if out=$(/usr/bin/timeout -k 30 1200 fly deploy -a life-push --remote-only --image-label $HEAD --config apps/push-relay/fly.toml . 2>&1); then
      print $HEAD >$ST/relay.released; say "relay released ${HEAD:0:9}"
    else fail relay "the push relay deploy failed (roll back: tools/relay-rollback.sh apps/push-relay)" "$(print -r -- $out | tail -8)"; fi ;;
  web)
    # fly waits for the TCP check on 443 (apps/web-relay/fly.toml) and fails the deploy when it never passes.
    if out=$(/usr/bin/timeout -k 30 1200 fly deploy -a hostedbyme --remote-only --image-label $HEAD --config apps/web-relay/fly.toml . 2>&1); then
      print $HEAD >$ST/web.released; say "web relay released ${HEAD:0:9}"
    else fail web "the web relay deploy failed (roll back: tools/relay-rollback.sh apps/web-relay)" "$(print -r -- $out | tail -8)"; fi ;;
  esac
done
