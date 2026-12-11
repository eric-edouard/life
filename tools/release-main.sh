#!/bin/zsh
# release-main.sh [tick|status|install <mail-to>]: the owner's Life follows main with no one at the keys.
# tick (its LaunchAgent, every 2 min): once origin/main has rested 10 min, release what its new commits touch, one target
# at a time: the Mac app (build-and-swap.sh, a BUILD_BAD retried once), the phone (OTA, at most one per 3 h unless a PR
# says "phone-urgent"), the push relay and the web relay (fly; the web relay since the owner's yes of 10 Dec 2026). Each target keeps the last sha it released and the last that failed: a
# failed sha is never retried and mails him once. Skipped on battery under 20 %, low memory or high swap, or beside a release.
source ~/.zshrc >/dev/null 2>&1; set -o pipefail; unset GITHUB_TOKEN GH_TOKEN
source ${0:A:h}/release-targets.zsh
source ${0:A:h}/memory-guard.sh
REPO=${LIFE_RELEASE_REPO:-$HOME/Work/life}
ST=${LIFE_RELEASE_STATE:-$HOME/.local/state/life-release}; mkdir -p $ST
LOG=$ST/release.log; LABEL=com.ericedouard.life-release
mask() { child check bun "$REPO/scripts/gates/scrub-check.ts" --mask; }
say() { print -r -- "$(date '+%F %T') $*" | mask >>$LOG; }
# Credential names are declared with the targets; unrelated shell secrets never reach a child.
child() (
  local target=$1 key; shift
  typeset +x -m '*' >/dev/null
  TMPDIR=${TMPDIR:-/tmp}; LIFE_RELEASE_REPO=$REPO
  export HOME PATH TMPDIR LIFE_RELEASE_REPO
  for key in ${(z)RELEASE_CREDENTIALS[$target]}; do
    [[ -v $key ]] && export "$key"
  done
  "$@"
)
mail() { [[ -s $ST/mail-to ]] && (
  typeset +x -m '*' >/dev/null
  export HOME PATH
  export RESEND_API_KEY=$RESEND_PERSONAL_API_KEY
  resend emails send --from "Claude <alerts@send.ericedouard.com>" \
  --to "$(<$ST/mail-to)" --subject "$(print -r -- "$1" | mask)" --text "$(print -r -- $2 | bun $REPO/scripts/gates/scrub-check.ts --mask)" >/dev/null 2>&1 ) || say "mail failed: $1" }

exec > >(mask) 2>&1

case ${1:-tick} in
status)
  for t in $RELEASE_TARGETS; do
    print -r -- "$t: released $(cut -c1-9 $ST/$t.released 2>/dev/null)${$(cat $ST/$t.failed 2>/dev/null):+, failed at $(cut -c1-9 $ST/$t.failed)}"
  done
  [[ -f $ST/waiting ]] && print -r -- "waiting: $(<$ST/waiting)"
  print "last releases:"; grep -E "released|FAILED" $LOG 2>/dev/null | tail -5
  exit 0 ;;
install)
  [[ $2 == *@* ]] || { print "usage: release-main.sh install <mail-to>"; exit 1 }
  print -r -- $2 >$ST/mail-to
  git -C $REPO fetch -q origin
  for t in $RELEASE_TARGETS; do [[ -s $ST/$t.released ]] || git -C $REPO rev-parse origin/main >$ST/$t.released; done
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
for t in $RELEASE_TARGETS; do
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
pgrep -f "tools/build-and-swap.sh|scripts/(voice|release)/install-phone" >/dev/null && wait_for "another release is running"
rm -f $ST/waiting
if ! git merge -q --ff-only origin/main; then
  [[ $(cat $ST/ff.failed 2>/dev/null) == $HEAD ]] || { print $HEAD >$ST/ff.failed; say "FAILED: $REPO does not fast-forward to main"
    mail "Life release stopped: the checkout does not follow main" "$REPO does not fast-forward to main (${HEAD:0:9}), so nothing is released until it does." }
  exit 1
fi

[[ -z $(git status --porcelain --untracked-files=normal) ]] || wait_for "checkout has uncommitted changes"
if ! child check bun scripts/e2e/nightly-qa.ts release-check "$HEAD" "$REPO" 2>&1 | mask; then
  wait_for "release checks failed (${HEAD:0:9})"
