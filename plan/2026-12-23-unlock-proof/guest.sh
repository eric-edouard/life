#!/bin/bash
# One lock-screen case inside the VM, as its user in its own desktop session: `guest.sh <ax|keys> <case>`. Prints one
# line: PASS, FAIL, SKIP (the case couldn't be set up, so it proves nothing), and the counts.
# Every password here is made up and lives only in the VM.
cd "$(dirname "$0")" || exit 1
[ "$(sysctl -n kern.hv_vmm_present)" = 1 ] || { echo "a VM only"; exit 2; }
export LC_ALL=en_US.UTF-8
WAY=$1 CASE=$2
# Made up here, and never printed: six random letters first, so a log can be searched for its start as well.
[ -f made-up ] || printf '%s-Kestrel-%s' "$(head -c 4096 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z' | cut -c 1-6)" "$RANDOM" > made-up
MADE_UP=$(cat made-up)
PW=$(cat password 2>/dev/null)
P=./probe
now() { $P state; }
isLocked() { now | grep -q "locked=true"; }
failures() { N=$(dscl . -readpl "/Users/$USER" accountPolicyData failedLoginCount 2>/dev/null | awk '{print $NF}'); echo "${N:-0}"; }
field() { now | grep -o "$1=[^ ]*" | cut -d= -f2; }
end() { shot end; echo "$1 $WAY $CASE | $OUT | failures $BEFORE>$(failures) | keychain ${CHAIN:-not read}"; exit; }
# What the screen showed, when it can be taken: only this machine's own.
shot() { perl -e 'alarm 10; exec @ARGV' screencapture -x -t jpg "shots/$WAY-$CASE-$1.jpg" 2>/dev/null; }
# An unlock counts only with the login keychain open after it.
expect() {
  case "$OUT" in *"$1"*) ;; *) end FAIL ;; esac
  if [ "$1" = outcome=unlocked ] && [ "$CHAIN" != open ]; then end FAIL; fi
  end PASS
}
# A person's key press wakes a sleeping display, a posted one doesn't: `caffeinate -u` does that part, until the field
# is on screen. The display can go off again right as it is woken.
wake() { for _ in 1 2 3 4 5; do caffeinate -u -t 1; $P key 56; sleep 1; [ "$(field shown)" = true ] && return; done; return 1; }
byHand() { wake; $P type "$1"; $P key 36; sleep 3; }
unlock() { OUT=$(printf '%s\n' "$1" | $P unlock "$WAY"); CHAIN=$($P keychain); }
# A new login keychain for a password: `security set-keychain-password` refuses the right old one here. `security` can
# report an error and have done it all the same, so only the keychain's own state says whether the password opens it.
newKeychain() {
  security delete-keychain login.keychain-db; security create-keychain -p "$1" login.keychain-db
  security set-keychain-settings login.keychain-db; security login-keychain -s login.keychain-db
  security default-keychain -s login.keychain-db; security list-keychains -d user -s login.keychain-db
  security lock-keychain login.keychain-db; security unlock-keychain -p "$1" login.keychain-db
  [ "$($P keychain)" = open ]
}
setPassword() { dscl . -passwd "/Users/$USER" "$PW" "$1" && printf '%s' "$1" > password && PW=$1 && newKeychain "$1" >/dev/null 2>&1; }
# Locks the login keychain too: macOS leaves it open behind a locked screen, so "open" after would prove nothing.
lock() {
  $P lock; sleep 4; isLocked || { OUT="did not lock"; end SKIP; }
  security lock-keychain login.keychain-db; CHAIN=$($P keychain)
  [ "$CHAIN" = LOCKED ] || { OUT="the login keychain did not lock"; end SKIP; }
  shot locked
}
textEdit() { : > empty.txt; open -a TextEdit empty.txt; sleep 2; TEXTEDIT=$(pgrep -nx TextEdit); }
closeTextEdit() { kill "$TEXTEDIT" 2>/dev/null; }
# Fills, then holds for $1 seconds before submitting. The case acts in between.
fillAndHold() {
  # The display stays on, so that only the helper's own clear can have emptied the field when Return is pressed.
  caffeinate -d -u -t "$1" >/dev/null 2>&1 &
  printf '%s\n' "$PW" | $P unlock "$WAY" "$1" > midway.log & HELPER=$!
  for _ in {1..40}; do grep -q filled midway.log 2>/dev/null && return; sleep 0.5; done
  OUT="never filled: $(cat midway.log)"; end FAIL
}
# Somebody walks up and presses Return: still locked, and no try counted, so nothing was left in the field.
returnFindsNothing() {
  [ "$(field shown)" = true ] || { OUT="$OUT, the field was gone, so Return proves nothing"; end SKIP; }
  AT=$(failures); $P key 36; sleep 5
  isLocked || { OUT="$OUT, and Return then unlocked it"; end FAIL; }
  [ "$(failures)" = "$AT" ] || { OUT="$OUT, and Return then counted a try"; end FAIL; }
}

