import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createUnlockSession, type UnlockDeps } from "./unlock-session";

const KEY = `${"A".repeat(43)}=`;
const sealed = new Uint8Array(304);
const report = (more: string) => `echo '{${more},"stage":"submitted"}'`;
/** A made-up `life-unlock`: ready, then `after` once it has read the sealed bytes. */
const helper = (after: string) => [
  "/bin/sh",
  "-c",
  `echo 'ready ${KEY}'; head -c 304 >/dev/null; ${after}`,
];

const sessionWith = (
  command: string[] | undefined,
  more: Partial<UnlockDeps> = {}
) => {
  const recorded: string[] = [];
  const session = createUnlockSession({
    command: () => command,
    hasOldInstall: () => Promise.resolve(false),
    isOn: () => true,
    record: (what) => {
      recorded.push(what);
    },
    ...more,
  });
  return { recorded, session };
};

test("unlock-session-ready: the helper's key, then how its try ended, with one line kept", async () => {
  const { recorded, session } = sessionWith(
    helper(report('"outcome":"unlocked","cleared":true'))
  );
  expect(await session.start()).toEqual({ key: KEY, status: "ready" });
  expect(await session.finish(sealed)).toEqual({
    cleared: true,
    outcome: "unlocked",
  });
  expect(recorded).toEqual(["unlock: unlocked"]);
  // Sealed bytes sent again reach no helper.
  expect(await session.finish(sealed)).toEqual({
    outcome: "refused",
    why: "ended",
  });
});

test("unlock-session-wrong-and-left: both are passed on", async () => {
  const { session } = sessionWith(
    helper(report('"outcome":"not-cleared","why":"wrong","cleared":false'))
  );
  await session.start();
  expect(await session.finish(sealed)).toEqual({
    outcome: "not-cleared",
    why: "wrong",
  });
});

test("unlock-session-silent: a helper that dies without a word after the sealed bytes is not-cleared", async () => {
  for (const after of [
    "exit 1",
    "kill -9 $$",
    "echo nonsense",
    report('"outcome":"unlocked","password":"x"'),
  ]) {
    const { session } = sessionWith(helper(after));
    await session.start();
    expect(await session.finish(sealed)).toEqual({ outcome: "not-cleared" });
  }
});

test("unlock-session-stalled: past its own limit the helper is ended and that is not-cleared", async () => {
  const { session } = sessionWith(helper("exec sleep 30"), { answerMs: 200 });
  await session.start();
  expect(await session.finish(sealed)).toEqual({ outcome: "not-cleared" });
  // And the next try is free.
  expect(await session.start()).toEqual({ key: KEY, status: "ready" });
});

test("unlock-session-refused: off, an old install, no helper, and the helper's own word", async () => {
  const cases = [
    { more: { isOn: () => false }, why: "off" },
    {
      more: { hasOldInstall: () => Promise.resolve(true) },
      why: "old-install",
    },
  ] as const;
  for (const { more, why } of cases) {
    const { recorded, session } = sessionWith(helper("exit 0"), more);
    expect(await session.start()).toEqual({ status: "refused", why });
    expect(recorded).toEqual([`unlock: refused, ${why}`]);
  }
  expect(await sessionWith(undefined).session.start()).toEqual({
    status: "refused",
    why: "unavailable",
  });
  const refused = sessionWith([
    "/bin/sh",
    "-c",
    report('"outcome":"refused","why":"no-field"'),
  ]);
  expect(await refused.session.start()).toEqual({
    status: "refused",
    why: "no-field",
  });
});

test("unlock-session-one: busy once the bytes are in; before that a new start ends the old helper", async () => {
  const dir = mkdtempSync(join(tmpdir(), "unlock-"));
  const closed = join(dir, "closed");
  try {
    const { session } = sessionWith([
      "/bin/sh",
      "-c",
      `echo 'ready ${KEY}'; cat >/dev/null; : > ${closed}`,
    ]);
    await session.start();
    expect(await session.start()).toEqual({ key: KEY, status: "ready" });
    for (let i = 0; i < 100 && !existsSync(closed); i += 1) {
      await Bun.sleep(20);
    }
    expect(existsSync(closed)).toBe(true);
    const sent = sessionWith(helper("exec sleep 1"), { answerMs: 300 });
    await sent.session.start();
    const finishing = sent.session.finish(sealed);
    expect(await sent.session.start()).toEqual({
      status: "refused",
      why: "busy",
    });
    await finishing;
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("unlock-session-expiry: with no password in time the helper's stdin is closed", async () => {
  const { session } = sessionWith(
    ["/bin/sh", "-c", `echo 'ready ${KEY}'; cat`],
    {
      sealedMs: 50,
    }
  );
  await session.start();
  await Bun.sleep(200);
  expect(await session.finish(sealed)).toEqual({
    outcome: "refused",
    why: "ended",
  });
});
