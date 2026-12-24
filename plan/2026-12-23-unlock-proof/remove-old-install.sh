#!/bin/bash
# The root script the one admin prompt would run to take the 21 Dec install off, needing nothing of Life's app or its
# helper. Our rule leaves the lock screen's right first and is read back gone; only then do the files go: our rule
# without its plug-in lets an empty password in. `set -e` stops at the first doubt, before anything is deleted.
set -eu
RIGHT=system.login.screensaver
RULE=app.life.unlock
DIR="$(/usr/bin/mktemp -d /private/tmp/life-unlock.XXXXXX)"
trap '/bin/rm -rf "$DIR"' EXIT
NOW="$DIR/right.plist"
buddy() { /usr/libexec/PlistBuddy -c "$1" "$NOW"; }
readRight() { /usr/bin/security authorizationdb read "$RIGHT" > "$NOW" 2>/dev/null; }
hasOurs() { /usr/bin/grep -q "<string>$RULE</string>" "$NOW"; }

readRight
# macOS 27.3 drops a rule from the right when its definition is removed, and leaves the `k-of-n` our install added: that
# one goes too, over a single rule.
if hasOurs || { [ "$(buddy "Print :k-of-n" 2>/dev/null)" = 1 ] && ! buddy "Print :rule:1" >/dev/null 2>&1; }; then
  i=0
  while rule="$(buddy "Print :rule:$i" 2>/dev/null)"; do
    if [ "$rule" = "$RULE" ]; then buddy "Delete :rule:$i"; else i=$((i + 1)); fi
  done
  # Never write a right with no rule left: that would not ask for the password.
  buddy "Print :rule:0" >/dev/null
  if [ "$i" -le 1 ]; then buddy "Delete :k-of-n" 2>/dev/null || true; fi
  /usr/bin/security authorizationdb write "$RIGHT" < "$NOW"
  readRight
  if hasOurs; then
    echo "our rule is still in the lock screen" >&2
    exit 1
  fi
fi
/usr/bin/security authorizationdb remove "$RULE" 2>/dev/null || true
/bin/rm -rf /Library/Security/SecurityAgentPlugins/LifeUnlock.bundle /var/db/LifeUnlock
/bin/rm -f /etc/sudoers.d/life-unlock /Library/PrivilegedHelperTools/app.life.unlock
