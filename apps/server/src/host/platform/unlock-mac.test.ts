import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";

import { realTime } from "../../core/clock";
import { writeJson } from "../../core/files";
import {
  ASKING_FILE,
  adminOutcomeOf,
  grantAnswerOf,
  hasOurRuleOf,
  hasUnlockToRemove,
  installScriptOf,
  isLockedOf,
  publicKeyOf,
  readIsAskingPassword,
  removeScriptOf,
  shortCodeOf,
  unlockSudoersOf,
  whileAskingPassword,
} from "./unlock-mac";

const KEY = `04${"ab".repeat(64)}`;

test("unlock-key: only an uncompressed P-256 key in hex is taken; its short code is stable", () => {
  expect(publicKeyOf(KEY)).toBe(KEY);
  for (const bad of [
    "",
    `03${"ab".repeat(64)}`,
    `04${"ab".repeat(63)}`,
    `04${"AB".repeat(64)}`,
    `${KEY}'`,
  ]) {
    expect(publicKeyOf(bad)).toBeNull();
  }
  expect(shortCodeOf(KEY)).toMatch(/^\d{4}-\d{2}$/);
  expect(shortCodeOf(KEY)).toBe(shortCodeOf(KEY));
  expect(shortCodeOf(`04${"cd".repeat(64)}`)).not.toBe(shortCodeOf(KEY));
});

test("unlock-sudoers: three literal verbs, no wildcard, never an alias", () => {
  expect(unlockSudoersOf("alex")).toBe(
    [
      "alex ALL=(root) NOPASSWD: /Library/PrivilegedHelperTools/app.life.unlock challenge",
      "alex ALL=(root) NOPASSWD: /Library/PrivilegedHelperTools/app.life.unlock grant",
      "alex ALL=(root) NOPASSWD: /Library/PrivilegedHelperTools/app.life.unlock repair",
      "",
    ].join("\n")
  );
  expect(unlockSudoersOf("alex")).not.toContain("*");
  for (const bad of ["ALL", "a b", "al'ex", ""]) {
    expect(() => unlockSudoersOf(bad)).toThrow("Not done");
  }
});

const at = (script: string, part: string) => {
  const i = script.indexOf(part);
  expect(i).toBeGreaterThan(-1);
  return i;
};

test("unlock-install-order: files before the rule, the right last; nothing unchecked is quoted", () => {
  const s = installScriptOf({
    helpers: "/Applications/Life.app/Contents/Helpers",
    keyHex: KEY,
    uid: 501,
    user: "alex",
  });
  expect(s.startsWith("set -e\n")).toBe(true);
  // The bundle and helper are verified, copied root-owned, the key and uid written, sudoers checked, then the rule
  // definition, and only then our place in the lock screen's right: a rule never points at a missing plug-in.
  const order = [
    'codesign --verify --strict "$H/LifeUnlock.bundle"',
    "app.life.unlock\n",
    "/usr/bin/ditto",
    "trusted.pub.tmp",
    "owner.uid",
    "visudo -cf",
    "authorizationdb write app.life.unlock",
    "/Library/PrivilegedHelperTools/app.life.unlock install",
  ].map((part) => at(s, part));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(() =>
    installScriptOf({ helpers: "/x", keyHex: "04zz", uid: 501, user: "alex" })
  ).toThrow("Not done");
  expect(() =>
    installScriptOf({
      helpers: "/x'; rm -rf /",
      keyHex: KEY,
      uid: 501,
      user: "alex",
    })
  ).toThrow("Not done");
  expect(() =>
    installScriptOf({ helpers: "/x", keyHex: KEY, uid: 0, user: "alex" })
  ).toThrow("Not done");
});

test("unlock-remove-order: our place in the right goes first, the plug-in after", () => {
  const s = removeScriptOf();
  expect(at(s, '"$HELPER" remove')).toBeLessThan(
    at(s, "rm -rf /Library/Security/SecurityAgentPlugins/LifeUnlock.bundle")
  );
  // A hard stop while the right still names us: never the plug-in deleted under our rule (helper gone, say).
  expect(at(s, "still in the lock screen")).toBeLessThan(
    at(s, "rm -rf /Library/Security/SecurityAgentPlugins/LifeUnlock.bundle")
  );
  expect(removeScriptOf("/Applications/Life.app/Contents/Helpers")).toContain(
    "HELPER='/Applications/Life.app/Contents/Helpers/life-unlock'"
  );
  expect(at(s, '"$HELPER" remove')).toBeLessThan(
    at(s, "authorizationdb remove")
  );
  expect(() => removeScriptOf("/x'y")).toThrow();
});

test("unlock-right-read-fails-closed: the right is read whole, never as the left side of a pipe", () => {
  for (const s of [
    removeScriptOf(),
    installScriptOf({ helpers: "/x", keyHex: KEY, uid: 501, user: "alex" }),
  ]) {
    // Under set -e a failed read in an assignment stops the script; in a pipe its status would be grep's ("no rule").
    expect(s).not.toMatch(/authorizationdb read[^\n]*\|/);
    expect(s).toContain(
      'R="$(/usr/bin/security authorizationdb read system.login.screensaver'
    );
    expect(s.split("\n")[0]).toBe("set -e");
  }
});

