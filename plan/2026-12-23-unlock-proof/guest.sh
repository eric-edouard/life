#!/bin/bash
# One lock-screen case inside the VM, as its user in its own desktop session: `guest.sh <ax|keys> <case>`. Prints one
# line: PASS, FAIL, SKIP (the case couldn't be set up, so it proves nothing) or INFO (only measured), and the counts.
# Every password here is made up and lives only in the VM.
cd "$(dirname "$0")" || exit 1
[ "$(sysctl -n kern.hv_vmm_present)" = 1 ] || { echo "a VM only"; exit 2; }
export LC_ALL=en_US.UTF-8
WAY=$1 CASE=$2
MADE_UP=Zq7-Kestrel-42
PW=$(cat password 2>/dev/null || echo admin)
P=./probe
now() { $P state; }
isLocked() { now | grep -q "locked=true"; }
failures() { N=$(dscl . -readpl "/Users/$USER" accountPolicyData failedLoginCount 2>/dev/null | awk '{print $NF}'); echo "${N:-0}"; }
keychain() { security find-generic-password -s unlock-proof -w login.keychain-db 2>&1 | grep -qx kept && echo open || echo LOCKED; }
end() { echo "$1 $WAY $CASE | $OUT | failures $BEFORE>$(failures) | keychain ${CHAIN:-not read}"; exit; }
# An unlock counts only with the login keychain open after it.
expect() {
  case "$OUT" in *"$1"*) ;; *) end FAIL ;; esac
  if [ "$1" = outcome=unlocked ] && [ "$CHAIN" != open ]; then end FAIL; fi
  end PASS
}
byHand() { $P key 56; sleep 1; $P type "$1"; $P key 36; sleep 3; }
unlock() { OUT=$(printf '%s\n' "$1" | $P unlock "$WAY" "${2:-0}"); CHAIN=$(keychain); }
setPassword() {
  dscl . -passwd "/Users/$USER" "$PW" "$1" && security set-keychain-password -o "$PW" -p "$1" login.keychain-db &&
    printf '%s' "$1" > password && PW=$1
}
lock() { $P lock; sleep 4; isLocked || { OUT="did not lock"; end SKIP; }; }
closeTextEdit() { kill "$TEXTEDIT" 2>/dev/null; }
# Fills, then waits; the case ends the helper there and presses Return as somebody walking up would.
endBetween() {
  lock; printf '%s\n' "$PW" | $P unlock "$WAY" 0 20 > midway.log & HELPER=$!
  for _ in {1..40}; do grep -q filled midway.log 2>/dev/null && break; sleep 0.5; done
  grep -q filled midway.log || { OUT="never filled: $(cat midway.log)"; end FAIL; }
  kill "-$1" "$HELPER"; wait "$HELPER" 2>/dev/null; OUT=$(tail -1 midway.log); $P key 36; sleep 5
}

isLocked && byHand "$PW"
isLocked && { OUT="still locked from the case before"; BEFORE='?'; end SKIP; }
security find-generic-password -s unlock-proof login.keychain-db >/dev/null 2>&1 ||
  security add-generic-password -a proof -s unlock-proof -w kept -A login.keychain-db
[ "$CASE" = prepare ] || [ "$PW" = "$MADE_UP" ] || setPassword "$MADE_UP"
rm -f midway.log
BEFORE=$(failures)

case $CASE in
prepare)
  # The image asks for no password after a lock, and its own would be found all over the log.
  setPassword "$MADE_UP" && sysadminctl -screenLock immediate -password "$PW" 2>&1
  sudo -n log config --mode "level:debug,persist:debug"
  lock; $P key 56; sleep 1; $P key 36; sleep 3
  OUT="after Return on an empty field: $(now)"; isLocked && end PASS; end FAIL ;;
plain) lock; unlock "$PW"; expect outcome=unlocked ;;
field-hidden)
  lock; now | grep -q AXSecureTextField && { $P key 53; sleep 2; }
  now | grep -q AXSecureTextField && { OUT="the field shows from the start here"; end SKIP; }
  unlock "$PW"; expect outcome=unlocked ;;
display-asleep) lock; pmset displaysleepnow; sleep 5; unlock "$PW"; expect outcome=unlocked ;;
question-mark | help-open)
  # The "?" the owner's Mac showed on 23 Dec. `other-focus` stands in if no image shows it.
  sudo -n dscl . -create "/Users/$USER" hint "made up"
  sudo -n defaults write /Library/Preferences/com.apple.loginwindow RetriesUntilHint -int 1
  lock; byHand wrong; $P key 56; sleep 1
  now | grep -q "help=true" || { OUT="no ? on this lock screen: $(now)"; end SKIP; }
  if [ "$CASE" = question-mark ]; then unlock "$PW"; expect outcome=unlocked; fi
  $P help >/dev/null; sleep 1; AT=$(failures); unlock "$PW"
  # Either it found the field and unlocked, or it left everything alone.
  case "$OUT" in *outcome=unlocked*) expect outcome=unlocked ;; *outcome=refused*) [ "$(failures)" = "$AT" ] && end PASS ;; esac
  end FAIL ;;
