#!/bin/zsh
# release-main.sh [tick|status|hold <reason>|resume|install <mail-to>]: the owner's own Mac, iPhone and relays follow main, with no one at
# the keys. Its checkout ($REPO) stays on the main branch. Production (tools/promote.sh) is only for public releases.
# tick (its LaunchAgent, every 2 min): the phone at once, at most every 15 min; the others once origin/main has rested
# 10 min, or work has waited 15 min under a steady stream of landings. It releases what main's new commits touch, one target
# at a time: the Mac app (build-and-swap.sh, a BUILD_BAD retried once), the phone (OTA), the push
# relay and the web relay (fly; the web relay since the owner's yes of 10 Dec 2026). Each target keeps the last sha it released and the last that failed: a
# failed sha is never retried and mails him once. Skipped on battery under 20 %, low memory or high swap, or beside a release.
# hold is the kill switch: nothing releases until resume; the job holds itself when even a rollback failed. A failure
# starts one repair builder per target per 6 h (repair, below). Each tick also runs the iPhone crash watch (crash_watch).
source ~/.zshrc >/dev/null 2>&1; set -o pipefail; unset GITHUB_TOKEN GH_TOKEN
source ${0:A:h}/release-targets.zsh
source ${0:A:h}/memory-guard.sh
REPO=${LIFE_RELEASE_REPO:-$HOME/Work/life}
ST=${LIFE_RELEASE_STATE:-$HOME/.local/state/life-release}; mkdir -p $ST
LOG=$ST/release.log; LABEL=com.ericedouard.life-release
# The repair builder's launcher is the promoter's private one (tools/promote.sh): $1 title, $2 role, the brief on stdin;
# it prints the started thread. Without an executable launcher there, a failure only mails.
: ${LIFE_RELEASE_AGENT:=$HOME/.local/state/life-local/promotion-agent.sh}
[[ -x ${LIFE_RELEASE_AGENT%% *} ]] || LIFE_RELEASE_AGENT=
mask() { child check bun "$REPO/scripts/gates/scrub-check.ts" --mask; }
say() { print -r -- "$(date '+%F %T') $*" | mask >>$LOG; }
# A failed command's output for the log and the repair brief (already masked): its first error lines, where a compile or
# keychain error sits under a long tail, then its last 30 lines.
excerpt() {
  local errors=$(print -r -- $1 | grep -E '[Ee]rror:|[Ff]atal|FAILED' | head -5)
  [[ -n $errors ]] && print -r -- "first errors:
$errors
last lines:"
  print -r -- $1 | tail -30
}
# Credential names are declared with the targets; unrelated shell secrets never reach a child.
child() (
  local target=$1 key; shift
  typeset +x -m '*' >/dev/null
  TMPDIR=${TMPDIR:-/tmp}; LIFE_RELEASE_REPO=$REPO
  # XcodeGen and Xcode need the user's name ("Couldn't find current username" without it).
  export HOME PATH TMPDIR LIFE_RELEASE_REPO USER LOGNAME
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
  [[ -s $ST/hold ]] && print -r -- "HELD: $(<$ST/hold) (tools/release-main.sh resume)"
  [[ -f $ST/waiting ]] && print -r -- "waiting: $(<$ST/waiting)"
  print -r -- "mac swapped: $(cat $ST/mac.swapped 2>/dev/null || print unknown)"
  (cd $REPO && LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state" timeout 30 bun scripts/release/devices-now.ts)
  print "last releases:"; grep -E "released|FAILED|waits" $LOG 2>/dev/null | tail -5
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
hold)
  print -r -- "${2:-held by hand}, since $(date '+%F %T')" >$ST/hold; say "held: ${2:-held by hand}"; exit 0 ;;
resume)
  rm -f $ST/hold; say "resumed"; exit 0 ;;
tick) ;;
*) print "usage: release-main.sh [tick|status|hold <reason>|resume|install <mail-to>]"; exit 1 ;;
esac

