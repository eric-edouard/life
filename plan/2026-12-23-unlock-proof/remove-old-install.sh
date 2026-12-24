#!/bin/bash
# The product's REMOVE_SCRIPT (apps/server/src/host/platform/unlock-mac.ts), written out for the VM cases.
set -eu
RIGHT=system.login.screensaver
RULE=app.life.unlock
APPLE=use-login-window-ui
DIR="$(/usr/bin/mktemp -d /private/tmp/life-unlock.XXXXXX)"
trap '/bin/rm -rf "$DIR"' EXIT
NOW="$DIR/right.plist"
BEFORE="$DIR/before.plist"
buddy() { /usr/libexec/PlistBuddy -c "$1" "$NOW"; }
readRight() { /usr/bin/security authorizationdb read "$RIGHT" > "$NOW" 2>/dev/null; }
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
# Read into a variable first: a class that can't be read stops the script.
CLASS="$(buddy "Print :class")"
others=no
if [ "$CLASS" = rule ]; then
  buddy "Print :rule" >/dev/null 2>&1 || buddy "Add :rule array"
  left=0
  apple=no
  while rule="$(buddy "Print :rule:$left" 2>/dev/null)"; do
    if [ "$rule" = "$RULE" ]; then buddy "Delete :rule:$left"; continue; fi
    if [ "$rule" = "$APPLE" ]; then apple=yes; else others=yes; fi
    left=$((left + 1))
  done
  # With no rule left the lock screen would not ask for the password.
  if [ "$left" -eq 0 ]; then
    buddy "Add :rule:0 string $APPLE"
    apple=yes
  fi
  if [ "$left" -le 1 ]; then buddy "Delete :k-of-n" 2>/dev/null || true; fi
  # Quiet only where Apple's password rule alone is known to be enough.
  if [ $apple = yes ] && [ "$(buddy "Print :k-of-n" 2>/dev/null)" = 1 ]; then others=no; fi
  whole "$NOW" > "$DIR/wanted"
  whole "$BEFORE" > "$DIR/had"
  if ! /usr/bin/cmp -s "$DIR/had" "$DIR/wanted"; then
    writeRight "$NOW" || true
    if ! { readRight && whole "$NOW" | /usr/bin/cmp -s - "$DIR/wanted"; }; then
      writeRight "$BEFORE" || true
      if readRight && whole "$NOW" | /usr/bin/cmp -s - "$DIR/had"; then
        echo "the lock screen's right did not read back as written: put back as it was, nothing deleted" >&2
      else
        echo "the lock screen's right could not be put back as it was: nothing deleted" >&2
      fi
      exit 1
    fi
  fi
fi
/usr/bin/security authorizationdb remove "$RULE" 2>/dev/null || true
/bin/rm -rf /Library/Security/SecurityAgentPlugins/LifeUnlock.bundle /var/db/LifeUnlock
/bin/rm -f /etc/sudoers.d/life-unlock /Library/PrivilegedHelperTools/app.life.unlock
if [ $others = yes ]; then echo "Another app’s or your organization’s lock screen rules were left as they were."; fi
