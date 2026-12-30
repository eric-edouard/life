#!/bin/zsh
# promote.sh [step|now|status|pause <promotion|admissions>|resume <promotion|admissions>|approve <sha> <reviewer> <token> [note]|
#             claim <batch> <thread>|report <batch> <thread> repaired|unrepaired|retry|escalate <causes json>|
#             release [vX.Y.0] [--only host|mobile]|ship [vX.Y.0] [--only host|mobile]|release-approve vX.Y.0|release-notes <version> <file> --audit safe --token <token>|testflight|testflight-retry vX.Y.0|install|mail <subject> <text>]
# Verifies main snapshots and moves production, which releases ship (scripts/doors/promotion.ts). Its LaunchAgent runs
# every 60s (fast-exiting when idle within the interval); a new batch starts at most every 10 min (LIFE_PROMOTION_INTERVAL_MIN) when main has unverified work.
# Each step runs production's own promoter from a clean production checkout, never the code it verifies. The live
# checkout follows main (personal delivery), so every subcommand runs production's code: the LaunchAgent runs a copy of
# production's promote.sh ($ST/promote.sh), and status, approve, claim, report and mail run from that trusted checkout.
# Loading the shell keys spends 1Password requests, and the account has 1,000 a day for everything. Only `mail` needs one,
# so it alone loads them.
KEYS_WERE_LOADED=$AGENT_KEYS_LOADED; AGENT_KEYS_LOADED=1
source ~/.zshrc >/dev/null 2>&1; set -o pipefail; setopt POSIX_TRAPS
[[ -n $KEYS_WERE_LOADED ]] || unset AGENT_KEYS_LOADED
REPO=${LIFE_RELEASE_REPO:-$HOME/Work/life}
ST=${LIFE_PROMOTION_STATE:-$HOME/.local/state/life-promotion}; mkdir -p $ST
LABEL=com.ericedouard.life-promotion
COMMON=$(git -C $REPO rev-parse --path-format=absolute --git-common-dir) || exit 1
TRUSTED=$ST/production
# The agent launcher is private and lives outside Life: \$1 title, \$2 role (coordinate|approve|changelog), the brief on stdin.
# It picks the model for the role through the owner's model router with live availability. Unset, no agent starts:
# a repair launch fails and escalates by mail.
: ${LIFE_PROMOTION_AGENT:=$HOME/.local/state/life-local/promotion-agent.sh}
[[ -x ${LIFE_PROMOTION_AGENT%% *} ]] || LIFE_PROMOTION_AGENT=
# Runs a candidate's Swift checks on the owner's own build Mac, also private and outside Life (promotion-swift.ts says
# what it must do). Unset, GitHub alone answers for them.
: ${LIFE_PROMOTION_SWIFT:=$HOME/.local/state/life-local/promotion-swift.sh}
[[ -x ${LIFE_PROMOTION_SWIFT%% *} ]] || LIFE_PROMOTION_SWIFT=
export LIFE_RELEASE_REPO=$REPO LIFE_PROMOTION_AGENT LIFE_PROMOTION_SWIFT
# Steps, claims and reports change one state file: one at a time. A claim or report waits up to a minute for a step.
release_lock() {
  trap - EXIT
  [[ $(<"$ST/lock/pid") == $$ ]] 2>/dev/null && rm -rf "$ST/lock"
  return 0
}

take_lock() {
  local tries=${1:-1}
  repeat $tries; do
    mkdir $ST/lock 2>/dev/null && { print $$ >$ST/lock/pid; trap 'release_lock' EXIT; return 0 }
    kill -0 $(cat $ST/lock/pid 2>/dev/null) 2>/dev/null || { rm -rf $ST/lock; continue }
    (( tries > 1 )) && sleep 2
  done
  return 1
}