mkdir -p shots
isLocked && byHand "$PW"
# `other-focus` leaves the focus on a button: the display going off puts it back on an empty field.
isLocked && { pmset displaysleepnow; sleep 3; byHand "$PW"; }
isLocked && { OUT="still locked from the case before"; BEFORE='?'; end SKIP; }
[ "$CASE" = prepare ] || [ "$PW" = "$MADE_UP" ] || setPassword "$MADE_UP"
rm -f midway.log
BEFORE=$(failures)

case $CASE in
prepare)
  # The gate: this machine locks, asks for a password, and the right one typed at its keyboard opens it and the keychain.
  # Each part says its name first, so one that hangs is named too.
  echo "gate: password"
  # A new password and a new login keychain for it, as root: sudo logs the words below, not the password.
  # The stock image's user is admin, admin, and can't be given a new password without the old one.
  OLD=""; dscl . -authonly "$USER" admin 2>/dev/null && OLD=admin
  sudo -n sh -c 'dscl . -passwd "/Users/$0" ${1:+"$1"} "$(cat made-up)"' "$USER" "$OLD"; cp made-up password; PW=$MADE_UP
  dscl . -authonly "$USER" "$PW" || { OUT="the password did not change"; end FAIL; }
  echo "gate: keychain"; newKeychain "$PW" || { OUT="no new login keychain"; end FAIL; }
  CHAIN=open
  echo "gate: ask for the password at once"; sysadminctl -screenLock immediate -password "$PW"; sysadminctl -screenLock status
  echo "gate: lock"; lock; wake; shot field; now
  now | grep -q "shown=true" || { OUT="locked, but no password field: $(now)"; end FAIL; }
  # An empty Return must count nothing, or the cases that end midway can't tell.
  echo "gate: Return, then the password, at the keyboard"; $P key 36; sleep 5
  isLocked || { OUT="Return alone opened it"; end FAIL; }
  OUT="locked, a password field, an empty Return counted $(($(failures) - BEFORE))"
  byHand "$PW"; CHAIN=$($P keychain)
  isLocked && { OUT="$OUT, but the right password typed at the keyboard did not open it: $(now)"; end FAIL; }
  OUT="$OUT, opened by typing the password"; end PASS ;;
plain) lock; unlock "$PW"; expect outcome=unlocked ;;
field-hidden)
  # The screen saver, as on a Mac left alone: it locks, and shows no field until something wakes it.
  open -a ScreenSaverEngine; sleep 4; isLocked || { OUT="the screen saver did not lock"; end SKIP; }
  security lock-keychain login.keychain-db; CHAIN=$($P keychain)
  [ "$CHAIN" = LOCKED ] || { OUT="the login keychain did not lock"; end SKIP; }
  shot locked
  [ "$(field shown)" = false ] || { OUT="the field shows from the start here"; end SKIP; }
  unlock "$PW"; expect outcome=unlocked ;;
display-asleep)
  lock; pmset displaysleepnow; sleep 5
  [ "$(field asleep)" = true ] || { OUT="the display did not sleep"; end SKIP; }
  unlock "$PW"; expect outcome=unlocked ;;
question-mark | help-open)
  # The "?" the owner's Mac showed on 23 Dec. `other-focus` stands in if no image shows it.
  sudo -n dscl . -create "/Users/$USER" hint "made up"
  sudo -n defaults write /Library/Preferences/com.apple.loginwindow RetriesUntilHint -int 1
  lock; byHand wrong; wake
  now | grep -q "help=true" || { OUT="no ? on this lock screen: $(now)"; end SKIP; }
  if [ "$CASE" = question-mark ]; then unlock "$PW"; expect outcome=unlocked; fi
  WERE=$(field elements); PRESSED=$($P help); sleep 2; ARE=$(field elements)
  [ "$PRESSED" = 0 ] && [ "$ARE" != "$WERE" ] || { OUT="pressing ? gave $PRESSED, elements $WERE>$ARE"; end SKIP; }
  AT=$(failures); unlock "$PW"
  # Either it found the field and unlocked, or it left everything alone.
  case "$OUT" in *outcome=unlocked*) expect outcome=unlocked ;; *outcome=refused*) [ "$(failures)" = "$AT" ] && end PASS ;; esac
  end FAIL ;;
other-focus)
  # Something else on the lock screen has the focus, as "?" had: never pressed, nothing submitted.
  defaults write -g AppleKeyboardUIMode -int 3
  lock; wake; $P key 48; sleep 1
  now | grep -q "loginwindow role=AXButton" || { OUT="the focus is not on a button: $(now)"; end SKIP; }
  unlock "$PW"
  case "$OUT" in *outcome=unlocked*) expect outcome=unlocked ;; *why=no-field*) [ "$(failures)" = "$BEFORE" ] && end PASS ;; esac
  end FAIL ;;
