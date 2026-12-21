import { expect, test } from "bun:test";

import {
  hasOurRuleOf,
  installScriptOf,
  isLockedOf,
  publicKeyOf,
  removeScriptOf,
  shortCodeOf,
  unlockSudoersOf,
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
  expect(at(s, "app.life.unlock remove")).toBeLessThan(
    at(s, "rm -rf /Library/Security/SecurityAgentPlugins/LifeUnlock.bundle")
  );
  expect(at(s, "app.life.unlock remove")).toBeLessThan(
    at(s, "authorizationdb remove")
  );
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
});