test("unlock-reinstall-order: our rule leaves the right before the plug-in is swapped", () => {
  const s = installScriptOf({
    helpers: "/x",
    keyHex: KEY,
    uid: 501,
    user: "alex",
  });
  const swap = at(
    s,
    "rm -rf /Library/Security/SecurityAgentPlugins/LifeUnlock.bundle"
  );
  expect(at(s, "app.life.unlock remove")).toBeLessThan(swap);
  expect(at(s, ") exit 1 ;; esac")).toBeLessThan(swap);
  expect(at(s, "app.life.unlock install")).toBeGreaterThan(swap);
});

test("unlock-short-code: the phone's and the Mac's code agree", () => {
  // HostUnlockTests.shortCodeMatchesTheMacs pins the same vector on the phone.
  expect(shortCodeOf(`04${"11".repeat(64)}`)).toBe("6686-34");
});

test("unlock-reads: the lock state and our rule from macOS' own words", () => {
  expect(isLockedOf('    "CGSSessionScreenIsLocked" = Yes\n')).toBe(true);
  expect(isLockedOf('    "CGSSessionOnConsoleKey" = Yes\n')).toBe(false);
  expect(isLockedOf(null)).toBe(false);
  expect(
    hasOurRuleOf(
      "<array><string>use-login-window-ui</string><string>app.life.unlock</string></array>"
    )
  ).toBe(true);
  expect(
    hasOurRuleOf("<array><string>use-login-window-ui</string></array>")
  ).toBe(false);
  // Beside another app's plug-in, ours last.
  expect(
    hasOurRuleOf(
      "<array><string>com.example.other.AuthorizationPlugin.remote</string><string>use-login-window-ui</string><string>app.life.unlock</string></array>"
    )
  ).toBe(true);
  expect(
    hasOurRuleOf(
      "<array><string>com.example.other.AuthorizationPlugin.remote</string><string>use-login-window-ui</string></array>"
    )
  ).toBe(false);
});

test("unlock-grant-already-unlocked: a grant refused because the screen isn't locked reads as unlocked, so a lost card answer can be retried", () => {
  expect(grantAnswerOf({ unlocked: true })).toEqual({ unlocked: true });
  expect(grantAnswerOf({ unlocked: false })).toEqual({ unlocked: false });
  expect(grantAnswerOf({ refused: "the screen is not locked" })).toEqual({
    isAlready: true,
    unlocked: true,
  });
  expect(() => grantAnswerOf({ refused: "not a signature" })).toThrow(
    "not unlocked: not a signature."
  );
});

test("unlock-admin-outcome: a declined prompt reads apart from a refused change", () => {
  expect(adminOutcomeOf({ code: 0, stderr: "" })).toEqual({
    done: true,
    isDeclined: false,
  });
  expect(
    adminOutcomeOf({
      code: 1,
      stderr: "0:180: execution error: User canceled. (-128)\n",
    })
  ).toEqual({ done: false, isDeclined: true });
  expect(
    adminOutcomeOf({
      code: 1,
      stderr:
        "0:180: execution error: The command exited with a non-zero status. (1)\n",
    })
  ).toEqual({ done: false, isDeclined: false });
});

afterEach(() => rmSync(ASKING_FILE(), { force: true }));

const up = () => Promise.resolve(true);
const gone = () => Promise.resolve(false);

test("unlock-asking: said only while the prompt waits, gone when it ends, declined or failed", async () => {
  expect(await readIsAskingPassword("4821-77", up)).toBe(false);
  await whileAskingPassword(async () => {
    expect(await readIsAskingPassword("4821-77", up)).toBe(true);
    return adminOutcomeOf({ code: 1, stderr: "User canceled. (-128)" });
  });
  expect(existsSync(ASKING_FILE())).toBe(false);
  await expect(
    whileAskingPassword(() => Promise.reject(new Error("made up")))
  ).rejects.toThrow("made up");
  expect(existsSync(ASKING_FILE())).toBe(false);
});

test("unlock-asking-leftover: a crash's report, an old one or a broken one never says the prompt is open", async () => {
  // Life stopped mid-prompt: its report is minutes old at most, and no prompt is there.
  writeJson(ASKING_FILE(), { since: realTime() });
  expect(await readIsAskingPassword("4821-77", gone)).toBe(false);
  for (const since of [realTime() - 301_000, realTime() + 60_000, "now"]) {
    writeJson(ASKING_FILE(), { since });
    expect(await readIsAskingPassword("4821-77", up)).toBe(false);
  }
});

test.skipIf(process.platform !== "darwin")(
  "unlock-asking-process: this Mac finds its own prompt by its words, and only for that key's code",
  async () => {
    writeJson(ASKING_FILE(), { since: realTime() });
    // No prompt opens: the words are a comment beside a wait, after a script as long as the real one.
    const waiting = Bun.spawn([
      "osascript",
      "-e",
      `-- ${"x".repeat(6000)}\ndelay 20 -- Life will let your iPhone unlock this computer. Your iPhone shows 0000-00 too. If it doesn’t, cancel.`,
    ]);
    try {
      expect(await readIsAskingPassword("0000-00")).toBe(true);
      expect(await readIsAskingPassword("1111-11")).toBe(false);
    } finally {
      waiting.kill();
      await waiting.exited;
    }
    expect(await readIsAskingPassword("0000-00")).toBe(false);
  }
);
test("unlock-to-remove: our rule, or any one file left without it; nothing of ours is nothing to remove", () => {
  const gone = "/made-up/not-there";
  expect(hasUnlockToRemove(false, [gone])).toBe(false);
  expect(hasUnlockToRemove(true, [gone])).toBe(true);
  expect(hasUnlockToRemove(false, [gone, import.meta.path])).toBe(true);
});
