#!/bin/zsh
# release-main.sh [tick [phone|tests]|status|now mac/phone|hold [target] <reason>|resume [target [recovery]]|install <mail-to>]:
# the owner's own Mac, iPhone and relays follow main, with no one at the keys. Its checkout ($REPO) stays on the main
# branch. Production (tools/promote.sh) is only for public releases.
# Two lanes, each its own LaunchAgent (every 2 min) and lock, so an iPhone build never holds the Mac: `tick` is the
# computer lane (Mac app, push relay, web relay), `tick phone` the phone's. The phone goes at once, at most every
# 60 min after a delivered build (the owner, 29 Dec 2026: each one takes a Mac from other work) and 15 after a try that
# delivered none; the computer lane once origin/main has rested 10 min, or work has waited 15 min under a steady stream of
# landings. It releases what main's new commits touch, one target at a time: the Mac app (build-and-swap.sh, a BUILD_BAD
# retried once), the phone (OTA), the relays (fly; the web relay since the owner's yes of 10 Dec 2026). Each target keeps
# the last sha it released and the last that failed: a failed sha is never retried; routine failures launch a repair
# builder quietly and only recovery/stopped/repeated-rollback failures mail him (the owner, 25 Dec 2026). Skipped on battery
# under 20 %, low memory or high swap, or beside another build of the lane.
# now mac: asks the computer lane for the Mac's update now. It skips the 10 min rest alone, at most every 15 min.
# now phone: asks the phone lane for one build at once, whatever the last one's age. For the owner's own ask alone.
# hold is the kill switch: nothing releases until resume; with a target, that one alone. A failed rollback stops its own
# lane until `resume <target> recovery`. A failure starts one repair builder per target per 6 h (repair, below). Each
# computer tick also runs the iPhone crash watch (crash_watch).
# Each computer tick first offers the Mac production's newest promoted version through Life's own updater (mac_feed).
# A third lane, `tick tests`, releases nothing: it keeps main's Linux tests running and repaired (watch_tests).
# Loading the shell keys spends 1Password requests, and the account has 1,000 a day for everything. A tick starts without
# them: load_keys brings them in for the steps that need one, a mail or a relay deploy.
KEYS_WERE_LOADED=$AGENT_KEYS_LOADED; AGENT_KEYS_LOADED=1
source ~/.zshrc >/dev/null 2>&1; set -o pipefail; unset GITHUB_TOKEN GH_TOKEN
[[ -n $KEYS_WERE_LOADED ]] || unset AGENT_KEYS_LOADED
load_keys() { [[ -n $AGENT_KEYS_LOADED ]] || source ~/.zshrc >/dev/null 2>&1; unset GITHUB_TOKEN GH_TOKEN }
source ${0:A:h}/release-targets.zsh
source ${0:A:h}/memory-guard.sh
REPO=${LIFE_RELEASE_REPO:-$HOME/Work/life}
ST=${LIFE_RELEASE_STATE:-$HOME/.local/state/life-release}; mkdir -p $ST
PARKED="$HOME/Library/Application Support/Life/move-parked.json"
LOG=$ST/release.log; LABEL=${LIFE_RELEASE_LABEL:-com.ericedouard.life-release}
LANE=computer; [[ ${1:-tick} == tick && $2 == (phone|tests) ]] && LANE=$2
is_target() { (( ${RELEASE_TARGETS[(Ie)$1]} )) }
is_live() { [[ -s $1 ]] && kill -0 $(<$1) 2>/dev/null }
# Why a lane is stopped: the kill switch, or one of its targets left with no working version.
lane_stop() {
  local t
  [[ -s $ST/hold ]] && { print -r -- "held: $(<$ST/hold)"; return }
  for t in ${=LANE_TARGETS[$1]}; do [[ -s $ST/$t.recovery ]] && { print -r -- "held: $(<$ST/$t.recovery)"; return }; done
  return 1
}
start_lane() { launchctl kickstart gui/$UID/$LABEL$1 >/dev/null 2>&1 || print "The update job on this Mac did not start: run tools/release-main.sh install." }
# The repair builder's launcher is the promoter's private one (tools/promote.sh): $1 title, $2 role, the brief on stdin;
# it prints the started thread. Without an executable launcher there, a failure only mails.
: ${LIFE_RELEASE_AGENT:=$HOME/.local/state/life-local/promotion-agent.sh}
[[ -x ${LIFE_RELEASE_AGENT%% *} ]] || LIFE_RELEASE_AGENT=
mask() { child check bun "$REPO/scripts/gates/mask-credentials.ts" --mask; }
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
  TMPDIR=${TMPDIR:-/tmp}; LIFE_RELEASE_REPO=$REPO; LIFE_RELEASE_STATE=$ST
  # XcodeGen and Xcode need the user's name ("Couldn't find current username" without it).
  export HOME PATH TMPDIR LIFE_RELEASE_REPO LIFE_RELEASE_STATE USER LOGNAME
  for key in ${(z)RELEASE_CREDENTIALS[$target]}; do
    [[ -v $key ]] && export "$key"
  done
  "$@"
)
mail() { [[ -s $ST/mail-to ]] && (
  load_keys
  typeset +x -m '*' >/dev/null
  export HOME PATH
  export RESEND_API_KEY=$RESEND_PERSONAL_API_KEY
  resend emails send --from "Claude <alerts@send.ericedouard.com>" \
  --to "$(<$ST/mail-to)" --subject "$(print -r -- "$1" | mask)" --text "$(print -r -- $2 | bun $REPO/scripts/gates/mask-credentials.ts --mask)" >/dev/null 2>&1 ) || say "mail failed: $1" }

