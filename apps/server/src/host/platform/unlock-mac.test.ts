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
  readUnlock,
  OTHER_RULES_LEFT,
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

/** A made-up Mac: its right, which of our files are there, and how the installed helper's repair ends. */
const macOf = (o: {
  gone?: string[];
  isPushed?: boolean;
  repairCode?: number;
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
    readAuthorization: () => Promise.resolve(state.right),
    repair: () => {
      state.repairs += 1;
      if (o.repairs === true) {
        state.right = rightOf(APPLE);
      }
      return Promise.resolve({ code: o.repairCode ?? 0 });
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

test("unlock-alert: our rule without its plug-in or helper, or with a repair that failed, is urgent and told once", async () => {
  for (const broken of [
    { gone: [bundle] },
    { gone: [UNLOCK_HELPER] },
    { repairCode: 1 },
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
      Promise.resolve(adminOutcomeOf({ code, stderr, stdout: "" }));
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

test("unlock-admin-outcome: a declined prompt, a refused change, a right left changed and others' rules read apart", () => {
  const of = (code: number, stderr: string, stdout = "") =>
    adminOutcomeOf({ code, stderr, stdout });
  const none = {
    done: false,
    isDeclined: false,
    isNotPutBack: false,
    isOtherRulesLeft: false,
  };
  expect(of(0, "")).toEqual({ ...none, done: true });
  expect(of(0, "", `${OTHER_RULES_LEFT}\n`)).toEqual({
    ...none,
    done: true,
    isOtherRulesLeft: true,
  });
  expect(of(1, "User canceled. (-128)\n")).toEqual({
    ...none,
    isDeclined: true,
  });
  expect(of(1, `it ${NOT_PUT_BACK}`)).toEqual({ ...none, isNotPutBack: true });
});

test("unlock-not-put-back-during-check: a removal that fails while the watcher reads is not written over", async () => {
  await withState(async (at) => {
    const { host } = macOf({ right: rightOf(APPLE) });
    const failed = () =>
      Promise.resolve(
        adminOutcomeOf({ code: 1, stderr: NOT_PUT_BACK, stdout: "" })
      );
    let isRemoved = false;
    await checkOldUnlock(
      {
        ...host,
        readAuthorization: async (name) => {
          if (!isRemoved) {
            isRemoved = true;
            await removeUnlock(failed, host, at);
          }
          return host.readAuthorization(name);
        },
      },
      at
    );
    expect(readOldUnlockAlert(at)).toHaveLength(1);
  });
});

test("unlock-to-remove: our rule, or any one file left without it; nothing of ours is nothing to remove", () => {
  const gone = "/made-up/not-there";
  expect(hasUnlockToRemove(false, [gone])).toBe(false);
  expect(hasUnlockToRemove(true, [gone])).toBe(true);
  expect(hasUnlockToRemove(false, [gone, import.meta.path])).toBe(true);
});

test("unlock-remove-shell: the script is valid for /bin/sh", async () => {
  const p = Bun.spawn(["/bin/sh", "-n"], {
    stdin: new Blob([REMOVE_SCRIPT]),
  });
  expect(await p.exited).toBe(0);
});

test("unlock-read-unread: a lock that can't be read is neither locked nor open", async () => {
  for (const locked of [null, true, false]) {
    const read = await readUnlock(
      () => Promise.resolve(locked),
      () => Promise.resolve(null)
    );
    expect(read.isLocked).toBe(locked);
  }
});
