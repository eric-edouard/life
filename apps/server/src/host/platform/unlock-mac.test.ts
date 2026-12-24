import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  adminOutcomeOf,
  checkOldUnlock,
  hasOurRuleOf,
  hasUnlockToRemove,
  isLockedOf,
  NOT_PUT_BACK,
  type OldUnlockHost,
  readOldUnlockAlert,
  REMOVE_SCRIPT,
  removeUnlock,
  UNLOCK_FILES,
  UNLOCK_HELPER,
} from "./unlock-mac";

const APPLE = "use-login-window-ui";
const rightOf = (...rules: string[]) =>
  `<array>${rules.map((r) => `<string>${r}</string>`).join("")}</array>`;
const ours = rightOf(APPLE, "app.life.unlock");
const [bundle] = UNLOCK_FILES;

/** A made-up Mac: its right, which of our files and whether our definition are there. */
const macOf = (o: {
  gone?: string[];
  hasDefinition?: boolean;
  isPushed?: boolean;
  repairs?: boolean;
  right: string | null;
}) => {
  const state = { pushes: 0, repairs: 0, right: o.right };
  const host: OldUnlockHost = {
    exists: (path) => !(o.gone ?? []).includes(path),
    push: () => {
      state.pushes += 1;
      return Promise.resolve(o.isPushed ?? true);
    },
    readAuthorization: (name) => {
      if (name !== "app.life.unlock") {
        return Promise.resolve(state.right);
      }
      return Promise.resolve(o.hasDefinition === false ? null : "<dict/>");
    },
    repair: () => {
      state.repairs += 1;
      if (o.repairs === true) {
        state.right = rightOf(APPLE);
      }
      return Promise.resolve();
    },
  };
  return { host, state };
};

const withState = async (run: (at: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), "old-unlock-"));
  try {
    await run(join(dir, "old-unlock.json"));
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
};

test("unlock-alert: our rule without its plug-in, its helper or its definition is urgent and told once", async () => {
  for (const broken of [
    { gone: [bundle] },
    { gone: [UNLOCK_HELPER] },
    { hasDefinition: false },
  ]) {
    await withState(async (at) => {
      const { host, state } = macOf({ right: ours, ...broken });
      await checkOldUnlock(host, at);
      await checkOldUnlock(host, at);
      expect(readOldUnlockAlert(at).map((b) => b.title)).toEqual([
        "Your computer could open without a password",
      ]);
      expect(state.pushes).toBe(1);
    });
  }
});

test("unlock-alert-helper-gone: nothing is run, he is told at once", async () => {
  await withState(async (at) => {
    const { host, state } = macOf({ gone: [UNLOCK_HELPER], right: ours });
    await checkOldUnlock(host, at);
    expect(state.repairs).toBe(0);
    expect(state.pushes).toBe(1);
  });
});

test("unlock-alert-repaired: the installed helper takes our rule out, so nothing is said", async () => {
  await withState(async (at) => {
    const { host, state } = macOf({
      gone: [bundle],
      repairs: true,
      right: ours,
    });
    await checkOldUnlock(host, at);
    expect(state.repairs).toBe(1);
    expect(state.pushes).toBe(0);
    expect(readOldUnlockAlert(at)).toEqual([]);
  });
});

test("unlock-alert-safe: a whole install or no rule says nothing", async () => {
  for (const right of [ours, rightOf(APPLE)]) {
    await withState(async (at) => {
      const { host, state } = macOf({ right });
      await checkOldUnlock(host, at);
      expect(readOldUnlockAlert(at)).toEqual([]);
      expect(state.pushes).toBe(0);
    });
  }
});

test("unlock-alert-unread: a right that can't be read changes nothing; a refused push is tried again", async () => {
  await withState(async (at) => {
    const broken = macOf({ gone: [bundle], isPushed: false, right: ours });
    await checkOldUnlock(broken.host, at);
    await checkOldUnlock(broken.host, at);
    expect(broken.state.pushes).toBe(2);
    await checkOldUnlock(macOf({ right: null }).host, at);
    expect(readOldUnlockAlert(at)).toHaveLength(1);
    await checkOldUnlock(macOf({ right: rightOf(APPLE) }).host, at);
    expect(readOldUnlockAlert(at)).toEqual([]);
  });
});