# The crash watch (the owner, 19 Dec 2026: "there should never be a crash"), every 5 min, held or busy: each new or
# spiking crash or hang on the iPhone build main delivers (scripts/release/crash-watch.ts) starts a repair builder and
# mails him, at most once per signature per 6 h. Only signatures, counts, ids and builds go out.
crash_watch() {
  local voice="$HOME/Library/Application Support/Life/voice" line lines key mark sig build reason count ids kind what started agent
  [[ -f $voice/archive.sqlite ]] && (( $(date +%s) - $(cat $ST/crash-watch.at 2>/dev/null || print 0) >= 300 )) || return 0
  date +%s >$ST/crash-watch.at
  lines=(${(f)"$(child check timeout -k 10 120 bun $REPO/scripts/release/crash-watch.ts 2>>$ST/agent.log)"})
  for line in $lines; do
    key=$(jq -r .key <<<$line) sig=$(jq -r .signature <<<$line) build=$(jq -r .build <<<$line)
    reason=$(jq -r .reason <<<$line) count=$(jq -r .count <<<$line) ids=$(jq -r '.ids | join(" ")' <<<$line) kind=${sig%% *}
    what="$kind spike"; [[ $reason == new ]] && what="new $kind"
    mark=$ST/crash-$(print -rn -- $key | shasum | cut -c1-12).at
    (( $(date +%s) - $(cat $mark 2>/dev/null || print 0) >= 21600 )) || continue
    date +%s >$mark
    started=
    [[ -n $LIFE_RELEASE_AGENT ]] && started=$(print -r -- "The owner's iPhone app, build $build (the one main delivers), has a $what: $count in the last hour.
Signature: $sig
Diagnostic ids, newest first: $ids

Symbolicate one from the live checkout (the device token is its .env.device-token; dSYMs are in $voice/dsyms):
  cd $REPO && VOICE_SERVER_URL=http://127.0.0.1:47613 bun run symbolicate <id>
Every signature, its builds and first and last seen (read-only on the archive):
  cd $REPO/apps/voice-server && DATABASE_PATH=\"$voice/archive.sqlite\" bun run diagnostics:recent 3

Find the cause and fix it on main through a normal reviewed PR with its regression case (CONTRIBUTING.md); the release
job delivers the next phone build by itself. If a thread or PR already fixes this crash, reuse it. Ask the owner only
for a decision that is his, by mail, with the options; otherwise finish it yourself." |
      child repair timeout -k 10 120 ${=LIFE_RELEASE_AGENT} "Fix the iPhone $kind on build $build" coordinate)
    if [[ -n $started ]]; then agent="A repair agent is on it: $started."; say "crash watch: $what on $build, repair builder started: $started"
    else agent="No repair agent could start; it is logged."; say "crash watch: $what on $build ($sig), no repair builder started"; fi
    mail "Life iPhone app: $what on build $build" "A $what hit the iPhone build $build ($count in the last hour): $sig
$agent
No action is needed from you."
  done
}
crash_watch

# One release at a time: the lock holds its pid; a dead holder's lock is taken over.
mkdir $ST/lock 2>/dev/null || { kill -0 $(cat $ST/lock/pid 2>/dev/null) 2>/dev/null && exit 0; rm -rf $ST/lock; mkdir $ST/lock || exit 0 }
print $$ >$ST/lock/pid; trap 'rm -rf $ST/lock' EXIT
target_name() { case $1 in check) print "release checks" ;; ff) print "release checkout" ;; mac) print "Mac app" ;; phone) print "iPhone download" ;; relay) print "push relay" ;; web) print "web relay" ;; esac; }
# One repair builder per target per 6 h: it finds why the release failed and fixes main through a reviewed PR, so the
# next head releases by itself; a decision that is the owner's goes to him instead.
repair() { # target, reason, details, outcome
  local t=$1 last=$(cat $ST/$1.repair-at 2>/dev/null || print 0) started
  [[ -n $LIFE_RELEASE_AGENT ]] && (( $(date +%s) - last >= 21600 )) || return 0
  started=$(print -r -- "The owner's $(target_name $t) stopped following main: tools/release-main.sh failed to release $HEAD ($t, $4): $2.
Output excerpt:
$3

Find the cause (tools/release-main.sh status; $LOG; $ST/agent.log; docs/releasing.md). Fix it on main through a
normal reviewed PR (CONTRIBUTING.md): the job releases the next head by itself. Mark nothing released by hand unless
you verified that version runs. If releases are held (tools/release-main.sh status says HELD), first put a working
build back, then run tools/release-main.sh resume. Ask the owner only for a decision that is his (his data, money,
what the product does), by mail, with the options; otherwise finish it yourself." |
    child repair timeout -k 10 120 ${=LIFE_RELEASE_AGENT} "Unblock the $(target_name $t) release at ${HEAD:0:9}" coordinate) &&
    { date +%s >$ST/$t.repair-at; say "$t repair builder started: $started"; } || say "$t repair builder could not start"
}
wait_for() { print -r -- "$(date '+%F %T') $*${HELD:+; ${(j:; :)HELD}}" >$ST/waiting; exit 0 }
[[ -s $ST/hold ]] && wait_for "held: $(<$ST/hold)"
cd $REPO && git fetch -q origin || wait_for "fetch failed"
HEAD=$(git rev-parse origin/main)
# The quiet period counts from when main was seen to move: a landing can carry commits made long before.
[[ $(cut -d' ' -f1 $ST/main.seen 2>/dev/null) == $HEAD ]] || print "$HEAD $(date +%s)" >$ST/main.seen
SEEN=$(cut -d' ' -f2 $ST/main.seen)

