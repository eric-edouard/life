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
if [ "$(buddy "Print :class")" = rule ]; then
  buddy "Print :rule" >/dev/null 2>&1 || buddy "Add :rule array"
  i=0
  apple=no
  while rule="$(buddy "Print :rule:$i" 2>/dev/null)"; do
    if [ "$rule" = "$RULE" ]; then buddy "Delete :rule:$i"; continue; fi
    if [ "$rule" = "$APPLE" ]; then apple=yes; fi
    i=$((i + 1))
  done
  # Without Apple's password rule, or with none left, the lock screen would not ask for the password.
  if [ $apple = no ]; then
    buddy "Add :rule:0 string $APPLE"
    i=$((i + 1))
  fi
  buddy "Delete :k-of-n" 2>/dev/null || true
  if [ "$i" -gt 1 ]; then buddy "Add :k-of-n integer 1"; fi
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