# A lane's LaunchAgent. One already loaded as written is left alone, and a running lane is never stopped: that could kill
# a swap while no Life.app is in place.
install_lane() { # label, its lock, tick's argument
  local plist=~/Library/LaunchAgents/$1.plist text
  text='<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>'$1'</string>
  <key>ProgramArguments</key><array><string>/bin/zsh</string><string>'$REPO'/tools/release-main.sh</string><string>tick</string>'${3:+"<string>$3</string>"}'</array>
  <key>StartInterval</key><integer>120</integer>
  <key>StandardOutPath</key><string>'$ST'/agent.log</string>
  <key>StandardErrorPath</key><string>'$ST'/agent.log</string>
</dict></plist>'
  if launchctl print gui/$UID/$1 >/dev/null 2>&1; then
    [[ $(cat $plist 2>/dev/null) == $text ]] && { print "$1 is already installed"; return 0 }
    is_live $2/pid && { print "$1 is releasing now: run install again when it is done"; return 1 }
    launchctl bootout gui/$UID/$1
  fi
  mkdir -p ${plist:h} && print -r -- $text >$plist && launchctl bootstrap gui/$UID $plist && print "installed $1"
}

exec > >(mask) 2>&1

case ${1:-tick} in
status)
  for t in $RELEASE_TARGETS; do
    print -r -- "$t: released $(cut -c1-9 $ST/$t.released 2>/dev/null)${$(cat $ST/$t.failed 2>/dev/null):+, failed at $(cut -c1-9 $ST/$t.failed)}"
  done
  [[ -s $ST/hold ]] && print -r -- "HELD: $(<$ST/hold) (tools/release-main.sh resume)"
  for t in $RELEASE_TARGETS; do
    [[ -s $ST/$t.hold ]] && print -r -- "$t HELD: $(<$ST/$t.hold) (tools/release-main.sh resume $t)"
    [[ -s $ST/$t.recovery ]] && print -r -- "RECOVERY FAILED, its lane is held: $(<$ST/$t.recovery) (tools/release-main.sh resume $t recovery)"
  done
  [[ -f $ST/waiting ]] && print -r -- "waiting: $(<$ST/waiting)"
  [[ -f $ST/phone.waiting ]] && print -r -- "phone waiting: $(<$ST/phone.waiting)"
  for t in mac phone; do [[ -s $ST/$t.now ]] && print -r -- "$t update asked: $(cut -c1-9 $ST/$t.now)"; done
  launchctl print gui/$UID/$LABEL-phone >/dev/null 2>&1 || print "The iPhone's LaunchAgent is not running: no iPhone release starts (tools/release-main.sh install <mail-to>)"
  print -r -- "main tests: $(cat $ST/tests.status 2>/dev/null || print "no result yet")"
  print -r -- "mac swapped: $(cat $ST/mac.swapped 2>/dev/null || print unknown)"
  (cd $REPO && LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state" timeout 30 bun scripts/release/devices-now.ts)
  print "last releases:"; grep -E "released|FAILED|waits" $LOG 2>/dev/null | tail -5
  exit 0 ;;
install)
  [[ $2 == *@* ]] || { print "usage: release-main.sh install <mail-to>"; exit 1 }
  print -r -- $2 >$ST/mail-to
  git -C $REPO fetch -q origin
  for t in $RELEASE_TARGETS; do [[ -s $ST/$t.released ]] || git -C $REPO rev-parse origin/main >$ST/$t.released; done
  install_lane $LABEL $ST/lock && install_lane $LABEL-phone $ST/phone.lock phone && install_lane $LABEL-tests $ST/tests.lock tests
  exit ;;
now)
  t=$2; [[ $t == (mac|phone) ]] || { print "usage: release-main.sh now mac|phone"; exit 1 }
  lane=computer; who="The Mac"; [[ $t == phone ]] && { lane=phone; who="The iPhone" }
  git -C $REPO fetch -q origin || { print "could not read main: try again"; exit 1 }
  sha=$(git -C $REPO rev-parse origin/main)
  why=$(lane_stop $lane) || { [[ -s $ST/$t.hold ]] && why="held: $(<$ST/$t.hold)" } || { [[ $t == mac && -s "$PARKED" ]] && why="this Mac is parked for migration" }
  [[ -n $why ]] && { print -r -- "$who will not update: $why"; exit 1 }
  [[ $(cat $ST/$t.failed 2>/dev/null) == $sha ]] && { print "$who's update to ${sha:0:9} failed; it goes again at main's next commit."; exit 1 }
  git -C $REPO merge-base --is-ancestor $sha $(cat $ST/$t.released 2>/dev/null) 2>/dev/null && { print "$who already has ${sha:0:9}."; exit 0 }
  # Landings that change nothing in that app promise no update.
  files=$(git -C $REPO diff --no-renames --name-only "$(cat $ST/$t.released 2>/dev/null)" $sha 2>/dev/null) && [[ $t == phone || ! -e $ST/mac.again ]] &&
    { [[ -z $files ]] || ! touches $t <<<"$files" } && { print "$who already has the newest Life."; exit 0 }
  print $sha >$ST/$t.now; say "$t update asked at ${sha:0:9}"
  if [[ $t == phone ]]; then
    start_lane -phone
    print "Building ${sha:0:9} for the iPhone now, or right after the build already running. Follow it with tools/release-main.sh status."
    exit 0
  fi
  wait=$(( $(cat $ST/mac.swap-at 2>/dev/null || print 0) + 900 - $(date +%s) ))
  # Life's menu shows the first line alone, so a job that did not start says so first.
  start_lane
  if (( wait > 0 )); then print "Updating to ${sha:0:9}. It starts in $(( wait / 60 + 1 )) min, then Life restarts by itself."
  else print "Updating to ${sha:0:9}. Life restarts by itself once it is built and no agent is working."; fi
  print "Follow it with tools/release-main.sh status."
  exit 0 ;;