fi

# The PRs merged since a sha: "#n title", most recent first; their bodies too with -b. A train's PR lists the PRs it
# landed. Each long step below has a time limit (`timeout` signals its whole tree); a timeout fails like any error.
prs() { git log --first-parent --format='%s' $1..$HEAD | pr_numbers |
  while read n; do gh pr view $n --json title,body,state -q "select(.state==\"MERGED\") | \"#$n \" + .title${2:+ + \" \" + .body}" 2>/dev/null; done | grep -v '^#[0-9]* Land train' }
target_name() { case $1 in mac) print "Mac app" ;; phone) print "iPhone download" ;; relay) print "push relay" ;; web) print "web relay" ;; esac; }
fail() { # target, reason, details; optional outcome (restored/recovery/stopped) and previous label
  local name=$(target_name "$1") reason=$2 details=$3 outcome=${4:-failed} previous=${5:-last released version}
  print $HEAD >$ST/$1.failed; say "$1 FAILED at ${HEAD:0:9}: $reason; $details"
  local subject="Life release failed: $name" recovery="The update was not marked as released."
  case $outcome in
    restored)
      recovery="The previous version, $previous, has been restored and verified."
      [[ $1 == phone ]] && recovery="The previous download, $previous, is available again and its files have been verified. This does not change the app already installed on your iPhone."
      local count=$(( $(cat "$ST/$1.rollbacks" 2>/dev/null || print 0) + 1 ))
      print $count >"$ST/$1.rollbacks"
      if (( count >= 2 )) && [[ ! -f $ST/$1.rollback-alert ]]; then
        print $HEAD >"$ST/$1.rollback-alert"
        [[ $1 == phone ]] || recovery="The previous version, $previous, is restored and verified."
        mail "Life updates rolled back twice: $name" "Two consecutive updates to $name failed verification and were rolled back. The latest attempt was ${HEAD:0:9}.

$recovery

An agent needs to check why these updates failed. No action is needed from you."
        return
      fi ;;
    recovery) subject="Life recovery failed: $name"
      recovery="Restoring the previous version, $previous, also failed verification. Life has not marked the update as released.

An agent needs to check the recovery. You do not need to run a command. This failed update will not be tried again." ;;
    stopped)
      mail "Life release stopped: $name" "Life could not verify a previous version to restore for $name, so it did not start the update at ${HEAD:0:9}.

An agent needs to restore the recovery copy before this target can update. You do not need to run a command."
      return ;;
  esac
  local next="No action is needed. Life will try the next eligible update."
  [[ $outcome == recovery ]] && next=""
  mail "$subject" "The $name update at ${HEAD:0:9} failed: $reason.

$recovery${next:+

$next}"
}

