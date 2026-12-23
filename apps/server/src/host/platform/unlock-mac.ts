// Unlock from iPhone (plan/2026-12-21-your-host-and-your-data.md, Part 4; his yes of 21 Dec 2026, "remote unlock, yes"):
// Face ID on his phone signs this Mac's fresh challenge with a Secure Enclave key, and Life's lock-screen plug-in checks
// it. Security rests on that key and the root-owned trust file alone: an agent runs as him and can forge Life's state or
// calls, so nothing here is the boundary. One admin prompt installs a root helper, the plug-in and a sudoers rule for
// exactly three verbs (`challenge`, `grant`, `repair`); a second removes them. macOS only.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { permissionsHelperPath } from "../../core/platform";
import { exec } from "../../core/proc";
import { notDone } from "../../core/refused";

/**
 * Why nothing here installs, challenges or grants now (23 Dec 2026): on a real Mac the unlock never finished, and may
 * leave his keychain locked. Only `repairUnlockIfNeeded` and `removeUnlock` still act. What replaces it, or its
 * deletion, takes this away: there is no switch for it.
 */
export const UNLOCK_PAUSED = "Unlock is paused. Life is making it safer.";
const refusePaused = (): void => {
  throw notDone(UNLOCK_PAUSED);
};

export const UNLOCK_HELPER = "/Library/PrivilegedHelperTools/app.life.unlock";
const UNLOCK_DIR = "/var/db/LifeUnlock";
const TRUSTED_KEY = `${UNLOCK_DIR}/trusted.pub`;
const BUNDLE = "/Library/Security/SecurityAgentPlugins/LifeUnlock.bundle";
const RULE_FILE = "/etc/sudoers.d/life-unlock";
const RULE = "app.life.unlock";
const RIGHT = "system.login.screensaver";
/** The helper's verbs his user may run through sudo, listed literally. */
const SUDO_VERBS = ["challenge", "grant", "repair"] as const;

/** A P-256 public key as the phone sends it: 65 bytes, uncompressed (`04`), in hex (pure); else null. */
export const publicKeyOf = (hex: string) =>
  /^04[0-9a-f]{128}$/.test(hex) ? hex : null;

/** A key's short code, the same on his phone and in macOS' password prompt (pure): "4821-77". */
export const shortCodeOf = (keyHex: string) => {
  const n =
    Number.parseInt(sha256Hex(Buffer.from(keyHex, "hex")).slice(0, 8), 16) %
    1_000_000;
  const digits = String(n).padStart(6, "0");
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
};

/** The sudoers rule: the helper's three verbs, each literal, no wildcard, for one user (pure). */
export const unlockSudoersOf = (user: string) => {
  if (!/^[a-z_][A-Za-z0-9_.-]*$/.test(user)) {
    throw notDone(`"${user}" is not a user name sudoers can take.`);
  }
  const lines = SUDO_VERBS.map(
    (verb) => `${user} ALL=(root) NOPASSWD: ${UNLOCK_HELPER} ${verb}`
  ).join("\n");
  return `${lines}\n`;
};