hold)
  t=; is_target "$2" && { t=$2; shift }
  print -r -- "${2:-held by hand}, since $(date '+%F %T')" >$ST/${t:+$t.}hold; say "${t:+$t }held: ${2:-held by hand}"
  [[ $t == mac ]] || exit 0
  for i in {1..360}; do
    is_live $ST/mac.swapping || break
    (( i == 1 )) && print "A swap is under way: waiting for it to end."
    sleep 5
  done
  is_live $ST/mac.swapping && { print "The swap is still running: install nothing yet."; exit 1 }
  print -r -- "The Mac is held. Its last swap: $(cat $ST/mac.swapped 2>/dev/null || print unknown)."
  print "Install only a public release that contains that commit: an older app can't read newer data."
  exit 0 ;;
resume)
  t=$2
  # A mistyped name must never fall through to the bare resume, which lifts the kill switch.
  [[ -n $t ]] && ! { is_target "$t" && [[ -z $3 || $3 == recovery ]] } && { print "usage: release-main.sh resume [${(j:|:)RELEASE_TARGETS} [recovery]]"; exit 1 }
  if [[ -n $t ]]; then
    if [[ $3 == recovery ]]; then rm -f ${ST:?}/${t:?}.recovery; say "$t recovery resumed"
    elif [[ -s $ST/$t.hold ]]; then
      # What runs now may be a public release: main comes back even at a head it already released or failed.
      [[ $t == mac ]] && { rm -f ${ST:?}/mac.failed; : >$ST/mac.again }
      rm -f ${ST:?}/${t:?}.hold; say "$t resumed"
      [[ $t == mac ]] && start_lane
    else print "$t is not held"; fi
    exit 0
  fi
  rm -f ${ST:?}/hold; for t in $RELEASE_TARGETS; do rm -f ${ST:?}/${t:?}.recovery; done; say "resumed"
  for t in $RELEASE_TARGETS; do [[ -s $ST/$t.hold ]] && print -r -- "$t stays held: $(<$ST/$t.hold) (tools/release-main.sh resume $t)"; done
  exit 0 ;;
tick) ;;
*) print "usage: release-main.sh [tick [phone|tests]|status|now mac/phone|hold [target] <reason>|resume [target [recovery]]|install <mail-to>]"; exit 1 ;;
esac

