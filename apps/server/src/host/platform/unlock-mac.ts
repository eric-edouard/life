// The old Unlock from iPhone (Life 0.15 to 0.18: a lock-screen plug-in, its root helper, a sudoers rule and a place in the
// lock screen's right) and everything that still takes it off a Mac: finding it, his one admin prompt that removes it,
// and the watcher's check. Unlock itself is paused (plan/2026-12-23-unlock-options.md, sections 6 and 7). macOS only.

import { existsSync } from "node:fs";
import { join } from "node:path";

import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { exec } from "../../core/proc";
import { pushIdOf } from "../../core/push-id";
import type { BrokenSetup } from "../../memory/owner-requests/fix-owner-requests";
import { notifyPhone } from "../../phone-push/voice-server-push";

/** Why nothing unlocks his Mac now: what replaces the old Unlock takes this away, there is no switch for it. */
export const UNLOCK_PAUSED = "Unlock is paused. Life is making it safer.";

export const UNLOCK_HELPER = "/Library/PrivilegedHelperTools/app.life.unlock";
const UNLOCK_DIR = "/var/db/LifeUnlock";
const BUNDLE = "/Library/Security/SecurityAgentPlugins/LifeUnlock.bundle";
const RULE_FILE = "/etc/sudoers.d/life-unlock";
/** Everything an old install put on this Mac's disk, and `REMOVE_SCRIPT` deletes. */
export const UNLOCK_FILES = [
  BUNDLE,
  UNLOCK_DIR,
  RULE_FILE,
  UNLOCK_HELPER,
] as const;
const RULE = "app.life.unlock";
const RIGHT = "system.login.screensaver";

/** What the script says when a right it wrote wrong would not go back: the lock screen is then in an unknown state. */
export const NOT_PUT_BACK = "could not be put back as it was";

/**
 * The root script his one admin prompt runs (`/bin/sh`), needing nothing of Life's app or the installed helper. Whatever
 * is in the lock screen's right, a right made of rules is left with Apple's password rule present, ours gone and one rule
 * allowing being enough beside others; it is read back whole before any file goes, because our rule without its plug-in
 * lets an empty password in. A right that reads back wrong is put back, that is read back too, and nothing is deleted.
 */
export const REMOVE_SCRIPT = String.raw`set -eu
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
        echo "the lock screen's right ${NOT_PUT_BACK}: nothing deleted" >&2
      fi
      exit 1
    fi
  fi
fi
/usr/bin/security authorizationdb remove "$RULE" 2>/dev/null || true
/bin/rm -rf /Library/Security/SecurityAgentPlugins/LifeUnlock.bundle /var/db/LifeUnlock
/bin/rm -f /etc/sudoers.d/life-unlock /Library/PrivilegedHelperTools/app.life.unlock
`;

const run = (cmd: string[], stdin?: string, timeout = 20_000) =>
  exec(cmd, { timeout, ...(stdin === undefined ? {} : { stdin }) });

/** His admin prompt waits for him to type his password. */
const ADMIN_PROMPT_MS = 300_000;

/** An AppleScript string literal (pure). */
const appleScriptStringOf = (text: string) =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/**
 * What his admin prompt's run means (pure): done, or not; whether he declined it (osascript's "User canceled.
 * (-128)"), and whether the lock screen's right was left changed.
 */
export const adminOutcomeOf = (r: { code: number; stderr: string }) => ({
  done: r.code === 0,
  isDeclined: r.code !== 0 && r.stderr.includes("(-128)"),
  isNotPutBack: r.code !== 0 && r.stderr.includes(NOT_PUT_BACK),
});

const asAdmin = (script: string, prompt: string) =>
  run(
    [
      "osascript",
      "-e",
      `do shell script ${appleScriptStringOf(script)} with administrator privileges with prompt ${appleScriptStringOf(prompt)}`,
    ],
    undefined,
    ADMIN_PROMPT_MS
  ).then(adminOutcomeOf);