# Start the next step detached through production's own promoter, after our lock is free. Never fails or alters the caller.
kick_next_step() {
  [[ -f "$ST/promote.sh" ]] || return 0
  local log=$ST/agent.log
  { : >>"$log"; } 2>/dev/null || log=/dev/null
  (
    cd "$ST" 2>/dev/null || true
    unset LIFE_PROMOTION_ROOT
    trap '' HUP
    /bin/zsh "$ST/promote.sh" now </dev/null >>"$log" 2>&1 &!
  ) </dev/null >/dev/null 2>&1 || true
  return 0
}

# Workers that run beside the steps, each under its own lock: $1 is testflight or swift.
release_worker_lock() {
  trap - EXIT
  [[ $(<"$ST/$1.lock/pid") == $$ ]] 2>/dev/null && rm -rf "$ST/$1.lock"
  return 0
}

take_worker_lock() {
  repeat 2; do
    mkdir "$ST/$1.lock" 2>/dev/null && { print $$ >"$ST/$1.lock/pid"; trap "release_worker_lock $1" EXIT; return 0 }
    kill -0 $(cat "$ST/$1.lock/pid" 2>/dev/null) 2>/dev/null || { rm -rf "$ST/$1.lock"; continue }
    return 1
  done
  return 1
}

# Start a worker detached, so signing or compiling never blocks promotion or uses a moving checkout. launchd kills what
# is left of a step's process group when the step ends, so the worker is in a session of its own before this returns.
kick_worker() {
  local runner=$ST/promote.sh
  [[ -f "$runner" ]] || return 0
  local log=$ST/$1.log
  { : >>"$log"; } 2>/dev/null || log=/dev/null
  (
    cd "$ST" 2>/dev/null || true
    unset LIFE_PROMOTION_ROOT
    trap '' HUP
    /usr/bin/perl -MPOSIX -e 'pipe R, W; if (fork) { close W; <R>; exit } POSIX::setsid(); close R; close W; exec @ARGV' \
      /bin/zsh "$runner" $1 </dev/null >>"$log" 2>&1
  ) </dev/null >/dev/null 2>&1 || true
  return 0
}

trusted() {
  git -C $REPO fetch -q origin +refs/heads/production:refs/remotes/origin/production || return 1
  [[ -d $TRUSTED ]] || git -C $REPO worktree add -q --detach $TRUSTED origin/production || return 1
  git -C $TRUSTED checkout -q --detach --force origin/production && git -C $TRUSTED clean -qfdx -e node_modules || return 1
  (cd $TRUSTED && bun install --frozen-lockfile --ignore-scripts >/dev/null 2>&1) || return 1
  cp $TRUSTED/tools/promote.sh $ST/promote.sh.tmp && chmod +x $ST/promote.sh.tmp && mv $ST/promote.sh.tmp $ST/promote.sh
}
# The trusted checkout as it is: never re-checked-out here, since a running step may be using it.
ready() { [[ -f $ST/promote.sh && -d $TRUSTED ]] || trusted; }

# Emergency PRs take the publisher's production flock independently of the promoter lock.
# Refresh origin/production under that same lock and keep it through any numeric tag push or recovery.
run_with_production_lock() {
  local busy_msg=$1
  shift
  python3 - "$COMMON/life-publication-production.lock" "$busy_msg" "$@" <<'PYTHON'
import fcntl, os, subprocess, sys
with open(sys.argv[1], "a") as lock:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit(sys.argv[2])
    subprocess.run(["git", "fetch", "-q", "origin", "+refs/heads/production:refs/remotes/origin/production"], check=True)
    os.environ["LIFE_PRODUCTION_LOCK_HELD"] = "1"
    os.set_inheritable(lock.fileno(), True)
    os.execvp("bun", ["bun", *sys.argv[3:]])
PYTHON
}