# The crash watch (the owner, 19 Dec 2026: "there should never be a crash"), every 5 min, held or busy: each new or
# spiking crash or hang on the iPhone build main delivers (scripts/release/crash-watch.ts) starts a repair builder and
# mails him, at most once per signature per 6 h. Only signatures, counts, ids and builds go out.
crash_watch() {
  local voice="$HOME/Library/Application Support/Life/voice" release="$HOME/Library/Application Support/Life Release" line lines key mark sig build reason count ids kind what started agent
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

Symbolicate one from the live checkout (the device token is its .env.device-token; dSYMs are in $release/dsyms):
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
[[ $LANE == computer ]] && crash_watch

# One release at a time per lane: a lock holds its pid; a dead holder's lock, or one 10 s old without a pid, is taken over.
# Both lanes can find the same dead lock at once: one reaps it, looking again first, and each frees only its own.
MINE=()
free_locks() { local l; for l in $MINE; do [[ $(cat $l/pid 2>/dev/null) == $$ ]] && rm -rf "${l:?}"; done; MINE=() }
trap free_locks EXIT
is_aged() { (( $(date +%s) - $(stat -f %m $1 2>/dev/null || date +%s) >= 10 )) }
is_dead_lock() { if [[ -s $1/pid ]]; then ! is_live $1/pid; else is_aged $1; fi }
take_lock() {
  local l=$1
  if ! mkdir $l 2>/dev/null; then
    is_dead_lock $l || return 1
    mkdir $l.reap 2>/dev/null || { is_aged $l.reap && rmdir $l.reap 2>/dev/null; return 1 }
    is_dead_lock $l && rm -rf "${l:?}"
    rmdir $l.reap 2>/dev/null
    mkdir $l 2>/dev/null || return 1
  fi
  print $$ >$l/pid; MINE+=($l)
}
WAITING=$ST/waiting OWN_LOCK=$ST/lock
[[ $LANE == phone ]] && WAITING=$ST/phone.waiting OWN_LOCK=$ST/phone.lock
[[ $LANE == tests ]] && OWN_LOCK=$ST/tests.lock
take_lock $OWN_LOCK || exit 0

# The tests lane (the owner, 28 Dec 2026: main's tests run all day in the background, no merge waits, red is repaired):
# one Linux run at a time, always on main's newest commit, under a title no other run has. A red one starts ONE repair
# coordinator; still red 2 h later, another whose brief names the first. Never cancels a run: at a merge every 5 min it
# would never finish one. It reads main's tip from the remote and touches no checkout, so it runs held or busy.
TESTS_TITLE="Main Linux watch"
watch_tests() {
  local tip runs last sha url result red_since thread="" tried now=$(date +%s)
  [[ -s "$PARKED" ]] && return 0
  cd $REPO || return 0
  tip=$(child check timeout -k 5 30 git ls-remote origin refs/heads/main | cut -f1); [[ -n $tip ]] || return 0
  runs=$(child check timeout -k 5 60 gh run list --workflow portable.yml --branch main --event workflow_dispatch --limit 30 \
    --json headSha,status,conclusion,displayTitle,url) &&
    runs=$(jq -ce --arg title "$TESTS_TITLE" 'map(select(.displayTitle == $title))' <<<$runs) || return 0
  # A cancelled run says nothing: it neither clears a red one nor counts its commit as tested.
  last=$(jq -c 'map(select(.status == "completed" and (.conclusion | IN("success", "failure", "timed_out")))) | first // empty' <<<$runs)
  if [[ -n $last ]]; then
    sha=$(jq -r .headSha <<<$last) url=$(jq -r .url <<<$last) result=$(jq -r .conclusion <<<$last)
    if [[ $result == success ]]; then
      [[ -s $ST/tests.repair ]] && say "main tests green again at ${sha:0:9}"
      print $sha >$ST/tests.green; rm -f ${ST:?}/tests.repair ${ST:?}/tests.repair-tried
      print -r -- "green at ${sha:0:9}" >$ST/tests.status
    else
      [[ -s $ST/tests.repair ]] && read red_since thread <$ST/tests.repair
      tried=$(cat $ST/tests.repair-tried 2>/dev/null || print 0)
      # A launcher that timed out may still have started one: 10 min before trying again.
      if [[ -n $LIFE_RELEASE_AGENT ]] && (( now - ${red_since:-0} >= 7200 && now - tried >= 600 )); then
        print $now >$ST/tests.repair-tried
        repair_tests && print -r -- "$now $thread" >$ST/tests.repair
      fi
      print -r -- "RED at ${sha:0:9}: $url${thread:+, repaired by $thread}" >$ST/tests.status
    fi
  fi
  jq -e --arg tip $tip --arg tested "$sha" '$tip == $tested or any(.[]; .status != "completed")' <<<$runs >/dev/null && return 0
  child check timeout -k 5 60 gh workflow run portable.yml --ref main -f group=linux -f title="$TESTS_TITLE" >/dev/null 2>&1 ||
    say "main tests: the run for ${tip:0:9} did not start"
}
# " (v1.7.4)" when $1 is the newest version's own commit, else " (v1.7.4 → next)": names a repair thread for the owner, who
# can't read a commit id. Empty when the tags can't be read.
version_step() {
  local newest
  newest=$(child check timeout -k 5 30 git ls-remote --tags --refs origin 'refs/tags/v*' | sed 's|refs/tags/||' |
    grep -E $'\tv[0-9]+\.[0-9]+\.[0-9]+$' | sort -t $'\t' -k 2 -V | tail -1)
  [[ -n $newest ]] || return 0
  [[ ${newest%%$'\t'*} == $1 ]] && print -r -- " (${newest##*$'\t'})" || print -r -- " (${newest##*$'\t'} → next)"
}
repair_tests() { # reads watch_tests' sha, url and thread; sets thread to the new one
  local started
  started=$(print -r -- "Main's own Linux tests (static, voice, server) are red at $sha: $url
Last green commit: $(cat $ST/tests.green 2>/dev/null || print unknown).${thread:+
Thread $thread was started on this over 2 hours ago. Read it first (t3_thread_read): if it is still working, stop and settle this one.}

You are the one repair coordinator for main. Group the failures by root cause and fix each on main through a normal
reviewed PR (CONTRIBUTING.md, docs/workflow.md \"When something goes red\"). First look for an open PR or a newer commit
that already fixes a cause, and reuse it. Land with tools/merge-pr.sh as soon as the PR is open: it waits for the one
required check. Never watch the PR instead, that waits for every slow run. Never weaken a check, drop a regression case or change intended behavior. A
promotion batch being repaired belongs to the promoter's coordinator: leave its candidate and its claims alone.
A failure that is only infrastructure (a download, a runner) needs no code: say so.

Main is tested again by itself, one run at a time, titled \"$TESTS_TITLE\" (portable.yml). Your job ends when one is green
on a commit holding your fixes, not when a PR merges: a fixed failure can uncover others the same run had skipped, and
those are yours too. If main's tip stays red with nothing new landing, start one more yourself:
  gh workflow run portable.yml --ref main -f group=linux -f title='$TESTS_TITLE'
Ask the owner only for a decision that is his, by mail, with the options." |
    child repair timeout -k 10 120 ${=LIFE_RELEASE_AGENT} "Repair main's Linux tests$(version_step $sha)" coordinate) && [[ -n $started ]] || {
    say "main tests red at ${sha:0:9}: no repair coordinator could start"; return 1 }
  thread=${started##*$'\n'}
  say "main tests red at ${sha:0:9}: repair coordinator started: $thread"
  return 0 # A log that can't be written must not forget the one that started.
}
[[ $LANE == tests ]] && { watch_tests; exit 0 }

target_name() { case $1 in check) print "release checks" ;; ff) print "release checkout" ;; mac) print "Mac app" ;; feed) print "Mac update feed" ;; phone) print "iPhone download" ;; relay) print "push relay" ;; web) print "web relay" ;; esac; }
# One repair builder per target per 6 h: it finds why the release failed and fixes main through a reviewed PR, so the
# next head releases by itself; a decision that is the owner's goes to him instead.
repair() { # target, reason, details, outcome
  local t=$1 last=$(cat $ST/$1.repair-at 2>/dev/null || print 0) started
  [[ -n $LIFE_RELEASE_AGENT ]] && (( $(date +%s) - last >= 21600 )) || return 0
  # Claimed first, so two lanes failing the same check start one builder.
  date +%s >$ST/$t.repair-at
  started=$(print -r -- "The owner's $(target_name $t) stopped following main: tools/release-main.sh failed to release $HEAD ($t, $4): $2.
Output excerpt:
$3

Find the cause (tools/release-main.sh status; $LOG; $ST/agent.log; docs/releasing.md). Fix it on main through a
normal reviewed PR (CONTRIBUTING.md): the job releases the next head by itself. Mark nothing released by hand unless
you verified that version runs. If tools/release-main.sh status says RECOVERY FAILED, first put a working build back,
then run the resume command it names, never a bare resume. A HELD line is the owner's own hold: leave it. Ask the owner only for a decision that is his (his data, money,
what the product does), by mail, with the options; otherwise finish it yourself." |
    child repair timeout -k 10 120 ${=LIFE_RELEASE_AGENT} "Unblock the $(target_name $t) release$(version_step $HEAD)" coordinate) &&
    say "$t repair builder started: $started" || { rm -f ${ST:?}/${t:?}.repair-at; say "$t repair builder could not start"; }
}
# Each promoted version reaches his Mac as an update he taps (his ruling of 29 Dec 2026): scripts/release/mac-feed.ts
# takes one step per tick, and does nothing until the feed is set up. The old swap's own hold never stops it.
mac_feed() {
  local out rc=0 HEAD
  [[ -s $ST/hold || -s "$PARKED" ]] && return 0
  cd $REPO && timeout -k 5 60 git fetch -q origin 2>/dev/null || return 0
  # GitHub makes a version's tag after the push, and a plain fetch of this repo leaves tags out. Never forced or pruned:
  # a release being cut here holds its own tag. One refused tag still lets the others in.
  timeout -k 5 60 git fetch -q --no-prune origin 'refs/tags/v*:refs/tags/v*' 2>/dev/null
  HEAD=$(git rev-parse origin/production) || return 0
  # Shorter than the phone lane waits for this lock.
  out=$(child feed timeout -k 30 8m bun scripts/release/mac-feed.ts $HEAD 2>&1 | mask) || rc=$?
  [[ $out == *"OFFERED "* ]] && say "mac offered ${out##*OFFERED }"
  [[ $out == *", overtaken, not offered: "* ]] && say "mac update $(excerpt $out)"
  # 3: that version failed three times (it tries again every 6 hours). Anything else goes again by itself.
  (( rc == 3 )) || return 0
  say "mac update feed FAILED at ${HEAD:0:9}: $(excerpt $out)"
  repair feed "the promoted version could not be offered to the Mac" "$(excerpt $out)" failed
}
[[ $LANE == computer ]] && mac_feed
wait_for() { print -r -- "$(date '+%F %T') $*${HELD:+; ${(j:; :)HELD}}" >$WAITING; exit 0 }
stop=$(lane_stop $LANE) && wait_for "$stop"
cd $REPO && git fetch -q origin || wait_for "fetch failed"
HEAD=$(git rev-parse origin/main)
# The quiet period counts from when main was seen to move: a landing can carry commits made long before.
if [[ $LANE == computer ]]; then
  [[ $(cut -d' ' -f1 $ST/main.seen 2>/dev/null) == $HEAD ]] || print "$HEAD $(date +%s)" >$ST/main.seen
  SEEN=$(cut -d' ' -f2 $ST/main.seen)
