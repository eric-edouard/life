#!/bin/bash
# The whole proof in one command, only when the Mac's owner gave the slot: `host.sh all`. It fetches tart and the image
# into a folder of its own, runs every case, writes `results.txt` here, then shuts the VM down and deletes that folder,
# also when it fails or is stopped. `host.sh all keep` keeps the image for another go; `host.sh down` deletes it then.
# Disk: the image is 40.5 GB written straight into place, plus about 5 the VM writes, and the Mac keeps 30 GB free on top.
# So it wants 71 GiB free and gives up, deleting everything, when less than 28 are left.
# Without the disk: `host.sh hosted` runs the same cases on the machine it is on, a throwaway hosted runner only.
set -euo pipefail
cd "$(dirname "$0")"
export TART_HOME="$HOME/.life-unlock-proof" TART_NO_AUTO_PRUNE=1
tart() { "$TART_HOME/tart.app/Contents/MacOS/tart" "$@"; }
VM=unlock-proof
# macOS 27.3, 15 Dec 2026: `macos-golden-gate-base:latest` on 23 Dec.
IMAGE=ghcr.io/cirruslabs/macos-golden-gate-base@sha256:c0d35e8553bbf76548ee27eaf7399b87520ce9774c21d1872cfac3c41dee79f6
TART=https://github.com/openai/tart/releases/download/2.43.0/tart.tar.gz
TART_SHA=5816bc7d7c292bea1255a0f6a394d3765b07fe776ed899cf8e8de4459a2c1411
AT=/Users/admin/proof
# The helper ships only with PASS on every one of these. SKIP is not PASS.
MUST="field faceid-wait faceid-asleep emptied-before-return empty-return accessibility-only post-denied plain field-hidden question-mark help-open other-focus wrong half-typed ended-midway by-hand-filled stuck stdin-closed log display-asleep azerty caps-lock by-hand-halfway not-locked accents long"
free() { df -g "$HOME" | awk 'NR==2 {print $4}'; }
inside() { tart exec "$VM" "$@"; }
# Four minutes at most: a case that hangs is a FAIL, not a stuck run, and everything it started goes with it.
LIMIT='$t = shift; $p = fork; if (!$p) { setpgrp; exec @ARGV } $SIG{ALRM} = sub { kill 9, -$p; exit 1 }; alarm $t; waitpid $p, 0; exit($? ? 1 : 0)'
one() { inside perl -e "$LIMIT" 240 bash "$AT/guest.sh" "$@" < /dev/null || echo "FAIL $* | the script stopped"; }
removal() { inside sudo -n bash "$AT/removal-cases.sh" "$@" || echo "FAIL removal $* | the script stopped"; }
# A macOS guest keeps its host key in the login keychain, and a build account only reached over SSH has none: an empty one,
# made only where there is none, gone at the end.
KEYS="$HOME/Library/Keychains/login.keychain-db"
lendKeychain() {
  [ ! -e "$KEYS" ] || return 0
  touch "$TART_HOME/lent"
  security create-keychain -p proof "$KEYS"
  security default-keychain -d user -s "$KEYS"
  security list-keychains -d user -s "$KEYS"
  security set-keychain-settings "$KEYS"; security unlock-keychain -p proof "$KEYS"
}
returnKeychain() { [ ! -f "$TART_HOME/lent" ] || { security delete-keychain "$KEYS" || true; rm -f "$TART_HOME/lent"; }; }
down() {
  [ -d "$TART_HOME" ] || return 0
  returnKeychain
  tart stop "$VM" 2>/dev/null || true
  rm -rf "$TART_HOME"; echo "deleted, $(free) GiB free"
}
up() {
  # A kept image needs room only for what a fresh VM writes.
  NEED=71; [ ! -d "$TART_HOME" ] || NEED=33
  [ "$(free)" -ge "$NEED" ] || { echo "$(free) GiB free, $NEED needed"; return 1; }
  if [ ! -d "$TART_HOME/tart.app" ]; then
    mkdir -p "$TART_HOME"
    curl -fsSL "$TART" -o "$TART_HOME/tart.tar.gz"
    echo "$TART_SHA  $TART_HOME/tart.tar.gz" | shasum -a 256 -c -
    tar -xzf "$TART_HOME/tart.tar.gz" -C "$TART_HOME"
  fi
  tart clone "$IMAGE" "$VM"
  lendKeychain
  tart run --no-graphics "$VM" > "$TART_HOME/run.log" 2>&1 &
  for _ in {1..120}; do inside true 2>/dev/null && break; sleep 2; kill -0 $! 2>/dev/null || break; done
  inside true || { echo "GATE FAIL: the VM did not start"; tail -20 "$TART_HOME/run.log"; return 1; }
  inside mkdir -p "$AT"
  for f in probe.swift guest.sh remove-old-install.sh removal-cases.sh; do tart exec -i "$VM" tee "$AT/$f" < "$f" >/dev/null; done
  ready
}
# The machine's own state, the probe and its permission, then the gate: it locks and asks for a password, or nothing runs.
ready() {
  inside sw_vers; inside csrutil status || true
  echo "console user $(inside stat -f %Su /dev/console), running as $(inside id -un) in $(inside launchctl managername)"
  case $(inside sw_vers -productVersion) in 27.*) ;; *) echo "GATE FAIL: not macOS 27"; return 1 ;; esac
  inside swiftc -O "$AT/probe.swift" -o "$AT/probe"
  # Accessibility for the probe and what starts it: the user's own session, never root.
  for client in "$AT/probe" /bin/bash "$(inside sh -c 'readlink -f "$(command -v tart-guest-agent || echo /bin/sh)"')"; do
    inside sudo -n sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" \
      "INSERT OR REPLACE INTO access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier) VALUES ('kTCCServiceAccessibility','$client',1,2,4,1,'UNUSED');"
  done
  # Accessibility only: the image's own PostEvent grants go, so that what posts the Return is what the helper would have.
  inside sudo -n sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "DELETE FROM access WHERE service='kTCCServicePostEvent';"
  inside sudo -n launchctl kickstart -k system/com.apple.tccd || true
  # The cases take screenshots, and macOS would answer the first with a dialog that takes the focus: approved ahead.
  inside bash -c 'd="$HOME/Library/Group Containers/group.com.apple.replayd"; mkdir -p "$d"
    p=$(readlink -f "$(command -v tart-guest-agent)") || exit 0
    printf "<plist version=\"1.0\"><dict><key>%s</key><dict><key>kScreenCaptureApprovalLastAlerted</key><date>2100-01-01T00:00:00Z</date><key>kScreenCapturePrivacyHintDate</key><date>2100-01-01T00:00:00Z</date></dict></dict></plist>" "$p" > "$d/ScreenCaptureApprovals.plist"'
  STATE=$(inside "$AT/probe" state); echo "$STATE"
  case $STATE in *screen=open*) ;; *) echo "GATE FAIL: not in the session on the console"; return 1 ;; esac
  case $STATE in *trusted=true*) ;; *) echo "GATE FAIL: the probe has no Accessibility"; return 1 ;; esac
  one prepare 2>&1 | tee prepare.log
  grep -q "^PASS" prepare.log || { echo "GATE FAIL: no proper lock screen here"; return 1; }
}
removals() {
  REMOVAL=$(removal); echo "$REMOVAL"
  # Each state the script must repair, then the lock screen itself says whether the password alone opens it.
  for name in {no-k,k-two,apple-gone,only-ours}{,-undefined} no-rule-left; do
    LINE=$(removal "$name"); echo "$LINE"; REMOVAL="$REMOVAL
$LINE"
    # Where another rule stays and is required, or stands alone, what opens the screen is that rule's business.
    case $name in only-ours* | no-rule-left)
      LINE="$(one opens | tail -1) | after $name"; echo "$LINE"; REMOVAL="$REMOVAL