accents)
  setPassword "Épreuve ñ ß 42€ é œ $MADE_UP" || { OUT="password not changed"; end SKIP; }
  lock; unlock "$PW"; expect outcome=unlocked ;;
azerty)
  [ "$($P layout com.apple.keylayout.French)" = 0 ] || { OUT="no AZERTY"; end SKIP; }
  lock; [ "$(field layout)" = com.apple.keylayout.French ] || { OUT="layout $(field layout)"; end SKIP; }
  unlock "$PW"; $P layout com.apple.keylayout.US >/dev/null; expect outcome=unlocked ;;
caps-lock)
  lock; $P caps on >/dev/null; [ "$(field caps)" = true ] || { OUT="Caps Lock is not on"; end SKIP; }
  unlock "$PW"; $P caps off >/dev/null; expect outcome=unlocked ;;
long)
  setPassword "$(printf 'Long-pass-%.0s' {1..11})$MADE_UP" || { OUT="password not changed"; end SKIP; }
  lock; unlock "$PW"; expect outcome=unlocked ;;
wrong)
  # Proves a submit happened, and that the count is what tells a wrong password from a slow unlock.
  lock; unlock "not the password"
  [ "$(failures)" -eq $((BEFORE + 1)) ] || { OUT="$OUT, the count did not rise by one"; end FAIL; }
  expect outcome=wrong ;;
half-typed)
  lock; wake; $P type xy
  [ "$(field length)" = 2 ] || { OUT="nothing is half typed: $(now)"; end SKIP; }
  unlock "$PW"; expect outcome=unlocked ;;
ended-midway)
  lock; fillAndHold 20; kill -TERM "$HELPER"; wait "$HELPER" 2>/dev/null; OUT=$(tail -1 midway.log)
  # A written value can be proven cleared; keys give no receipt, so there only Return tells.
  case "$WAY $OUT" in ax*cleared=true* | keys*) ;; *) end FAIL ;; esac
  returnFindsNothing; expect why=ended ;;
stuck)
  # Stalled after filling: its own limit ends it, cleared, 30 seconds after the password came.
  lock; fillAndHold 100; T=$SECONDS; wait "$HELPER"; TOOK=$((SECONDS - T)); OUT="$(tail -1 midway.log) after $TOOK s"
  [ "$TOOK" -le 34 ] || end FAIL
  returnFindsNothing; expect why=time-limit ;;
stdin-closed)
  # How the server ends a try before the password is sent.
  lock; OUT=$($P unlock "$WAY" < /dev/null); returnFindsNothing; expect why=ended ;;
log)
  # Everything macOS logs around one right and one wrong try, at every level. What is looked for sits in a file: a
  # command line would be logged too.
  sudo -n log config --mode "level:debug,persist:debug"
  START=$(date '+%Y-%m-%d %H:%M:%S'); lock; unlock "${PW:0:6}-Wrong"; TRIES=$OUT; unlock "$PW"; TRIES="$TRIES; $OUT"; sleep 3
  printf '%s\n' "${PW:0:6}" "$PW" > needles
  sudo -n log show --start "$START" --info --debug --style compact > all.log 2>/dev/null
  sudo -n log config --reset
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
  textEdit; lock
  { sleep 14; printf '%s\n' "$PW"; } | $P unlock "$WAY" > halfway.log & sleep 5; byHand "$PW"; wait; OUT=$(cat halfway.log)
  sleep 1; now | grep -q "TextEdit.*length=0" || { OUT="$OUT, in front: $(now)"; closeTextEdit; end FAIL; }
  closeTextEdit; expect why=not-locked ;;
by-hand-filled)
  # Return pressed at the keyboard between fill and submit. It must unlock, which also proves the cases that end midway:
  # the filled field really held the password. Then nothing more is sent, and the document in front stays empty.
  textEdit; lock; fillAndHold 10; $P key 36; wait "$HELPER"; OUT=$(tail -1 midway.log); CHAIN=$($P keychain)
  isLocked && { OUT="$OUT, Return on the filled field left it locked"; closeTextEdit; end FAIL; }
  sleep 1; now | grep -q "TextEdit.*length=0" || { OUT="$OUT, in front: $(now)"; closeTextEdit; end FAIL; }
  closeTextEdit; expect why=not-locked ;;
not-locked) unlock "$PW"; expect why=not-locked ;;
waiting)
  # Too many wrong tries by hand: is there a wait, and does the helper name it?
  lock; for n in 1 2 3 4 5 6; do byHand "wrong $n"; done; caffeinate -u -t 2
  now | grep -q "disabled=true" || { OUT="no wait after six: $(now)"; end SKIP; }
  unlock "$PW"; expect why=field-disabled ;;
other-user)
  # Last of all: it leaves the VM at the login window.
  $P login-window; sleep 5; now | grep -q "screen=otherUser" || { OUT="did not switch: $(now)"; end SKIP; }
  unlock "$PW"; expect why=other-user ;;
*) echo "unknown case $CASE"; exit 2 ;;
esac