/** Whether the screen is locked now (`CGSSessionScreenIsLocked`, readable without root). */
export const isLockedOf = (ioreg: string | null) =>
  ioreg !== null && /CGSSessionScreenIsLocked["\s=]*(Yes|true|1)/.test(ioreg);

/** Whether our rule is in the lock screen's right (pure, from `security authorizationdb read`'s plist). */
export const hasOurRuleOf = (right: string | null) =>
  right !== null && right.includes(`<string>${RULE}</string>`);

/** Whether the screen is locked now, or null when `ioreg` can't be read (never taken for unlocked). */
export const readIsLocked = async () => {
  const r = await run(["/usr/sbin/ioreg", "-n", "Root", "-d1"]);
  return r.code === 0 ? isLockedOf(r.stdout) : null;
};

/** An authorization right or rule as `security` prints it; null when it can't be read. */
const readAuthorization = (name: string) =>
  run(["/usr/bin/security", "authorizationdb", "read", name]).then((r) =>
    r.code === 0 ? r.stdout : null
  );

/**
 * Whether anything of ours is on this Mac to take off: our rule, or a file an install, a repair or a removal that
 * stopped halfway left without it.
 */
export const hasUnlockToRemove = (
  hasRule: boolean,
  files: readonly string[] = UNLOCK_FILES
) => hasRule || files.some((file) => existsSync(file));

/** Broken setup's ref of the one urgent alert: the lock screen may let an empty password in. */
export const OLD_UNLOCK_REF = "fix:broken/old-unlock";

/** What the check keeps: written by the watcher and by his removal, read by the fix asks and Settings. */
interface Kept {
  /** A removal left the lock screen's right changed: only a removal that ends well clears it. */
  isNotPutBack: boolean;
  /** His phone took the notification; cleared with the danger. */
  isTold: boolean;
  isUnsafe: boolean;
}

const STATE = () => join(LIFE_STATE_DIR, "watch", "old-unlock.json");
const readKept = (at: string): Kept =>
  readJson<Kept>(at) ?? {
    isNotPutBack: false,
    isTold: false,
    isUnsafe: false,
  };

/** The urgent alert as broken setup, first in what needs him; nothing while the lock screen is safe. */
export const readOldUnlockAlert = (at = STATE()): BrokenSetup[] =>
  readKept(at).isUnsafe
    ? [
        {
          line: "A part of the old Unlock is still on it.",
          ref: OLD_UNLOCK_REF,
          title: "Your computer could open without a password",
        },
      ]
    : [];

/** What the check reads and does: injectable for tests. */
export interface OldUnlockHost {
  exists: (path: string) => boolean;
  push: () => Promise<boolean>;
  readAuthorization: (name: string) => Promise<string | null>;
  repair: () => Promise<unknown>;
}

const local: OldUnlockHost = {
  exists: existsSync,
  push: () =>
    notifyPhone({
      kind: "requestForOwner.new",
      level: "active",
      pushId: pushIdOf(OLD_UNLOCK_REF),
    }),
  readAuthorization,
  // The helper already installed there, through its own sudoers line; it acts only on a dangerous state.
  repair: () => run(["sudo", "-n", UNLOCK_HELPER, "repair"]),
};

/**
 * The watcher's check, every minute whatever the setting says. Our rule in the lock screen's right is first handed to
 * the installed helper, which takes it out when the plug-in is gone or broken. Our rule still there without its plug-in,
 * helper or definition is urgent: he is told at once, and again only after it was safe. A right that can't be read
 * changes nothing.
 */
export async function checkOldUnlock(
  host = local,
  at = STATE(),
  change: Partial<Pick<Kept, "isNotPutBack">> = {}
) {
  const before = { ...readKept(at), ...change };
  let right = await host.readAuthorization(RIGHT);
  if (right !== null && hasOurRuleOf(right) && host.exists(UNLOCK_HELPER)) {
    await host.repair();
    right = await host.readAuthorization(RIGHT);
  }
  const isRuleAlone =
    right === null
      ? undefined
      : hasOurRuleOf(right) &&
        (!host.exists(BUNDLE) ||
          !host.exists(UNLOCK_HELPER) ||
          (await host.readAuthorization(RULE)) === null);
  const isUnsafe =
    before.isNotPutBack || (isRuleAlone ?? before.isUnsafe) === true;
  const kept: Kept = {
    isNotPutBack: before.isNotPutBack,
    isTold: isUnsafe && before.isTold,
    isUnsafe,
  };
  // Written first: the phone reads the words by the push's id.
  writeJson(at, kept);
  // No phone takes it (none paired yet): not sent, so the next minute tries again.
  if (isUnsafe && !kept.isTold && (await host.push())) {
    writeJson(at, { ...kept, isTold: true });
  }
}

/** What Settings reads of this Mac: our rule, locked now, and whether the lock screen may open without a password. */
export async function readUnlock() {
  const [right, isLocked] = await Promise.all([
    readAuthorization(RIGHT),
    readIsLocked(),
  ]);
  return {
    hasRule: hasOurRuleOf(right),
    isLocked: isLocked === true,
    isUnsafe: readKept(STATE()).isUnsafe,
  };
}

/** His Mac step: one admin prompt takes the old Unlock off, then the check reads what is left. */
export async function removeUnlock(
  prompt = asAdmin,
  host = local,
  at = STATE()
) {
  const outcome = await prompt(
    REMOVE_SCRIPT,
    "Life will stop your iPhone from unlocking this Mac."
  );
  // A declined or failed prompt that changed nothing keeps what was known.
  const change = outcome.done
    ? { isNotPutBack: false }
    : outcome.isNotPutBack
      ? { isNotPutBack: true }
      : {};
  await checkOldUnlock(host, at, change);
  return outcome;
}