release_mac() {
    LIFE_SIGN_IDENTITY=$(grep '^LIFE_SIGN_IDENTITY=' .env | cut -d= -f2- | tr -d '"')
    [[ -n $LIFE_SIGN_IDENTITY ]] || { fail mac "build failed" "no LIFE_SIGN_IDENTITY in .env"; return }
    # Day-to-day builds never sign with the Developer ID: that one is for published releases only.
    security find-identity -v -p codesigning | grep -F $LIFE_SIGN_IDENTITY | grep -q "Developer ID" && { fail mac "build failed" "LIFE_SIGN_IDENTITY in .env is the Developer ID"; return }
    # A hung build (bun install, scripts/packaging/app.ts) would hold $ST/lock: bounded, and a timeout fails like any non-swap.
    swap_rc=0
    for i in 1 2; do
      swap_rc=0
      out=$(child "$t" timeout -k 30 45m zsh tools/build-and-swap.sh "$HEAD" 2>&1 | mask) || swap_rc=$?
      [[ $out == *BUILD_BAD* ]] || break
    done
    if (( swap_rc == 0 )) && [[ $out == *SWAP_OK* ]]; then
      print $HEAD >$ST/mac.released; rm -f $ST/mac.rollbacks $ST/mac.rollback-alert; say "mac released ${HEAD:0:9}: $(print -r -- $out | grep SWAP_OK)"
    else
      local outcome=failed reason="build failed"
      [[ $out == *SWAP_* || $out == *"rolling back"* ]] && reason="health check failed"
      [[ $out == *SWAP_ROLLBACK_OK* ]] && outcome=restored
      [[ $out == *SWAP_RECOVERY_FAILED* ]] && outcome=recovery
      [[ $out == *SWAP_STOPPED* ]] && outcome=stopped
      fail mac "$reason" "$(print -r -- $out | tail -8)" "$outcome" "$(print -r -- $out | sed -n 's/^SWAP_ROLLBACK_OK previous //p')"
    fi
}
release_phone() {
    if [[ -f $ST/phone.at ]] && (( $(date +%s) - $(<$ST/phone.at) < 10800 )) && ! prs $from -b | grep -qi phone-urgent; then
      print -r -- "$(date '+%F %T') phone waits for 3 h since the last phone build" >$ST/waiting; return
    fi
    titles=$(prs $from)
    news=$(
      typeset +x -m '*' >/dev/null; export HOME PATH
      cd /tmp && timeout -k 30 120 claude -p --model haiku "Rewrite these merged pull request titles as a short list of what's new in an iPhone app, for someone who isn't technical: plain words, no jargon, no numbers, one line each starting with '- ', only the changes a user could notice (or '- Fixes and polish' if none). Output only the list.

$titles" </dev/null 2>/dev/null | grep '^- ')
    [[ -n $news ]] || news=$titles
    out=$(child "$t" timeout -k 30 2700 bun run install:phone --delivery ota --notes "$news" 2>&1 | mask)
    phone_rc=$?
    link=$(print -r -- $out | sed -n 's/^Install page: //p')
    if (( phone_rc == 0 )) && [[ -n $link ]]; then
      print $HEAD >$ST/phone.released; rm -f $ST/phone.rollbacks $ST/phone.rollback-alert; date +%s >$ST/phone.at
      version=$(print -r -- $out | grep -E '^Life ' | tail -1)
      say "phone released ${HEAD:0:9}: $version $link"
      mail "New Life for your iPhone" "A new phone build is ready ($version).

What's new:
$news

Install it from your iPhone: $link"
    else
      local outcome=failed reason="build failed"
      [[ $out == *OTA_* ]] && reason="download verification failed"
      [[ $out == *OTA_ROLLBACK_OK* ]] && outcome=restored
      [[ $out == *OTA_RECOVERY_FAILED* ]] && outcome=recovery
      fail phone "$reason" "$(print -r -- $out | tail -8)" "$outcome" "$(print -r -- $out | sed -n 's/^OTA_PREVIOUS_BUILD //p')"
    fi
}
relay_healthy() {
  if [[ $t == relay ]]; then
    child "$t" curl --fail --silent --max-time 10 https://life-push.fly.dev/health >/dev/null
  else
    child "$t" fly checks list -a "$app" --json | jq -e '[.[][] | .status] | length > 0 and all(. == "passing")' >/dev/null
  fi
}
release_relay() {
  local app=life-push folder=apps/push-relay previous
  [[ $t == web ]] && { app=hostedbyme; folder=apps/web-relay; }
  previous=$(child "$t" sh tools/relay-rollback.sh "$folder" --snapshot) || { fail $t "no verified recovery image" "Nothing deployed." stopped; return; }
  local deploy_rc=0
  out=$(child "$t" timeout -k 30 1200 fly deploy "$folder" -a "$app" --remote-only --image-label "$HEAD" 2>&1 | mask) || deploy_rc=$?
  if (( deploy_rc == 0 )) && relay_healthy; then
    print $HEAD >"$ST/$t.released"
    rm -f "$ST/$t.rollbacks" "$ST/$t.rollback-alert"
    say "$t released ${HEAD:0:9}"
  else
    local reason="deployment failed"
    (( deploy_rc == 0 )) && reason="health check failed"
    if child "$t" timeout -k 30 1200 sh tools/relay-rollback.sh "$folder" "$previous" 2>&1 | mask && relay_healthy; then
      fail $t "$reason" "$(print -r -- $out | tail -8)
The previous version, $previous, has been restored and verified." restored "$previous"
    else
      fail $t "$reason" "recovery failed: restoring $previous also failed verification. This failed update will not be tried again." recovery "$previous"
    fi
  fi
}
release_web() { release_relay; }

for t in $DUE; do
  from=$(<$ST/$t.released)
  "release_$t"
done