fi
# An asked update is dropped once a release or a failure holds its commit; every wait keeps it.
for t in ${=LANE_TARGETS[$LANE]}; do
  [[ -s $ST/$t.now ]] || continue
  for f in released failed; do
    [[ -s $ST/$t.$f ]] && git merge-base --is-ancestor $(<$ST/$t.now) $(<$ST/$t.$f) && { rm -f ${ST:?}/$t.now; break }
  done
done

# The PRs merged since a sha: "#n title", most recent first. A train's PR lists the PRs it
# landed. Each long step below has a time limit (`timeout` signals its whole tree); a timeout fails like any error.
prs() { git log --first-parent --format='%s' $1..$HEAD | pr_numbers |
  while read n; do gh pr view $n --json title,state -q "select(.state==\"MERGED\") | \"#$n \" + .title" 2>/dev/null; done | grep -v '^#[0-9]* Land train' }
# The install page is served over Tailscale alone. Offline there (a VPN cuts it), a good build fails its check, then so does
# the restored one, which would hold every target (22 Dec 2026). Only a clear "offline" counts.
phone_offline() { [[ $(timeout 10 tailscale status --json 2>/dev/null | jq -r .Self.Online 2>/dev/null) == false ]] }
# The targets whose files changed since their last release (release-targets.zsh); one with nothing to do moves to HEAD
# silently. Held before any check or build: the Mac for 15 min after open agent turns held its swap, the phone for 60 min
# after a delivered build began, 15 after any other, unless the owner asked (phone.now).
DUE=(); HELD=(); NOW=$(date +%s)
for t in ${=LANE_TARGETS[$LANE]}; do
  # Before the silent step below, so a held or parked target keeps the last sha it released.
  [[ -s $ST/$t.hold ]] && { HELD+=("$t is held: $(<$ST/$t.hold)"); continue }
  [[ $t == mac && -s "$PARKED" ]] && { HELD+=("mac waits: this Mac is parked for migration"); continue }
  # A target added after install (the web relay, 10 Dec 2026) starts from HEAD: its next change releases it.
  [[ -s $ST/$t.released || ! -s $ST/mac.released ]] || print $HEAD >$ST/$t.released
  from=$(cat $ST/$t.released 2>/dev/null); [[ -n $from ]] || { print "run install first" >&2; exit 1 }
  # Mac swaps resumed after a pause: due even at a head it already released.
  again=0; [[ $t == mac && -e $ST/mac.again ]] && again=1
  (( ! again )) && [[ $from == $HEAD ]] && continue
  # Read whole before testing: `touches` stops at its first match, and git's SIGPIPE under pipefail would read as
  # "nothing to release". An unreadable diff releases nothing and marks nothing.
  files=$(git diff --no-renames --name-only $from $HEAD) || wait_for "could not compare ${from:0:9} with ${HEAD:0:9} ($t)"
  (( again )) || { [[ -n $files ]] && touches $t <<<"$files" } || { print $HEAD >$ST/$t.released; continue }
  [[ $(cat $ST/$t.failed 2>/dev/null) == $HEAD ]] && continue
  if [[ $t == mac && -s $ST/mac.busy-at ]] && (( NOW - $(<$ST/mac.busy-at) < 900 )); then
    HELD+=("mac waits for open agent turns, the night or the running heavy job"); continue
  fi
  gap=900; [[ -e $ST/phone.shipped ]] && gap=3600
  if [[ $t == phone && -s $ST/phone.at && ! -s $ST/phone.now ]] && (( NOW - $(<$ST/phone.at) < gap )); then
    HELD+=("phone waits $(( gap / 60 )) min since the last phone build"); continue
  fi
  if [[ $t == phone ]] && phone_offline; then
    HELD+=("phone waits: this Mac is offline in Tailscale (is a VPN on?)"); continue
  fi
  DUE+=($t)
