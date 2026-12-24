#!/bin/bash
# `remove-old-install.sh` over every state a Mac may be in, as root inside the VM. Puts the VM's own right back.
[ "$(sysctl -n kern.hv_vmm_present)" = 1 ] && [ "$(id -u)" = 0 ] || { echo "root, in a VM only"; exit 2; }
cd "$(dirname "$0")" || exit 1
RIGHT=system.login.screensaver
FILES=(/Library/Security/SecurityAgentPlugins/LifeUnlock.bundle /var/db/LifeUnlock /etc/sudoers.d/life-unlock /Library/PrivilegedHelperTools/app.life.unlock)
security authorizationdb read $RIGHT > original.plist 2>/dev/null
define() { echo '<plist version="1.0"><dict><key>class</key><string>deny</string></dict></plist>' | security authorizationdb write "$1" 2>/dev/null; }
rules() { security authorizationdb read $RIGHT 2>/dev/null | plutil -extract rule json -o - -; }
count() { security authorizationdb read $RIGHT 2>/dev/null | plutil -extract k-of-n raw -o - - 2>/dev/null || echo none; }
# state <k-of-n or none> <rule>...: the right and every file of ours, as an install left them.
state() {
  cp original.plist now.plist; K=$1; shift
  /usr/libexec/PlistBuddy -c "Delete :rule" -c "Add :rule array" now.plist
  /usr/libexec/PlistBuddy -c "Delete :k-of-n" now.plist 2>/dev/null
  N=0; for r in "$@"; do /usr/libexec/PlistBuddy -c "Add :rule:$N string $r" now.plist; N=$((N + 1)); done
  [ "$K" = none ] || /usr/libexec/PlistBuddy -c "Add :k-of-n integer $K" now.plist
  security authorizationdb write $RIGHT < now.plist 2>/dev/null
  mkdir -p /Library/PrivilegedHelperTools "${FILES[0]}" "${FILES[1]}"
  touch "${FILES[2]}" "${FILES[3]}"
}
# Run as Life runs it: AppleScript's `do shell script`, which is /bin/sh.
# check <case> <exit> <rules> <k-of-n> <files left>
check() {
  osascript -e 'on run argv' -e 'do shell script (read POSIX file (item 1 of argv))' -e 'end run' \
    "$PWD/remove-old-install.sh" >/dev/null 2>&1; CODE=$?
  LEFT=0; for f in "${FILES[@]}"; do [ -e "$f" ] && LEFT=$((LEFT + 1)); done
  GOT="$CODE $(rules) $(count) $LEFT"
  [ "$GOT" = "$2 $3 $4 $5" ] && echo "PASS $1 | $GOT" || echo "FAIL $1 | $GOT, expected $2 $3 $4 $5"
}
define app.life.unlock; define proof.other
APPLE=use-login-window-ui
state 1 $APPLE app.life.unlock; check ours-beside-apple 0 "[\"$APPLE\"]" none 0
check run-again 0 "[\"$APPLE\"]" none 0
define app.life.unlock
state 1 $APPLE proof.other app.life.unlock; check ours-beside-another-app 0 "[\"$APPLE\",\"proof.other\"]" 1 0
define app.life.unlock
CODEX=proof.other # stands in for Codex's rule: the owner's Mac has Codex, Apple, ours, one of them enough
state 1 $CODEX $APPLE app.life.unlock; check the-owners-order 0 "[\"$CODEX\",\"$APPLE\"]" 1 0
define app.life.unlock
state 1 $APPLE app.life.unlock; rm -rf "${FILES[0]}"; check plug-in-gone 0 "[\"$APPLE\"]" none 0
define app.life.unlock
state 1 $APPLE app.life.unlock; rm -f "${FILES[3]}"; check helper-gone 0 "[\"$APPLE\"]" none 0
define app.life.unlock
state 1 $APPLE app.life.unlock; rm -rf "${FILES[@]}"; check every-file-gone 0 "[\"$APPLE\"]" none 0
define app.life.unlock
state 1 $APPLE app.life.unlock; security authorizationdb remove app.life.unlock 2>/dev/null
check definition-gone 0 "[\"$APPLE\"]" none 0
state 1 $APPLE proof.other; check files-without-our-rule 0 "[\"$APPLE\",\"proof.other\"]" 1 0
define app.life.unlock
state 1 app.life.unlock; check only-ours-stops-before-deleting 1 '["app.life.unlock"]' 1 4
security authorizationdb write $RIGHT < original.plist 2>/dev/null
rm -rf "${FILES[@]}"
security authorizationdb remove app.life.unlock 2>/dev/null; security authorizationdb remove proof.other 2>/dev/null
echo "right put back: $(rules)"