# The PRs merged since a sha: "#n title", most recent first. A train's PR lists the PRs it
# landed. Each long step below has a time limit (`timeout` signals its whole tree); a timeout fails like any error.
prs() { git log --first-parent --format='%s' $1..$HEAD | pr_numbers |
  while read n; do gh pr view $n --json title,state -q "select(.state==\"MERGED\") | \"#$n \" + .title" 2>/dev/null; done | grep -v '^#[0-9]* Land train' }
# The install page is served over Tailscale alone. Offline there (a VPN cuts it), a good build fails its check, then so does
# the restored one, which would hold every target (22 Dec 2026). Only a clear "offline" counts.
phone_offline() { [[ $(timeout 10 tailscale status --json 2>/dev/null | jq -r .Self.Online 2>/dev/null) == false ]] }
# The targets whose files changed since their last release (release-targets.zsh); one with nothing to do moves to HEAD
# silently. Held before any check or build: the Mac for 15 min after open agent turns held its swap, the phone for 15 min
# after its last build began, even a failed one.
DUE=(); HELD=(); NOW=$(date +%s)
for t in $RELEASE_TARGETS; do
  # A target added after install (the web relay, 10 Dec 2026) starts from HEAD: its next change releases it.
  [[ -s $ST/$t.released || ! -s $ST/mac.released ]] || print $HEAD >$ST/$t.released
  from=$(cat $ST/$t.released 2>/dev/null); [[ -n $from ]] || { print "run install first" >&2; exit 1 }; [[ $from == $HEAD ]] && continue
  # Read whole before testing: `touches` stops at its first match, and git's SIGPIPE under pipefail would read as
  # "nothing to release". An unreadable diff releases nothing and marks nothing.
  files=$(git diff --no-renames --name-only $from $HEAD) || wait_for "could not compare ${from:0:9} with ${HEAD:0:9} ($t)"
  [[ -n $files ]] && touches $t <<<"$files" || { print $HEAD >$ST/$t.released; continue }
  [[ $(cat $ST/$t.failed 2>/dev/null) == $HEAD ]] && continue
  if [[ $t == mac && -s $ST/mac.busy-at ]] && (( NOW - $(<$ST/mac.busy-at) < 900 )); then
    HELD+=("mac waits for open agent turns"); continue
  fi
  if [[ $t == phone && -s $ST/phone.at ]] && (( NOW - $(<$ST/phone.at) < 900 )); then
    HELD+=("phone waits 15 min since the last phone build"); continue
  fi
  if [[ $t == phone ]] && phone_offline; then
    HELD+=("phone waits: this Mac is offline in Tailscale (is a VPN on?)"); continue
  fi
  DUE+=($t)