other-focus)
  # Something else on the lock screen has the focus, as "?" had: never pressed, nothing submitted.
  defaults write -g AppleKeyboardUIMode -int 3
  lock; $P key 56; sleep 1; $P key 48; sleep 1
  now | grep -q "subrole=AXSecureTextField" && { OUT="the focus did not move"; end SKIP; }
  unlock "$PW"
  case "$OUT" in *outcome=unlocked*) expect outcome=unlocked ;; *why=no-field*) [ "$(failures)" = "$BEFORE" ] && end PASS ;; esac
  end FAIL ;;
accents)
  setPassword 'Épreuve ñ ß 42€ é œ' || { OUT="password not changed"; end SKIP; }
  lock; unlock "$PW"; expect outcome=unlocked ;;
azerty)
  [ "$($P layout com.apple.keylayout.French)" = 0 ] || { OUT="no AZERTY"; end SKIP; }
  lock; unlock "$PW"; $P layout com.apple.keylayout.US >/dev/null; expect outcome=unlocked ;;
caps-lock) lock; $P caps on >/dev/null; unlock "$PW"; $P caps off >/dev/null; expect outcome=unlocked ;;
long)
  setPassword "$(printf 'Long-pass-%.0s' {1..12})" || { OUT="password not changed"; end SKIP; }
  lock; unlock "$PW"; expect outcome=unlocked ;;
wrong)
  # Proves a submit happened, and that the count is what tells a wrong password from a slow unlock.
  lock; unlock "not the password"
  [ "$(failures)" -eq $((BEFORE + 1)) ] || { OUT="$OUT, the count did not rise by one"; end FAIL; }
  expect outcome=wrong ;;
half-typed) lock; $P key 56; sleep 1; $P type xy; unlock "$PW"; expect outcome=unlocked ;;
ended-midway)
  endBetween TERM
  isLocked || { OUT="$OUT, and Return then unlocked it"; end FAIL; }
  expect "why=ended" ;;
killed-midway)
  # The risk that stays, and the control for ended-midway: without a chance to clear, does Return unlock?
  endBetween KILL; isLocked && OUT="Return left it locked" || OUT="Return unlocked it"; end INFO ;;
log)
  # Everything macOS logs around one right and one wrong try, at every level. What is looked for sits in a file: a
  # command line would be logged too.
  START=$(date '+%Y-%m-%d %H:%M:%S'); lock; unlock "Zq7-Wrong"; TRIES=$OUT; unlock "$PW"; TRIES="$TRIES; $OUT"; sleep 3
  printf 'Zq7\n%s\n' "$PW" > needles
  sudo -n log show --start "$START" --info --debug --style compact > all.log 2>/dev/null
  SEEN=$(grep -c loginwindow all.log)
  # The first key alone would show here: macOS has a line that prints what the field is set to.
  SET=$(grep -c 'setting secure text field string to: *[^ ]' all.log); HITS=$(grep -cFf needles all.log)
  FILES=$(sudo -n grep -rlFf needles /var/log /Library/Logs "$HOME/Library/Logs" 2>/dev/null | wc -l | tr -d ' ')
  OUT="$TRIES; $SEEN loginwindow lines, $HITS with the password, $SET with a value set, $FILES files"
  rm -f all.log needles
  [ "$SEEN" -gt 0 ] || end SKIP
  [ "$HITS$SET$FILES" = 000 ] || end FAIL
  case "$TRIES" in *outcome=unlocked*) end PASS ;; *) end FAIL ;; esac ;;
by-hand-halfway)
  # Unlocked at the keyboard while Face ID waits, an empty document in front: nothing may land in it.
  : > empty.txt; open -a TextEdit empty.txt; sleep 2; TEXTEDIT=$(pgrep -nx TextEdit); lock
  printf '%s\n' "$PW" | $P unlock "$WAY" 12 > halfway.log & sleep 5; byHand "$PW"; wait; OUT=$(cat halfway.log); sleep 1
  now | grep -q "TextEdit.*length=0" || { OUT="$OUT, in front: $(now)"; closeTextEdit; end FAIL; }
  closeTextEdit; expect why=not-locked ;;
not-locked) unlock "$PW"; expect why=not-locked ;;
waiting)
  # Too many wrong tries by hand: is there a wait, and does the helper name it?
  lock; for n in 1 2 3 4 5 6; do byHand "wrong $n"; done
  now | grep -q "disabled=true" || { OUT="no wait after six: $(now)"; end SKIP; }
  unlock "$PW"; expect why=field-disabled ;;
other-user)
  # Last of all: it leaves the VM at the login window.
  $P login-window; sleep 5; now | grep -q "screen=otherUser" || { OUT="did not switch: $(now)"; end SKIP; }
  unlock "$PW"; expect why=other-user ;;
verify)
  # Whether macOS can check a password outside the lock screen, and what a wrong one costs.
  A=$(printf '%s\n' "$PW" | $P verify); N1=$(failures); B=$(echo wrong | $P verify); N2=$(failures)
  C=$(echo wrong | $P verify); N3=$(failures); D=$(echo other | $P verify); N4=$(failures)
  OUT="right [$A] $N1, wrong [$B] $N2, the same again [$C] $N3, another [$D] $N4"
  case "$A" in *right*) end INFO ;; *) end FAIL ;; esac ;;
wrong-twice)
  # What repeats cost at the lock screen. The phone never does this: it forgets a password that failed.
  lock; unlock wrong; N1=$(failures); unlock wrong; N2=$(failures); unlock "$PW"
  OUT="$OUT, once $N1, the same again $N2"; end INFO ;;
*) echo "unknown case $CASE"; exit 2 ;;
esac
