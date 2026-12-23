#!/bin/bash
# One lock-screen case inside the VM, as its user in its own desktop session: `guest.sh <case>`. Prints one line:
# PASS, FAIL or SKIP (the case couldn't be set up, so it proves nothing), what happened and the counts.
# Every password here is made up and lives only in the VM.
cd "$(dirname "$0")" || exit 1
[ "$(sysctl -n kern.hv_vmm_present)" = 1 ] || { echo "a VM only"; exit 2; }
CASE=$1
PW=$(cat password 2>/dev/null || echo admin)
P=./probe
now() { $P state; }
isLocked() { now | grep -q "locked=true"; }
failures() { dscl . -readpl "/Users/$USER" accountPolicyData failedLoginCount 2>/dev/null | awk '{print $NF}'; }
keychain() { security find-generic-password -s unlock-proof -w login.keychain-db 2>&1 | grep -qx kept && echo open || echo LOCKED; }
end() { echo "$1 $CASE | $OUT | failures $BEFORE>$(failures) | keychain $(keychain)"; exit; }
# An unlock counts only with the login keychain open after it.
expect() {
  case "$OUT" in *"$1"*) ;; *) end FAIL ;; esac
  if [ "$1" = outcome=unlocked ] && [ "$(keychain)" != open ]; then end FAIL; fi
  end PASS
}
byHand() { $P key 56; sleep 1; $P type "$1"; $P key 36; sleep 3; }
unlock() { OUT=$(printf '%s\n' "$1" | $P unlock "${2:-0}"); }
setPassword() {
  dscl . -passwd "/Users/$USER" "$PW" "$1" && security set-keychain-password -o "$PW" -p "$1" login.keychain-db
  printf '%s' "$1" > password && PW=$1
}
lock() { $P lock; sleep 4; isLocked || { OUT="did not lock"; end SKIP; }; }
closeTextEdit() { kill "$TEXTEDIT" 2>/dev/null; }

isLocked && byHand "$PW"
isLocked && { OUT="still locked from the case before"; BEFORE=?; end SKIP; }
security find-generic-password -s unlock-proof login.keychain-db >/dev/null 2>&1 ||
  security add-generic-password -a proof -s unlock-proof -w kept -A login.keychain-db
BEFORE=$(failures)

case $CASE in
plain) lock; unlock "$PW"; expect outcome=unlocked ;;
field-hidden)
  lock; now | grep -q AXSecureTextField && { OUT="the field already showed"; end SKIP; }
  unlock "$PW"; expect outcome=unlocked ;;
display-asleep) lock; pmset displaysleepnow; sleep 5; unlock "$PW"; expect outcome=unlocked ;;
question-mark | help-open)
  # The "?" the owner's Mac showed on 23 Dec.
  sudo -n dscl . -create "/Users/$USER" hint "made up"
  sudo -n defaults write /Library/Preferences/com.apple.loginwindow RetriesUntilHint -int 1
  lock; byHand wrong; $P key 56; sleep 1
  now | grep -q "help=true" || { OUT="no ? on this lock screen: $(now)"; end SKIP; }
  if [ "$CASE" = question-mark ]; then unlock "$PW"; expect outcome=unlocked; fi
  $P help >/dev/null; sleep 1; AT=$(failures); unlock "$PW"
  # Either it found the field and unlocked, or it left everything alone.
  case "$OUT" in *outcome=unlocked*) expect outcome=unlocked ;; *outcome=refused*) [ "$(failures)" = "$AT" ] && end PASS ;; esac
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
  lock; unlock "not the password"
  [ "$(failures)" -le $((${BEFORE:-0} + 1)) ] || end FAIL
  expect outcome=still-locked ;;
half-typed)
  lock; $P key 56; sleep 1; $P type xy; unlock "$PW"
  now | grep -q "length=2" || { OUT="$OUT, his words changed: $(now)"; end FAIL; }
  $P key 51; $P key 51; expect why=no-empty-password-field ;;
by-hand-halfway)
  # Unlocked at the keyboard while Face ID waits, an empty document in front: nothing may land in it.
  : > empty.txt; open -a TextEdit empty.txt; sleep 2; TEXTEDIT=$(pgrep -nx TextEdit); lock
  printf '%s\n' "$PW" | $P unlock 9 > halfway.log & sleep 5; byHand "$PW"; wait; OUT=$(cat halfway.log); sleep 1
  now | grep -q "TextEdit.*length=0" || { OUT="$OUT, in front: $(now)"; closeTextEdit; end FAIL; }
  closeTextEdit; expect why=not-locked ;;
not-locked) unlock "$PW"; expect why=not-locked ;;
verify)
  # Whether macOS can check a password outside the lock screen, and what a wrong one costs.
  A=$(printf '%s\n' "$PW" | $P verify); N1=$(failures); B=$(echo wrong | $P verify); N2=$(failures)
  C=$(echo wrong | $P verify); N3=$(failures); D=$(echo other | $P verify); N4=$(failures)
  OUT="right [$A] $N1, wrong [$B] $N2, the same again [$C] $N3, another [$D] $N4"
  case "$A" in *right*) end PASS ;; *) end FAIL ;; esac ;;
wrong-twice)
  # What repeats cost at the lock screen. The phone never does this: it forgets a password that failed.
  lock; unlock wrong; N1=$(failures); unlock wrong; N2=$(failures); unlock "$PW"
  OUT="$OUT, once $N1, the same again $N2"; expect outcome=unlocked ;;
*) echo "unknown case $CASE"; exit 2 ;;
esac