case ${1:-step} in
step|now)
  take_lock || exit 0
  # Fast-path idle exit on scheduled ticks before refreshing the trusted checkout (never for `now`).
  due=("$ST"/pilot-check(Nmh+0))
  if [[ ${1:-step} == step && -f $COMMON/life-promotion.json && -e $ST/pilot-check && $#due -eq 0 && ! -f $COMMON/life-release/paused-promotion ]] &&
    ! grep -q '"awaitingTestFlight"[[:space:]]*:[[:space:]]*true' "$COMMON/life-release/pending.json" 2>/dev/null; then
    now_s=$(date +%s)
    tf_idle=1
    if [[ -f $COMMON/life-release/testflight.json ]]; then
      jq -e --argjson now "$now_s" '
        (.attempt // null) == null and (
          (.lastConfirmed.version // null) == null or
          (.lastConfirmed.external.submittedAt // null) != null or
          ((.lastConfirmed.adoptedAt // .lastConfirmed.confirmedAt // "") |
            test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?Z$") and
            (($now - (sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601)) >= 86400))
        )
      ' "$COMMON/life-release/testflight.json" >/dev/null 2>&1 || tf_idle=0
    fi
    interval_ms=$(( ${LIFE_PROMOTION_INTERVAL_MIN:-10} * 60000 ))
    now_ms=$(( now_s * 1000 ))
    if (( tf_idle )) && jq -e --argjson now "$now_ms" --argjson interval "$interval_ms" \
      '.phase == "idle" and (.recheck // null) == null and (.swift // null) == null and ((.lastStart // 0) | type == "number" and . > 0) and (($now - .lastStart) < $interval)' \
      "$COMMON/life-promotion.json" >/dev/null 2>&1; then
      exit 0
    fi
  fi
  trusted || { print "could not refresh the production checkout" >&2; exit 1 }
  # Apple can approve or withdraw an external build without a release. Never hold promotion on Apple.
  pilot_pid=
  due=("$ST"/pilot-check(Nmh+0))
  if [[ ${1:-step} == step && ( ! -e $ST/pilot-check || $#due -gt 0 ) ]]; then
    if touch "$ST/pilot-check"; then
      (cd "$TRUSTED" && timeout -k 5 120 bun scripts/release/pilot-feed.ts --publish) </dev/null >>"$ST/pilot-feed.log" 2>&1 &
      pilot_pid=$!
    fi
  fi
  if [[ -f $COMMON/life-release/paused-promotion ]] || grep -q '"awaitingTestFlight"[[:space:]]*:[[:space:]]*true' "$COMMON/life-release/pending.json" 2>/dev/null; then
    git -C $TRUSTED fetch -q origin --tags || true
    (cd $TRUSTED && bun scripts/release/release-cut.ts resume-if-published) || true
  fi
  if [[ -f $COMMON/life-release/testflight.json ]] &&
    (cd $TRUSTED && bun scripts/release/testflight-delivery.ts needs-worker >/dev/null 2>&1); then
    kick_worker testflight
  fi
  cd $TRUSTED && bun scripts/doors/promotion.ts step ${${1:#step}:+--now}
  result=$?
  [[ ! -f $COMMON/life-promotion-paused || -f $COMMON/life-release/paused-promotion ]] && bun scripts/doors/promotion-swift.ts needs-worker >/dev/null 2>&1 && kick_worker swift
  # Release the promotion lock before waiting. Keep launchd from reaping the worker on exit.
  release_lock
  [[ -z $pilot_pid ]] || wait "$pilot_pid" || true
  exit "$result" ;;
testflight|testflight-retry)
  # testflight-retry: the TestFlight repair agent's one way to deliver a failed release again, from its reviewed checkout.
  [[ $1 == testflight || $2 == v<->.<->.0 ]] || { print "usage: promote.sh testflight-retry vX.Y.0" >&2; exit 1 }
  take_worker_lock testflight || { [[ $1 == testflight ]] && exit 0; print "a TestFlight delivery is running; retry later" >&2; exit 1 }
  if [[ -n $LIFE_PROMOTION_ROOT ]]; then
    W=$REPO
    R=$LIFE_PROMOTION_ROOT
  else
    ready || { print "could not prepare the production checkout" >&2; exit 1 }
    W=$TRUSTED
    R=$TRUSTED
  fi
  git -C "$REPO" fetch -q origin +refs/heads/production:refs/remotes/origin/production --tags || true
  cd "$W" && bun "$R/scripts/release/testflight-delivery.ts" ${${1#testflight}:+retry} ${2:-run} ;;
swift)
  take_worker_lock swift || exit 0
  ready && cd $TRUSTED && bun scripts/doors/promotion-swift.ts run || exit $?
  release_worker_lock swift
  kick_next_step ;;
status)
  ready && cd $TRUSTED && bun scripts/doors/promotion.ts status
  [[ -f $COMMON/life-release/testflight.json ]] &&
    (cd $TRUSTED && bun scripts/release/testflight-delivery.ts status) || true
  tail -5 $COMMON/life-promotion.log 2>/dev/null ;;
pause|resume)
  [[ $2 == (promotion|admissions) ]] || { print "usage: promote.sh $1 promotion|admissions"; exit 1 }
  [[ $2 != promotion ]] || take_lock 30 || { print "the promoter is busy; retry" >&2; exit 1 }
  if [[ $1 == pause ]]; then touch $COMMON/life-$2-paused; else rm -f $COMMON/life-$2-paused; fi
  [[ $2 == promotion ]] && rm -f $COMMON/life-release/paused-promotion
  # Resuming promotion also clears an escalation once someone has fixed main.
  [[ $1/$2 == resume/promotion ]] && [[ -f $COMMON/life-promotion.json ]] &&
    jq 'if .phase == "escalated" then .phase = "idle" | .infra = 0 | del(.repair) else . end' $COMMON/life-promotion.json >$COMMON/life-promotion.json.tmp &&
    mv $COMMON/life-promotion.json.tmp $COMMON/life-promotion.json
  print "$2: ${1}d" ;;
approve|claim|report)
  # Answered by the promoter code that asked (LIFE_PROMOTION_ROOT, named in the agent's brief), else production's.
  take_lock 30 || { print "the promoter is busy; retry" >&2; exit 1 }
  if [[ -n $LIFE_PROMOTION_ROOT ]]; then cd $LIFE_PROMOTION_ROOT; else ready && cd $TRUSTED; fi || exit $?
  bun scripts/doors/promotion.ts $1 "${@:2}" || exit $?
  # Start the next promoter step at once after a successful approval or report, once our lock is free.
  [[ $1 == (approve|report) ]] && { release_lock; kick_next_step }
  exit 0 ;;
release)
  take_lock 30 || { print "the promoter is busy; retry" >&2; exit 1 }
  trusted || { print "could not refresh the production checkout" >&2; exit 1 }
  git -C $TRUSTED fetch -q origin --tags || { print "could not fetch release tags" >&2; exit 1 }
  R=${LIFE_PROMOTION_ROOT:-$TRUSTED}
  (cd $TRUSTED && run_with_production_lock "Production write in progress, retry release" "$R/scripts/release/release-cut.ts" start "${@:2}") || exit $?
  release_lock
  # Only the agent the owner said "release" to runs this: his word is the approval of this tag's release-tags jobs
  # (his ruling, 21 Dec 2026). Bounded waits; a stop leaves the run pending on GitHub.
  V=$(jq -r .version "$COMMON/life-release/pending.json") || exit 1
  WHERE=$(jq -r 'if (.header | test("\nShips: host$")) then "macOS and Windows only" elif (.header | test("\nShips: mobile$")) then "Android and iOS TestFlight only" else "macOS, Windows, Android and iOS TestFlight" end' "$COMMON/life-release/pending.json")
  print "Releasing $V across $WHERE (waiting for tag & approving release-tags jobs; if stopped: tools/promote.sh release-approve $V)"
  cd $TRUSTED && bun "$R/scripts/release/release-run.ts" approve "$V" --on-ready-step "$ST/promote.sh" ;;
ship)
  ready || { print "could not prepare the production checkout" >&2; exit 1 }
  R=${LIFE_PROMOTION_ROOT:-$TRUSTED}
  (cd $TRUSTED && bun "$R/scripts/release/release-ship.ts" wait --repo "$REPO" --runner "$ST/promote.sh" "${@:2}") || exit $?
  exec /bin/zsh "$ST/promote.sh" release "${@:2}" ;;
release-approve)
  # Resumes the approval of a release the owner said "release" for; never for a release he did not ask for.
  [[ $2 == v<->.<->.0 ]] || { print "usage: promote.sh release-approve vX.Y.0" >&2; exit 1 }
  ready || { print "could not prepare the production checkout" >&2; exit 1 }
  R=${LIFE_PROMOTION_ROOT:-$TRUSTED}
  cd $TRUSTED && bun "$R/scripts/release/release-run.ts" approve "$2" --on-ready-step "$ST/promote.sh" ;;
release-notes)
  (( $# >= 3 )) || { print "usage: promote.sh release-notes <version> <file> --audit safe --token <token>" >&2; exit 1 }
  NOTES_FILE=${3:A}
  [[ -f $NOTES_FILE ]] || { print "release notes file not found: $3" >&2; exit 1 }
  NOTES_COPY=$(mktemp) || exit 1
  trap 'rm -f "$NOTES_COPY"' EXIT
  cp "$NOTES_FILE" "$NOTES_COPY" || exit 1
  if [[ $2 == v<->.<->.0-rc.* ]]; then
    ready || { print "could not prepare the production checkout" >&2; exit 1 }
    git -C $REPO fetch -q origin --tags || { print "could not fetch release tags" >&2; exit 1 }
    R=${LIFE_PROMOTION_ROOT:-$TRUSTED}
    cd $REPO && bun "$R/scripts/release/release-cut.ts" complete-speculative "$2" "$NOTES_COPY" "${@:4}"
    exit $?
  fi
  take_lock 30 || { print "the promoter is busy; retry" >&2; exit 1 }
  trap 'release_lock; rm -f "$NOTES_COPY"' EXIT
  trusted || { print "could not refresh the production checkout" >&2; exit 1 }
  git -C $TRUSTED fetch -q origin --tags || { print "could not fetch release tags" >&2; exit 1 }
  R=${LIFE_PROMOTION_ROOT:-$TRUSTED}
  # Emergency PRs take the publisher's production flock independently of the promoter lock.
  # Refresh under that same lock and keep it through the tag push, including lost-response recovery.
  cd $TRUSTED && run_with_production_lock "Production write in progress, retry release-notes" "$R/scripts/release/release-cut.ts" complete "$2" "$NOTES_COPY" "${@:4}"
  ;;
mail)
  [[ -s $HOME/.local/state/life-release/mail-to ]] || exit 1
  [[ -n $AGENT_KEYS_LOADED ]] || source ~/.zshrc >/dev/null 2>&1
  RESEND_API_KEY=$RESEND_PERSONAL_API_KEY resend emails send --from "Claude <alerts@send.ericedouard.com>" \
    --to "$(<$HOME/.local/state/life-release/mail-to)" --subject "$2" --text "$(print -r -- $3 | (ready && cd $TRUSTED && bun scripts/gates/scrub-check.ts --mask))" >/dev/null ;;
install)
  [[ -n $LIFE_PROMOTION_AGENT ]] || { print "install the private agent launcher first (LIFE_PROMOTION_AGENT)" >&2; exit 1 }
  take_lock 30 && trusted || { print "could not prepare the production checkout" >&2; exit 1 }
  P=~/Library/LaunchAgents/$LABEL.plist
  cat >$P <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/zsh</string><string>$ST/promote.sh</string><string>step</string></array>
  <key>StartInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$ST/agent.log</string>
  <key>StandardErrorPath</key><string>$ST/agent.log</string>
</dict></plist>
EOF
  launchctl bootout gui/$UID/$LABEL 2>/dev/null; launchctl bootstrap gui/$UID $P && print "installed $LABEL" ;;
*) print "usage: promote.sh [step|now|status|pause|resume|approve|claim|report|release|ship|release-approve|release-notes|testflight|testflight-retry|install]"; exit 1 ;;
esac