const ruleDefinition = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>class</key><string>evaluate-mechanisms</string><key>comment</key><string>Life: unlock from his iPhone</string><key>mechanisms</key><array><string>LifeUnlock:allow,privileged</string></array><key>shared</key><true/><key>tries</key><integer>1</integer></dict></plist>`;

/**
 * The root script his admin prompt runs to turn it on (pure): the helper, then the plug-in, then its key and his uid,
 * then sudoers, then the rule definition, and only last our place in the lock screen's right (after Apple's password
 * rule). Every value is checked before it is quoted; `set -e` stops at the first failure.
 */
export const installScriptOf = (o: {
  helpers: string;
  keyHex: string;
  uid: number;
  user: string;
}) => {
  const key = publicKeyOf(o.keyHex);
  if (
    key === null ||
    !Number.isInteger(o.uid) ||
    o.uid <= 0 ||
    /['\n]/.test(o.helpers)
  ) {
    throw notDone("unlock's install got a value it can't take.");
  }
  const sudoers = unlockSudoersOf(o.user);
  return [
    "set -e",
    `H='${o.helpers}'`,
    '/usr/bin/codesign --verify --strict "$H/LifeUnlock.bundle"',
    '/usr/bin/codesign --verify --strict "$H/life-unlock"',
    "/bin/mkdir -p /Library/PrivilegedHelperTools /Library/Security/SecurityAgentPlugins",
    `/usr/bin/install -d -m 0755 -o root -g wheel ${UNLOCK_DIR}`,
    `/usr/bin/install -m 0755 -o root -g wheel "$H/life-unlock" ${UNLOCK_HELPER}`,
    // A re-install (a new phone key) swaps the plug-in: our rule leaves the right first, and the swap stops while it
    // is still there; the last line puts it back.
    READ_RIGHT,
    ifOurRule(`${UNLOCK_HELPER} remove`),
    READ_RIGHT,
    ifOurRule("exit 1"),
    `/bin/rm -rf ${BUNDLE}`,
    `/usr/bin/ditto "$H/LifeUnlock.bundle" ${BUNDLE}`,
    `/usr/sbin/chown -R root:wheel ${BUNDLE}`,
    `/bin/rm -f ${UNLOCK_DIR}/challenge ${UNLOCK_DIR}/grant`,
    `/usr/bin/printf '%s' '${key}' | /usr/bin/xxd -r -p > ${TRUSTED_KEY}.tmp`,
    `/bin/test "$(/usr/bin/wc -c < ${TRUSTED_KEY}.tmp | /usr/bin/tr -d ' ')" = 65`,
    `/bin/chmod 0644 ${TRUSTED_KEY}.tmp`,
    `/bin/mv ${TRUSTED_KEY}.tmp ${TRUSTED_KEY}`,
    `/usr/bin/printf '%s\\n' '${o.uid}' > ${UNLOCK_DIR}/owner.uid`,
    `/bin/chmod 0644 ${UNLOCK_DIR}/owner.uid`,
    'tmp="$(/usr/bin/mktemp /tmp/life-unlock-sudoers.XXXXXX)"',
    `/usr/bin/printf '%s' '${sudoers}' > "$tmp"`,
    '/usr/sbin/visudo -cf "$tmp"',
    `/usr/bin/install -m 0440 -o root -g wheel "$tmp" ${RULE_FILE}`,
    '/bin/rm -f "$tmp"',
    `/usr/bin/printf '%s' '${ruleDefinition}' | /usr/bin/security authorizationdb write ${RULE}`,
    `${UNLOCK_HELPER} install`,
  ].join("\n");
};

/**
 * Shell: reads the lock screen's right into `$R`, fatal under `set -e` when it can't be read (an unknown state never
 * reads as "no rule"); then `ifOurRule(cmd)` runs `cmd` while `$R` names us.
 */
const READ_RIGHT = `R="$(/usr/bin/security authorizationdb read ${RIGHT} 2>/dev/null)"`;
const ifOurRule = (cmd: string) =>
  `case "$R" in *'<string>${RULE}</string>'*) ${cmd} ;; esac`;

/**
 * The root script his admin prompt runs to turn it off (pure): our place in the right first (the installed helper, or
 * the app's own when the installed one is gone), then a hard stop while the right still names us, and only then the
 * plug-in: a deleted plug-in with our rule in place would let an empty password in.
 */
export const removeScriptOf = (helpers?: string) => {
  if (helpers !== undefined && /['\n]/.test(helpers)) {
    throw notDone("unlock's remove got a value it can't take.");
  }
  const fallback = helpers === undefined ? "" : `'${helpers}/life-unlock'`;
  return [
    "set -e",
    `HELPER=${UNLOCK_HELPER}`,
    ...(fallback === ""
      ? []
      : [
          `if [ ! -x "$HELPER" ] && /usr/bin/codesign --verify --strict ${fallback}; then HELPER=${fallback}; fi`,
        ]),
    READ_RIGHT,
    ifOurRule('"$HELPER" remove'),
    READ_RIGHT,
    ifOurRule('echo "our rule is still in the lock screen" >&2; exit 1'),
    `/usr/bin/security authorizationdb remove ${RULE} || true`,
    `/bin/rm -rf ${BUNDLE}`,
    `/bin/rm -f ${RULE_FILE} ${UNLOCK_HELPER}`,
    `/bin/rm -rf ${UNLOCK_DIR}`,
  ].join("\n");
};

const run = (cmd: string[], stdin?: string, timeout = 20_000) =>
  exec(cmd, { timeout, ...(stdin === undefined ? {} : { stdin }) });

/** His admin prompt waits for him to compare the code on his phone and type his password. */
const ADMIN_PROMPT_MS = 300_000;

/** An AppleScript string literal (pure). */
const appleScriptStringOf = (text: string) =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/**
 * What his admin prompt's run means (pure): done, or not, and whether he declined it (osascript's "User canceled.
 * (-128)") rather than the root script failing (the helper refusing to change the lock screen's right).
 */
export const adminOutcomeOf = (r: { code: number; stderr: string }) => ({
  done: r.code === 0,
  isDeclined: r.code !== 0 && r.stderr.includes("(-128)"),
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

/** The phone's key waiting for his admin prompt: anyone running as him could write it, so his short code checks it. */
const PENDING_FILE = () => join(LIFE_STATE_DIR, "unlock-pending-key.json");
export const keepPendingKey = (keyHex: string) => {
  const key = publicKeyOf(keyHex);
  if (key === null) {
    throw notDone("not a phone key.");
  }
  writeJson(PENDING_FILE(), { key });
  return { code: shortCodeOf(key) };
};
const readPendingKey = () => readJson<{ key: string }>(PENDING_FILE())?.key;

/** What macOS' install prompt says for a key's short code; its process carries these words while it waits. */
const installPromptOf = (code: string) =>
  `Life will let your iPhone unlock this computer. Your iPhone shows ${code} too. If it doesn’t, cancel.`;

/** Since when macOS asks for his password to install unlock: that fact alone, there only while the prompt waits. */
export const ASKING_FILE = () =>
  join(LIFE_STATE_DIR, "unlock-asking-password.json");

/** Runs `ask` with its report up, gone however it ends. A report that can't be written never stops the install. */
export async function whileAskingPassword<T>(ask: () => Promise<T>) {
  const report = (change: () => void) => {
    try {
      change();
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "unlock.asking-password" });
    }
  };
  report(() => writeJson(ASKING_FILE(), { since: realTime() }));
  try {
    return await ask();
  } finally {
    report(() => rmSync(ASKING_FILE(), { force: true }));
  }
}

const isPromptUp = async (code: string) =>
  (await run(["/usr/bin/pgrep", "-f", installPromptOf(code)])).code === 0;

/**
 * Whether macOS asks for his password now, over the key with this short code. The report alone is never believed: a
 * crash can leave it behind, so the prompt's own process must be there too, and it counts for one prompt's wait at most.
 */
export async function readIsAskingPassword(
  code: string,
  isUp: (code: string) => Promise<boolean> = isPromptUp
) {
  const since = readJson<{ since?: unknown }>(ASKING_FILE())?.since;
  const age = typeof since === "number" ? realTime() - since : -1;
  return age >= 0 && age <= ADMIN_PROMPT_MS && (await isUp(code));
}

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

/**
 * What Your Mac's unlock row reads: installed, the trusted key's fingerprint, locked now,
 * the sudoers rule, and whether macOS asks for his password now.
 */
export async function readUnlock() {
  const pending = readPendingKey();
  const pendingCode = pending === undefined ? undefined : shortCodeOf(pending);
  // Read first: an install that ends meanwhile then reads as installed below, never as half done with no prompt.
  const isAskingPassword =
    pendingCode !== undefined && (await readIsAskingPassword(pendingCode));
  const [right, ioreg] = await Promise.all([
    run(["/usr/bin/security", "authorizationdb", "read", RIGHT]).then((r) =>
      r.code === 0 ? r.stdout : null
    ),
    run(["/usr/sbin/ioreg", "-n", "Root", "-d1"]).then((r) =>
      r.code === 0 ? r.stdout : null
    ),
  ]);
  const trusted = existsSync(TRUSTED_KEY)
    ? readFileSync(TRUSTED_KEY).toString("hex")
    : null;
  return {
    hasRule: hasOurRuleOf(right),
    isInstalled:
      hasOurRuleOf(right) &&
      existsSync(BUNDLE) &&
      existsSync(UNLOCK_HELPER) &&
      existsSync(RULE_FILE),
    isAskingPassword,
    isLocked: isLockedOf(ioreg),
    ...(pendingCode === undefined ? {} : { pendingCode }),
    ...(trusted === null ? {} : { trustedCode: shortCodeOf(trusted) }),
  };
}

/**
 * Whether anything of ours is on this Mac to take off: our rule, or a file an install, a repair or a removal that
 * stopped halfway left without it.
 */
export const hasUnlockToRemove = (
  hasRule: boolean,
  files: readonly string[] = [UNLOCK_HELPER, RULE_FILE, BUNDLE, TRUSTED_KEY]
) => hasRule || files.some((file) => existsSync(file));

/** Where Life.app keeps the helper and plug-in it installs (beside its permissions helper); none outside the app. */
const appHelpers = () => {
  const helper = permissionsHelperPath();
  return helper === undefined ? undefined : dirname(helper);
};

/** His Mac step: one admin prompt shows the pending key's short code, then trusts it; says whether he declined it. */
export function installUnlock() {
  refusePaused();
  const key = readPendingKey();
  const helpers = appHelpers();
  if (key === undefined) {
    throw notDone("turn on Unlock from iPhone on your phone first.");
  }
  if (helpers === undefined) {
    throw notDone("only Life.app can install unlock.");
  }
  const me = userInfo();
  const script = installScriptOf({
    helpers,
    keyHex: key,
    uid: me.uid,
    user: me.username,
  });
  return whileAskingPassword(() =>
    asAdmin(script, installPromptOf(shortCodeOf(key)))
  );
}

/** His Mac step to turn it off: one admin prompt removes everything installUnlock put in. */
export const removeUnlock = () =>
  asAdmin(
    removeScriptOf(appHelpers()),
    "Life will stop your iPhone from unlocking this Mac."
  );

/** What the helper prints: a challenge, an unlock outcome or why it refused. */
const HelperAnswer = z
  .object({
    host: z.string().optional(),
    nonce: z.string().optional(),
    refused: z.string().optional(),
    unlocked: z.boolean().optional(),
  })
  .passthrough();

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const helperJson = async (
  verb: (typeof SUDO_VERBS)[number],
  stdin?: string
) => {
  const r = await run(["sudo", "-n", UNLOCK_HELPER, verb], stdin);
  const parsed = HelperAnswer.safeParse(jsonOf(r.stdout));
  return parsed.success
    ? parsed.data
    : { refused: r.code === 0 ? "no answer" : "sudo refused" };
};

/** A fresh challenge for his phone to sign: the nonce and this Mac's host id, hex. */
export async function unlockChallenge() {
  refusePaused();
  const out = await helperJson("challenge");
  if (typeof out.nonce !== "string" || typeof out.host !== "string") {
    throw notDone(
      `no challenge: ${out.refused ?? "the helper didn't answer"}.`
    );
  }
  return { host: out.host, nonce: out.nonce };
}

/** The helper's refusal of a grant while the screen is not locked (`apps/mac/Sources/LifeUnlock/main.swift`). */
const NOT_LOCKED = "the screen is not locked";

/**
 * What the helper's grant answer means (pure): unlocked or not; refused because the screen is not locked reads as
 * already unlocked (his retry after an unlock whose card answer was lost), so it never fails forever.
 */
export const grantAnswerOf = (out: {
  refused?: string;
  unlocked?: boolean;
}) => {
  if (out.refused === NOT_LOCKED) {
    return { isAlready: true, unlocked: true };
  }
  if (typeof out.unlocked !== "boolean") {
    throw notDone(
      `not unlocked: ${out.refused ?? "the helper didn't answer"}.`
    );
  }
  return { unlocked: out.unlocked };
};

/** His phone's signature handed to the lock screen; answers whether the Mac is unlocked now. */
export async function unlockWithGrant(signatureHex: string) {
  refusePaused();
  if (!/^30[0-9a-f]{14,254}$/.test(signatureHex)) {
    throw notDone("not a signature.");
  }
  return grantAnswerOf(await helperJson("grant", `${signatureHex}\n`));
}

/**
 * The watcher's check, every tick whatever the setting says: our rule in the right while the plug-in is missing would
 * let an empty password in, so the helper takes it out (it acts only on that state, so this call is safe to repeat).
 */
export async function repairUnlockIfNeeded() {
  if (!existsSync(UNLOCK_HELPER)) {
    return;
  }
  const right = await run([
    "/usr/bin/security",
    "authorizationdb",
    "read",
    RIGHT,
  ]);
  if (right.code === 0 && hasOurRuleOf(right.stdout)) {
    await helperJson("repair");
  }
}