done
note_held() { if (( ${#HELD} )); then print -r -- "$(date '+%F %T') ${(j:; :)HELD}" >$WAITING; else rm -f "${WAITING:?}"; fi }
(( ${#DUE} )) || { note_held; [[ $LANE == phone ]] || rm -f ${ST:?}/due.since; exit 0 }

RESTING=()
if [[ $LANE == computer ]]; then
  # Batching never starves: work that has waited 15 min is released even while main keeps moving.
  [[ -s $ST/due.since ]] || date +%s >$ST/due.since
  moved=$(git log -1 --format=%ct $HEAD); (( SEEN > moved )) && moved=$SEEN
  if (( NOW - moved < 600 && NOW - $(<$ST/due.since) < 900 )); then
    # An asked Mac update skips the rest, as does the first one after a pause, at most one swap every 15 min so neither
    # ever restarts Life in a loop. The Mac alone: the relays keep waiting.
    if (( ${DUE[(Ie)mac]} )) && [[ -e $ST/mac.again || -s $ST/mac.now ]] &&
      (( NOW - $(cat $ST/mac.swap-at 2>/dev/null || print 0) >= 900 )); then
      RESTING=(${DUE:#mac}); DUE=(mac)
      (( ${#RESTING} )) && HELD+=("main moved under 10 min ago (${RESTING[*]})")
    else wait_for "main moved under 10 min ago (${DUE[*]})"; fi
  fi
fi
batt=$(pmset -g batt); [[ $batt != *"AC Power"* ]] && (( ${${batt%%\%*}##*[^0-9]} < 20 )) && wait_for "on battery under 20 % (${DUE[*]})"
read_memory_guard
is_memory_blocked && wait_for "low memory or high swap (${DUE[*]})"
pgrep -f "$LANE_BUILD[$LANE]" >/dev/null && wait_for "another $LANE release is running"
# Both lanes fast-forward and check the one checkout: the phone borrows the computer lane's lock for that, and frees it
# before it builds.
if [[ $LANE == phone ]]; then
  for i in {1..120}; do take_lock $ST/lock && break; sleep 5; done
  (( ${MINE[(Ie)$ST/lock]} )) || wait_for "the Mac's release is using the checkout"
  [[ $(git rev-parse origin/main) == $HEAD ]] || wait_for "main moved while the Mac's release used the checkout"
fi
note_held
stuck=
if [[ $(git branch --show-current) != main ]] || ! { git merge-base --is-ancestor HEAD origin/main || git merge-base --is-ancestor origin/main HEAD }; then
  stuck=1
elif git merge -q --ff-only origin/main; then
  rm -f ${ST:?}/ff.since
else
  # Another agent's git can hold the checkout for a moment: that is a wait. After 30 min nothing will free it by itself.
  [[ -s $ST/ff.since ]] || print $NOW >$ST/ff.since
  (( NOW - $(<$ST/ff.since) >= 1800 )) && stuck=1
fi
if [[ -n $stuck ]]; then
  [[ $(cat $ST/ff.failed 2>/dev/null) == $HEAD ]] || { print $HEAD >$ST/ff.failed; say "FAILED: $REPO is not on main or does not fast-forward to it"
    repair ff "the checkout does not follow main" "$(git status -sb 2>&1 | head -5)" stopped
    mail "Life release stopped: the checkout does not follow main" "$REPO is not on the main branch or cannot fast-forward to it (${HEAD:0:9}), so nothing is released until it does." }
  exit 1
fi
[[ -s $ST/ff.since ]] && wait_for "the checkout could not move to ${HEAD:0:9} yet"

[[ -z $(git status --porcelain --untracked-files=normal) ]] || wait_for "checkout has uncommitted changes"
# Keep workspace links and lockfile deps intact after fast-forward or external cleanup (bun test needs node_modules/@life/*).
# Capture install output before masking so `mask` never races `bun install` while `node_modules` is being populated.
check_failed=0
if ! install_out=$(child check timeout -k 10 300 bun install --frozen-lockfile --ignore-scripts 2>&1); then
  checked=$(print -r -- "$install_out" | mask 2>/dev/null) || checked="bun install --frozen-lockfile --ignore-scripts failed (mask unavailable)"
  check_failed=1
elif ! checked=$(child check bun scripts/e2e/nightly-qa.ts release-check "$HEAD" "$REPO" 2>&1 | mask); then
  check_failed=1
fi
if (( check_failed )); then
  print -r -- $checked
  # Moved by a pull: the next tick checks the new head. A commit main doesn't have is a failure to repair.
  [[ $(git rev-parse HEAD) != $HEAD ]] && git merge-base --is-ancestor HEAD origin/main && wait_for "the checkout moved past ${HEAD:0:9} during the release checks"
  repair check "release checks failed" "$(excerpt $checked)" failed
  wait_for "release checks failed (${HEAD:0:9})"
fi
[[ $LANE == phone ]] && { MINE=($ST/lock); free_locks; MINE=($OWN_LOCK) }

HELD_WHAT="Mac and relay updates"; [[ $LANE == phone ]] && HELD_WHAT="New iPhone builds"
fail() { # target, reason, details; optional outcome (restored/recovery/stopped) and previous label
  local name=$(target_name "$1") reason=$2 details=$3 outcome=${4:-failed} previous=${5:-last released version}
  print $HEAD >$ST/$1.failed; [[ $1 == mac ]] && rm -f ${ST:?}/mac.again; say "$1 FAILED at ${HEAD:0:9}: $reason; $details"
  [[ $outcome == recovery ]] && print -r -- "$name: restoring $previous failed at ${HEAD:0:9}, since $(date '+%F %T')" >$ST/$1.recovery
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
      fi
      return ;;
    recovery) subject="Life recovery failed: $name"
      recovery="Restoring the previous version, $previous, also failed verification. Life has not marked the update as released.

$HELD_WHAT are held until it is fixed, and an agent is on it. You do not need to run a command." ;;
    stopped)
      mail "Life release stopped: $name" "Life could not verify a previous version to restore for $name, so it did not start the update at ${HEAD:0:9}.

An agent needs to restore the recovery copy before this target can update. You do not need to run a command."
      return ;;
    *)
      # Routine failures already launch a repair builder; don't spam the owner when no action is needed (25 Dec 2026).
      return ;;
  esac
  mail "$subject" "The $name update at ${HEAD:0:9} failed: $reason.

$recovery"
}

release_mac() {
    LIFE_SIGN_IDENTITY=$(grep '^LIFE_SIGN_IDENTITY=' .env | cut -d= -f2- | tr -d '"')
    [[ -n $LIFE_SIGN_IDENTITY ]] || { fail mac "build failed" "no LIFE_SIGN_IDENTITY in .env"; return }
    # Day-to-day builds never sign with the Developer ID: that one is for published releases only.
    [[ ${(M)${(f)"$(security find-identity -v -p codesigning)"}:#*$LIFE_SIGN_IDENTITY*} == *"Developer ID"* ]] && { fail mac "build failed" "LIFE_SIGN_IDENTITY in .env is the Developer ID"; return }
    # A hung build (bun install, scripts/packaging/app.ts) would hold $ST/lock: bounded, and a timeout fails like any non-swap.
    swap_rc=0
    local build_log=${LIFE_TOOLS_STATE:-/private/tmp/life-tools}/build.log
    for i in 1 2; do
      swap_rc=0; rm -f "$build_log"
      out=$(child "$t" timeout -k 30 45m zsh tools/build-and-swap.sh "$HEAD" 2>&1 | mask) || swap_rc=$?
      [[ $out == *BUILD_BAD* ]] || break
    done
    # An open agent turn holds the swap: nothing changed, so it is tried again after 15 min, never marked failed.
    # So does a running night: a swap would begin it again.
    [[ $out == *NIGHT_BUSY* ]] && { date +%s >$ST/mac.busy-at; say "mac waits for the night to finish (${HEAD:0:9})"; return }
    [[ $out == *DRAIN_BUSY* ]] && { date +%s >$ST/mac.busy-at; say "mac waits for open agent turns (${HEAD:0:9})"; return }
    # The time ran out in heavy.sh's queue, before the build's first step: nothing was built, so the same wait.
    if (( swap_rc == 124 )) && grep -qF '[heavy] waiting' "$build_log" 2>/dev/null && ! grep -qE '^\[[0-9.]+s\] ' "$build_log"; then
      date +%s >$ST/mac.busy-at; say "mac waits for the Mac's heavy job (${HEAD:0:9})"; return
    fi
    # Held or parked for migration during the build: nothing was swapped.
    [[ $out == *SWAP_HELD* ]] && { say "mac waits: held during the build of ${HEAD:0:9}"; return }
    [[ $out == *SWAP_PARKED* ]] && { say "mac waits: parked for migration during the build of ${HEAD:0:9}"; return }
    if (( swap_rc == 0 )) && [[ $out == *SWAP_OK* ]]; then
      print $HEAD >$ST/mac.released; rm -f ${ST:?}/mac.busy-at ${ST:?}/mac.again $ST/mac.rollbacks $ST/mac.rollback-alert
      [[ $out == *CATALYST_UNPROVISIONED* ]] && say "mac warning ${HEAD:0:9}: $(print -r -- $out | grep -m1 CATALYST_UNPROVISIONED)"
      say "mac released ${HEAD:0:9}: $(print -r -- $out | grep SWAP_OK)"
    else
      local outcome=failed reason="build failed"
      [[ $out == *SWAP_* || $out == *"rolling back"* ]] && reason="health check failed"
      [[ $out == *SWAP_ROLLBACK_OK* ]] && outcome=restored
      [[ $out == *SWAP_RECOVERY_FAILED* ]] && outcome=recovery
      [[ $out == *SWAP_STOPPED* ]] && outcome=stopped
      [[ $out == *BUILD_BAD* ]] && out+=$'\n'"$(tail -200 "$build_log" 2>/dev/null | mask)"
      fail mac "$reason" "$(excerpt $out)" "$outcome" "$(print -r -- $out | sed -n 's/^SWAP_ROLLBACK_OK previous //p')"
    fi
}
release_phone() {
    # The wait counts from a build's start, whether it succeeds: a broken main never rebuilds at each landing.
    date +%s >$ST/phone.at; rm -f ${ST:?}/phone.shipped
    # The ask is spent by the build that holds it, so a failing one never loops. One for a newer commit stays.
    [[ -s $ST/phone.now ]] && git merge-base --is-ancestor $(<$ST/phone.now) $HEAD && rm -f ${ST:?}/phone.now
    titles=$(prs $from)
    news=$(print -r -- $titles | plain_notes $ST/phone.notes-error) ||
      say "phone notes: the plain words failed, the titles stand in: $(tail -1 $ST/phone.notes-error)"
    [[ -n $news ]] || news=$(print -r -- $titles | sed -E 's/^#[0-9]+ /- /')
    # 201 min hold every wait inside (phone-ci-archive.ts, phone-archive.ts, heavy.sh). Unset: GitHub's queue 15 min
    # and compile + launch and chat checks 68, the handoff 15, memory 15, this Mac's own archive 30 + launch and chat checks 33, and signing
    # 25. With the compile command (LIFE_PHONE_COMPILE): its 48, GitHub's 15, 68 and download 5, one handoff 15, then
    # signing and export 25 (176 min). A shorter bound kills a build that would deliver.
    out=$(child "$t" timeout -k 30 12060 bun run install:phone --delivery ota --compile-on github --notes="$news" 2>&1 | mask)
    phone_rc=$?
    link=$(print -r -- $out | sed -n 's/^Install page: //p')
    no_mac=$(print -r -- $out | sed -n 's/^PHONE_NO_MAC //p')
    # Whole lines only: `bun run` echoes the notes into this output. No pipe: an early match would break it.
    has_line() { [[ $'\n'$out$'\n' == *$'\n'$1$'\n'* ]] }
    if (( phone_rc == 0 )) && [[ -n $link ]]; then
      print $HEAD >$ST/phone.released; : >$ST/phone.shipped; rm -f $ST/phone.rollbacks $ST/phone.rollback-alert
      rm -f $ST/phone.nomac
      version=$(print -r -- $out | grep -E '^Life ' | tail -1)
      where=$(print -r -- $out | sed -n 's/^PHONE_COMPILED //p')
      say "phone released ${HEAD:0:9}: $version $link${where:+; compiled $where}"
    # curl's own error means the previous download is back in place and only the check could not reach it.
    elif [[ $out == *OTA_RECOVERY_FAILED* && $out == *"curl: ("* ]] && phone_offline; then
      say "phone waits: this Mac went offline in Tailscale during the build of ${HEAD:0:9}; the previous download is back"
    # With the compile command set, no accepted archive is no fault of the commit: it goes again after phone.at's 15 min.
    elif { (( phone_rc == 75 )) && [[ -n $no_mac ]] } || { (( phone_rc == 124 || phone_rc == 137 )) &&
      has_line PHONE_COMPILE_SET && ! has_line PHONE_ARCHIVE_ACCEPTED }; then
      [[ -n $no_mac ]] || no_mac="the build ran out of time before it had an archive"
      say "phone waits: no archive of ${HEAD:0:9}: $no_mac"
      # One mail until the next release.
      [[ -f $ST/phone.nomac ]] || { : >$ST/phone.nomac
        mail "Life iPhone update is waiting for a Mac" "No iPhone build of ${HEAD:0:9} yet: $no_mac

Life tries again by itself. No action is needed from you." }
    else
      local outcome=failed reason="build failed"
      [[ $out =~ 'Chat too slow: [0-9]+ instructions, [^[:cntrl:]]+' ]] && reason=${MATCH:0:510}
      [[ $out == *OTA_* ]] && reason="download verification failed"
      [[ $out == *OTA_ROLLBACK_OK* ]] && outcome=restored
      [[ $out == *OTA_RECOVERY_FAILED* ]] && outcome=recovery
      fail phone "$reason" "$(excerpt $out)" "$outcome" "$(print -r -- $out | sed -n 's/^OTA_PREVIOUS_BUILD //p')"
    fi
}
relay_healthy() {
  local try
  if [[ $t == relay ]]; then
    # Its machine sleeps between pushes, and a deploy leaves it asleep under a lease that refuses to wake it for up to
    # 20 s more (23 Dec 2026: a good image was rolled back unstarted). Each request asks Fly to wake it.
    for try in {1..8}; do
      child "$t" curl --fail --silent --max-time 10 https://life-push.fly.dev/health >/dev/null && return 0
      (( try < 8 )) && sleep 5
    done
    return 1
  else
    child "$t" fly checks list -a "$app" --json | jq -e '[.[][] | .status] | length > 0 and all(. == "passing")' >/dev/null
  fi
}
release_relay() {
  local app=life-push folder=apps/push-relay previous
  [[ $t == web ]] && { app=hostedbyme; folder=apps/web-relay; }
  load_keys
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

for t in $DUE; do
  stop=$(lane_stop $LANE) && { say "$stop; ${t} and after wait"; break }
  [[ -s $ST/$t.hold ]] && { say "$t waits: held"; continue }
  from=$(<$ST/$t.released)
  "release_$t"
done
# A finished pass restarts the 15-minute clock, but an asked Mac update never restarts it for the relays it left waiting.
[[ $LANE == phone ]] || (( ${#RESTING} )) || rm -f ${ST:?}/due.since
