#!/bin/bash
# The root script the one admin prompt would run to take the 21 Dec install off, needing nothing of Life's app or its
# helper. The lock screen's right is left as our installer required it and read back whole first; only then do the files
# go: our rule without its plug-in lets an empty password in. A right that reads back wrong is put back as it was, and
# nothing is deleted. `set -e` stops at the first doubt.
set -eu
RIGHT=system.login.screensaver
RULE=app.life.unlock
DIR="$(/usr/bin/mktemp -d /private/tmp/life-unlock.XXXXXX)"
trap '/bin/rm -rf "$DIR"' EXIT
NOW="$DIR/right.plist"
buddy() { /usr/libexec/PlistBuddy -c "$1" "$NOW"; }
readRight() { /usr/bin/security authorizationdb read "$RIGHT" > "$NOW" 2>/dev/null; }
hasOurs() { /usr/bin/grep -q "<string>$RULE</string>" "$NOW"; }

APPLE=use-login-window-ui
BEFORE="$DIR/before.plist"
writeRight() { /usr/bin/security authorizationdb write "$RIGHT" < "$1"; }
# The whole right in one canonical form, but for the two dates macOS keeps itself.
whole() {
  /bin/cp "$1" "$DIR/whole"
  /usr/libexec/PlistBuddy -c "Delete :created" "$DIR/whole" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Delete :modified" "$DIR/whole" 2>/dev/null || true
  /usr/bin/plutil -convert xml1 -o - "$DIR/whole"
}

readRight
/bin/cp "$NOW" "$BEFORE"
ours=no
if hasOurs; then ours=yes; fi
# macOS 27.3 drops a rule from the right when its definition is removed, and leaves the `k-of-n` our install added: that
# one goes too, over a single rule.
if [ $ours = yes ] || { [ "$(buddy "Print :k-of-n" 2>/dev/null)" = 1 ] && ! buddy "Print :rule:1" >/dev/null 2>&1; }; then
  i=0
  apple=no
  while rule="$(buddy "Print :rule:$i" 2>/dev/null)"; do
    if [ "$rule" = "$RULE" ]; then buddy "Delete :rule:$i"; continue; fi
    if [ "$rule" = "$APPLE" ]; then apple=yes; fi
    i=$((i + 1))
  done
  # Our installer required Apple's password rule, and one rule allowing being enough beside others.
  if [ $ours = yes ] && [ $apple = no ]; then
    buddy "Add :rule:0 string $APPLE"
    i=$((i + 1))
  fi
  # Never write a right with no rule left: that would not ask for the password.
  buddy "Print :rule:0" >/dev/null
  buddy "Delete :k-of-n" 2>/dev/null || true
  if [ "$i" -gt 1 ]; then buddy "Add :k-of-n integer 1"; fi
  whole "$NOW" > "$DIR/wanted"
  writeRight "$NOW" || true
  if ! { readRight && whole "$NOW" | /usr/bin/cmp -s - "$DIR/wanted"; }; then
    writeRight "$BEFORE" || true
    echo "the lock screen's right did not read back as written: put back as it was, nothing deleted" >&2
    exit 1
  fi
fi
/usr/bin/security authorizationdb remove "$RULE" 2>/dev/null || true
/bin/rm -rf /Library/Security/SecurityAgentPlugins/LifeUnlock.bundle /var/db/LifeUnlock
/bin/rm -f /etc/sudoers.d/life-unlock /Library/PrivilegedHelperTools/app.life.unlock
