#!/bin/bash
# `remove-old-install.sh` over every state a Mac may be in, as root inside the VM. With no argument: every case, then the
# VM's own right goes back. With a case's name (no-k, k-two, apple-gone, only-ours, each also as <name>-undefined, with our
# rule's definition removed first; no-rule-left): that one, left in place so that the lock screen can be tried against what
# it leaves, until `restore`.
NAME=${1:-all}
[ "$(sysctl -n kern.hv_vmm_present)" = 1 ] && [ "$(id -u)" = 0 ] || { echo "root, in a VM only"; exit 2; }
cd "$(dirname "$0")" || exit 1
RIGHT=system.login.screensaver
FILES=(/Library/Security/SecurityAgentPlugins/LifeUnlock.bundle /var/db/LifeUnlock /etc/sudoers.d/life-unlock /Library/PrivilegedHelperTools/app.life.unlock)
[ -f original.plist ] || security authorizationdb read $RIGHT > original.plist 2>/dev/null
restore() {
  security authorizationdb write $RIGHT < original.plist 2>/dev/null
  rm -rf "${FILES[@]}"
  security authorizationdb remove app.life.unlock 2>/dev/null; security authorizationdb remove proof.other 2>/dev/null
}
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
  # macOS may drop our rule from the right by itself once its definition goes: what the script then finds is printed.
  case $NAME in *-undefined) security authorizationdb remove app.life.unlock 2>/dev/null; echo "before $NAME: $(rules) $(count)" ;; esac
}
# Run as Life runs it: AppleScript's `do shell script`, which is /bin/sh.
# check <case> <exit> <rules> <k-of-n> <files left> [said, when it must say other rules stayed]
check() {
  osascript -e 'on run argv' -e 'do shell script (read POSIX file (item 1 of argv))' -e 'end run' \
    "$PWD/${SCRIPT:-remove-old-install.sh}" > script.log 2>&1; CODE=$?
  LEFT=0; for f in "${FILES[@]}"; do [ -e "$f" ] && LEFT=$((LEFT + 1)); done
  GOT="$CODE $(rules) $(count) $LEFT"
  grep -q "rules were left as they were" script.log && GOT="$GOT said"
  WANT="$2 $3 $4 $5${6:+ $6}"
  [ "$GOT" = "$WANT" ] && echo "PASS $1 | $GOT" || echo "FAIL $1 | $GOT, expected $WANT"
}
define app.life.unlock; define proof.other
APPLE=use-login-window-ui
CODEX=proof.other # stands in for another app's rule: the owner's Mac has Codex, Apple, ours, one of them enough
BOTH="[\"$APPLE\",\"proof.other\"]"
case ${NAME%-undefined} in
restore) restore; echo "right put back: $(rules)"; exit ;;
no-k) state none $CODEX $APPLE app.life.unlock; check "$NAME" 0 "[\"$CODEX\",\"$APPLE\"]" none 0 said; exit ;;
k-two) state 2 $CODEX $APPLE app.life.unlock; check "$NAME" 0 "[\"$CODEX\",\"$APPLE\"]" 2 0 said; exit ;;
apple-gone) state 1 $CODEX app.life.unlock; check "$NAME" 0 "[\"$CODEX\"]" none 0 said; exit ;;
only-ours) state 1 app.life.unlock; check "$NAME" 0 "[\"$APPLE\"]" none 0; exit ;;
no-rule-left) state none; echo "before $NAME: $(rules) $(count)"; check "$NAME" 0 "[\"$APPLE\"]" none 0; exit ;;
all) ;;
*) echo "FAIL $1 | no such case"; exit 2 ;;
esac
state 1 $APPLE app.life.unlock; check ours-beside-apple 0 "[\"$APPLE\"]" none 0
check run-again 0 "[\"$APPLE\"]" none 0
define app.life.unlock
state 1 $APPLE proof.other app.life.unlock; check ours-beside-another-app 0 "$BOTH" 1 0
define app.life.unlock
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
state 1 $APPLE proof.other; check files-without-our-rule 0 "$BOTH" 1 0
# A write that doesn't land as meant, made so by a copy of the script that changes the right just before writing it: the
# right goes back as it was and every file stays. A second copy also loses the write back: it has to say so.
WRONG='s#^\( *\)writeRight "\$NOW" || true$#\1buddy "Set :k-of-n 2"; writeRight "$NOW" || true#'
# failing <case> <sed for the copy> <rules> <what it says>
failing() {
  define app.life.unlock
  sed -e "$WRONG" -e "$2" remove-old-install.sh > wrong-write.sh
  state 1 $APPLE proof.other app.life.unlock
  if [ "$(diff remove-old-install.sh wrong-write.sh | grep -c '^>')" != "$5" ]; then echo "SKIP $1 | the copy did not change"; return; fi
  LINE=$(SCRIPT=wrong-write.sh check "$1" 1 "$3" "$(if [ "$5" = 1 ]; then echo 1; else echo 2; fi)" 4)
  grep -q "$4" script.log || LINE="FAIL $1 | it did not say \"$4\": $(cat script.log)"
  echo "$LINE"
}
failing read-back-wrong '' "[\"$APPLE\",\"proof.other\",\"app.life.unlock\"]" "put back as it was" 1
failing put-back-fails 's#writeRight "\$BEFORE" || true$#true#' "$BOTH" "could not be put back as it was" 2
restore
echo "right put back: $(rules)"