$LINE" ;;
    esac
    removal restore
  done
}
prove() {
  MISSING="" LINE=""
  for name in $MUST; do
    LINE=$(one "$name" | tail -1); echo "$LINE"
    case $LINE in PASS*) ;; *) MISSING="$MISSING $name" ;; esac
  done
  removals
  one waiting; one other-user # last: it leaves the VM at the login window
  case $REMOVAL in *FAIL* | *SKIP*) echo "== THE BUILD STOPS: the old install isn't removed cleanly"; return ;; esac
  [ -z "$MISSING" ] && echo "== ax SHIPS" || echo "== THE BUILD STOPS, not passed:$MISSING"
}
# Ends this script, and whatever it is waiting on, before the disk fills.
watchDisk() {
  local me child; me=$(sh -c 'echo $PPID')
  while sleep 10; do
    [ "$(free)" -ge 28 ] && continue
    echo "only $(free) GiB free: stopping"; kill -TERM "$1"
    for child in $(pgrep -P "$1"); do [ "$child" = "$me" ] || kill -TERM "$child" 2>/dev/null || true; done
    return
  done
}
leave() {
  kill "$WATCH" 2>/dev/null || true
  if [ "$KEEP" = keep ] && [ -d "$TART_HOME" ]; then
    tart stop "$VM" 2>/dev/null || true; tart delete "$VM" 2>/dev/null || true
    returnKeychain
    echo "image kept: host.sh down deletes it"
  else
    down
  fi
  date
}
steps() {
  KEEP=$1 WATCH=
  trap 'exit 1' INT TERM
  trap leave EXIT
  date; echo "$(free) GiB free"
  shasum -a 256 host.sh guest.sh probe.swift remove-old-install.sh removal-cases.sh
  watchDisk $$ & WATCH=$!
  # A mistake in the probe shows here, before 34 GB of download.
  swiftc -typecheck probe.swift
  up; echo "$(free) GiB free with the VM up"; "${2:-prove}"; echo "$(free) GiB free at the end"
}
case ${1:-} in
all) "$BASH" "$PWD/host.sh" steps "${2:-delete}" 2>&1 | tee results.txt ;;
steps) steps "$2" "${3:-}" ;;
removals) "$BASH" "$PWD/host.sh" steps "${2:-delete}" removals 2>&1 | tee results-removal.txt ;;
up | prove | down) "$1" ;;
hosted)
  [ "${GITHUB_ACTIONS:-}" = true ] && [ "$(sysctl -n kern.hv_vmm_present)" = 1 ] || { echo "a hosted runner only"; exit 2; }
  AT=$PWD
  # In the desktop session, whichever one the runner's own agent is in.
  if [ "$(launchctl managername)" = Aqua ]; then inside() { "$@"; }; else
    inside() { sudo -n launchctl asuser "$(id -u)" sudo -n -E -u "$USER" "$@"; }
  fi
  { ready; prove; } 2>&1 | tee results.txt ;; # not &&: it would switch off -e inside `ready`
case) one "$2" ;;
*) echo "all [keep] | removals [keep] | hosted | down | up | prove | case <name>"; echo "must pass: $MUST" ;;
esac