test("unlock-not-put-back: a right that couldn't be put back is the urgent alert until a removal ends well", async () => {
  await withState(async (at) => {
    const { host, state } = macOf({ right: rightOf(APPLE) });
    const prompt = (code: number, stderr: string) => () =>
      Promise.resolve(adminOutcomeOf({ code, stderr }));
    await removeUnlock(prompt(1, `the right ${NOT_PUT_BACK}`), host, at);
    await checkOldUnlock(host, at);
    expect(readOldUnlockAlert(at)).toHaveLength(1);
    expect(state.pushes).toBe(1);
    // Declined: nothing changed, so it stays.
    await removeUnlock(prompt(1, "User canceled. (-128)"), host, at);
    expect(readOldUnlockAlert(at)).toHaveLength(1);
    await removeUnlock(prompt(0, ""), host, at);
    expect(readOldUnlockAlert(at)).toEqual([]);
  });
});

test("unlock-reads: the lock state and our rule from macOS' own words", () => {
  expect(isLockedOf('    "CGSSessionScreenIsLocked" = Yes\n')).toBe(true);
  expect(isLockedOf('    "CGSSessionOnConsoleKey" = Yes\n')).toBe(false);
  expect(isLockedOf(null)).toBe(false);
  expect(hasOurRuleOf(ours)).toBe(true);
  expect(hasOurRuleOf(rightOf(APPLE))).toBe(false);
  // Beside another app's plug-in, ours last.
  expect(
    hasOurRuleOf(rightOf("com.example.other", APPLE, "app.life.unlock"))
  ).toBe(true);
});

test("unlock-admin-outcome: a declined prompt, a refused change and a right left changed read apart", () => {
  expect(adminOutcomeOf({ code: 0, stderr: "" })).toEqual({
    done: true,
    isDeclined: false,
    isNotPutBack: false,
  });
  expect(
    adminOutcomeOf({ code: 1, stderr: "User canceled. (-128)\n" })
  ).toEqual({ done: false, isDeclined: true, isNotPutBack: false });
  expect(adminOutcomeOf({ code: 1, stderr: `it ${NOT_PUT_BACK}` })).toEqual({
    done: false,
    isDeclined: false,
    isNotPutBack: true,
  });
});

test("unlock-to-remove: our rule, or any one file left without it; nothing of ours is nothing to remove", () => {
  const gone = "/made-up/not-there";
  expect(hasUnlockToRemove(false, [gone])).toBe(false);
  expect(hasUnlockToRemove(true, [gone])).toBe(true);
  expect(hasUnlockToRemove(false, [gone, import.meta.path])).toBe(true);
});

test("unlock-remove-all: the removal calls no helper, and deletes every file that counts only after the right", () => {
  expect(REMOVE_SCRIPT).not.toContain("life-unlock' remove");
  expect(REMOVE_SCRIPT).not.toContain("Life.app");
  const deleted = REMOVE_SCRIPT.split("\n")
    .filter((line) => line.startsWith("/bin/rm "))
    .flatMap((line) => line.split(" "));
  for (const file of UNLOCK_FILES) {
    expect(deleted).toContain(file);
  }
  expect(REMOVE_SCRIPT.indexOf('writeRight "$NOW"')).toBeGreaterThan(-1);
  expect(REMOVE_SCRIPT.indexOf('writeRight "$NOW"')).toBeLessThan(
    REMOVE_SCRIPT.indexOf("/bin/rm -rf /Library")
  );
});

test("unlock-remove-shell: the script is valid for /bin/sh", async () => {
  const p = Bun.spawn(["/bin/sh", "-n"], {
    stdin: new Blob([REMOVE_SCRIPT]),
  });
  expect(await p.exited).toBe(0);
});