done
(( ${#DUE} )) || { if (( ${#HELD} )); then print -r -- "$(date '+%F %T') ${(j:; :)HELD}" >$ST/waiting; else rm -f $ST/waiting; fi; rm -f $ST/due.since; exit 0 }
# Batching never starves: work that has waited 15 min is released even while main keeps moving.
[[ -s $ST/due.since ]] || date +%s >$ST/due.since

moved=$(git log -1 --format=%ct $HEAD); (( SEEN > moved )) && moved=$SEEN
# The phone's spacing is its batching: it goes at once, alone, while the others wait for main to rest.
REST=()
if (( $(date +%s) - moved < 600 && $(date +%s) - $(<$ST/due.since) < 900 )); then
  REST=(${DUE:#phone})
  (( ${DUE[(Ie)phone]} )) || wait_for "main moved under 10 min ago (${REST[*]})"
  (( ${#REST} )) && HELD+=("main moved under 10 min ago (${REST[*]})")
  DUE=(phone)
fi
batt=$(pmset -g batt); [[ $batt != *"AC Power"* ]] && (( ${${batt%%\%*}##*[^0-9]} < 20 )) && wait_for "on battery under 20 % (${DUE[*]})"
read_memory_guard
is_memory_blocked && wait_for "low memory or high swap (${DUE[*]})"
pgrep -f "tools/build-and-swap.sh|scripts/(voice|release)/install-phone" >/dev/null && wait_for "another release is running"
if (( ${#HELD} )); then print -r -- "$(date '+%F %T') ${(j:; :)HELD}" >$ST/waiting; else rm -f $ST/waiting; fi
if [[ $(git branch --show-current) != main ]] || ! git merge -q --ff-only origin/main; then
  [[ $(cat $ST/ff.failed 2>/dev/null) == $HEAD ]] || { print $HEAD >$ST/ff.failed; say "FAILED: $REPO is not on main or does not fast-forward to it"
    repair ff "the checkout does not follow main" "$(git status -sb 2>&1 | head -5)" stopped
    mail "Life release stopped: the checkout does not follow main" "$REPO is not on the main branch or does not fast-forward to it (${HEAD:0:9}), so nothing is released until it does." }
  exit 1
fi

[[ -z $(git status --porcelain --untracked-files=normal) ]] || wait_for "checkout has uncommitted changes"
if ! checked=$(child check bun scripts/e2e/nightly-qa.ts release-check "$HEAD" "$REPO" 2>&1 | mask); then
  print -r -- $checked
  repair check "release checks failed" "$(excerpt $checked)" failed
  wait_for "release checks failed (${HEAD:0:9})"
fi

fail() { # target, reason, details; optional outcome (restored/recovery/stopped) and previous label
  local name=$(target_name "$1") reason=$2 details=$3 outcome=${4:-failed} previous=${5:-last released version}
  print $HEAD >$ST/$1.failed; say "$1 FAILED at ${HEAD:0:9}: $reason; $details"
  [[ $outcome == recovery ]] && print -r -- "$name: restoring $previous failed at ${HEAD:0:9}, since $(date '+%F %T')" >$ST/hold
  repair "$1" "$reason" "$details" "$outcome"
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

Releases are held until it is fixed, and an agent is on it. You do not need to run a command." ;;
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
    [[ ${(M)${(f)"$(security find-identity -v -p codesigning)"}:#*$LIFE_SIGN_IDENTITY*} == *"Developer ID"* ]] && { fail mac "build failed" "LIFE_SIGN_IDENTITY in .env is the Developer ID"; return }
    # A hung build (bun install, scripts/packaging/app.ts) would hold $ST/lock: bounded, and a timeout fails like any non-swap.
    swap_rc=0
    for i in 1 2; do
      swap_rc=0
      out=$(child "$t" timeout -k 30 45m zsh tools/build-and-swap.sh "$HEAD" 2>&1 | mask) || swap_rc=$?
      [[ $out == *BUILD_BAD* ]] || break
    done
    # An open agent turn holds the swap: nothing changed, so it is tried again after 15 min, never marked failed.
    [[ $out == *DRAIN_BUSY* ]] && { date +%s >$ST/mac.busy-at; say "mac waits for open agent turns (${HEAD:0:9})"; return }
    # Another agent's pull moved the checkout during this pass, so nothing was built: the next tick takes the new head.
    [[ $out == HEAD_CHANGED ]] && { MOVED=1; say "mac waits for the next tick: the checkout moved past ${HEAD:0:9}"; return }
    if (( swap_rc == 0 )) && [[ $out == *SWAP_OK* ]]; then
      print $HEAD >$ST/mac.released; rm -f $ST/mac.busy-at; print -r -- "${HEAD:0:9} at $(date '+%F %T')" >$ST/mac.swapped; rm -f $ST/mac.rollbacks $ST/mac.rollback-alert; say "mac released ${HEAD:0:9}: $(print -r -- $out | grep SWAP_OK)"
    else
      local outcome=failed reason="build failed"
      [[ $out == *SWAP_* || $out == *"rolling back"* ]] && reason="health check failed"
      [[ $out == *SWAP_ROLLBACK_OK* ]] && outcome=restored
      [[ $out == *SWAP_RECOVERY_FAILED* ]] && outcome=recovery
      [[ $out == *SWAP_STOPPED* ]] && outcome=stopped
      [[ $out == *BUILD_BAD* ]] && out+=$'\n'"$(tail -200 "${LIFE_TOOLS_STATE:-/private/tmp/life-tools}/build.log" 2>/dev/null | mask)"
      fail mac "$reason" "$(excerpt $out)" "$outcome" "$(print -r -- $out | sed -n 's/^SWAP_ROLLBACK_OK previous //p')"
    fi
}
release_phone() {
    # The 15 minutes count from a build's start, whether it succeeds: a broken main never rebuilds at each landing.
    date +%s >$ST/phone.at
    titles=$(prs $from)
    news=$(print -r -- $titles | plain_notes $ST/phone.notes-error) ||
      say "phone notes: the plain words failed, the titles stand in: $(tail -1 $ST/phone.notes-error)"
    [[ -n $news ]] || news=$(print -r -- $titles | sed -E 's/^#[0-9]+ /- /')
    # Two hours hold every wait inside (phone-ci-archive.ts, heavy.sh): GitHub's queue 15 min and compile 30, then the
    # handoff 15, memory 15, this Mac's own compile 30, and signing. A shorter bound kills a fallback that would deliver.
    out=$(child "$t" timeout -k 30 7200 bun run install:phone --delivery ota --compile-on github --notes="$news" 2>&1 | mask)
    phone_rc=$?
    link=$(print -r -- $out | sed -n 's/^Install page: //p')
    if (( phone_rc == 0 )) && [[ -n $link ]]; then
      print $HEAD >$ST/phone.released; rm -f $ST/phone.rollbacks $ST/phone.rollback-alert
      version=$(print -r -- $out | grep -E '^Life ' | tail -1)
      say "phone released ${HEAD:0:9}: $version $link"
    # curl's own error means the previous download is back in place and only the check could not reach it.
    elif [[ $out == *OTA_RECOVERY_FAILED* && $out == *"curl: ("* ]] && phone_offline; then
      say "phone waits: this Mac went offline in Tailscale during the build of ${HEAD:0:9}; the previous download is back"
    else
      local outcome=failed reason="build failed"
      [[ $out == *OTA_* ]] && reason="download verification failed"
      [[ $out == *OTA_ROLLBACK_OK* ]] && outcome=restored
      [[ $out == *OTA_RECOVERY_FAILED* ]] && outcome=recovery
      fail phone "$reason" "$(excerpt $out)" "$outcome" "$(print -r -- $out | sed -n 's/^OTA_PREVIOUS_BUILD //p')"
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
      fail $t "$reason" "$(excerpt $out)
The previous version, $previous, has been restored and verified." restored "$previous"
    else
      fail $t "$reason" "recovery failed: restoring $previous also failed verification. This failed update will not be tried again." recovery "$previous"
    fi
  fi
}
release_web() { release_relay; }

MOVED=0
for t in $DUE; do
  [[ -s $ST/hold ]] && { say "held: $(<$ST/hold); ${t} and after wait"; break }
  from=$(<$ST/$t.released)
  "release_$t"
done
# A finished pass restarts the 15-minute clock for whatever is still due (the phone's 15-minute spacing), but a build of
# the phone alone never restarts it for the targets it left waiting, nor does a Mac the moving checkout skipped.
(( ${#REST} || MOVED )) || rm -f $ST/due.since
