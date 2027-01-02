import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  held,
  hold,
  holder,
  isOtherLife,
  oneAtATimeAcross,
  oneAtATimePer,
  releasePath,
  SyncLockTimeout,
  takeOwned,
  withSyncLock,
} from "./lock";
import { LIFE_STATE_DIR } from "./paths";
import { isMac, MACHINE_DIR, WINDOWS } from "./platform";

const lock = join(MACHINE_DIR, "archive.lock");

test("one archiver per Mac: a live holder keeps the lock, a dead one's is taken over", async () => {
  mkdirSync(MACHINE_DIR, { recursive: true });
  try {
    // Another install's archiver, alive (this test's process), on its own state dir.
    writeFileSync(lock, `${process.pid}\n/elsewhere/state`);
    expect(holder("archive")).toMatchObject({ note: "/elsewhere/state" });
    expect(takeOwned(lock, LIFE_STATE_DIR)).toBeNull();
    // It crashed: its pid is gone, so the next start takes the lock with its own state dir.
    writeFileSync(lock, "999999\n/elsewhere/state");
    expect(holder("archive")).toBeNull();
    await hold("archive");
    expect(holder("archive")).toMatchObject({
      note: LIFE_STATE_DIR,
      pid: String(process.pid),
    });
  } finally {
    rmSync(lock, { force: true });
  }
});

test("another Life is a live holder on another state dir, compared as real paths", () => {
  expect(isOtherLife(null)).toBe(false);
  expect(isOtherLife({ note: LIFE_STATE_DIR })).toBe(false);
  expect(isOtherLife({ note: `${LIFE_STATE_DIR}/` })).toBe(false);
  expect(isOtherLife({ note: "/elsewhere/state" })).toBe(true);
});

test("two chains on one lock file (as two processes would hold) never overlap, a failure included", async () => {
  mkdirSync(LIFE_STATE_DIR, { recursive: true });
  const path = join(LIFE_STATE_DIR, "test-chain.lock");
  const [a, b] = [oneAtATimeAcross(path, 5), oneAtATimeAcross(path, 5)];
  const seen: string[] = [];
  const step =
    (name: string, fail = false) =>
    async () => {
      seen.push(`${name} in`);
      await Bun.sleep(20);
      seen.push(`${name} out`);
      if (fail) {
        throw new Error(name);
      }
    };
  await Promise.allSettled([a(step("a1", true)), b(step("b1")), a(step("a2"))]);
  expect(
    seen.filter((_, i) => i % 2 === 0).map((s) => s.split(" ")[0])
  ).toEqual(seen.filter((_, i) => i % 2 === 1).map((s) => s.split(" ")[0]));
  expect(seen).toHaveLength(6);
  rmSync(path, { force: true });
});

test("oneAtATimePer: calls under one key never overlap, a failure included; another key runs beside them", async () => {
  const inTurn = oneAtATimePer();
  const seen: string[] = [];
  const step =
    (name: string, fail = false) =>
    async () => {
      seen.push(`${name} in`);
      // One turn: another key's call gets in, a same key's waits.
      await Promise.resolve();
      seen.push(`${name} out`);
      if (fail) {
        throw new Error(name);
      }
    };
  await Promise.allSettled([
    inTurn("a", step("a1", true)),
    inTurn("b", step("b1")),
    inTurn("a", step("a2")),
  ]);
  expect(seen.indexOf("a2 in")).toBeGreaterThan(seen.indexOf("a1 out"));
  expect(seen.indexOf("b1 in")).toBeLessThan(seen.indexOf("a1 out"));
});

test("zero-byte and corrupt PID lock files are treated as stale and safely taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-lock-"));
  const path = join(dir, "corrupt.lock");
  try {
    for (const bad of [
      "",
      "0\nnote",
      "-1\nnote",
      "-999\nnote",
      "abc\nnote",
      "12.5\nnote",
      " 123\nnote",
      "4294967296\nnote",
    ]) {
      writeFileSync(path, bad);
      expect(held(path)).toBeNull();
      const owner = takeOwned(path, "recovered");
      expect(owner).not.toBeNull();
      expect(held(path)).toMatchObject({
        note: "recovered",
        pid: String(process.pid),
      });
      const lines = readFileSync(path, "utf8").split("\n");
      expect(lines).toEqual([String(process.pid), "recovered", owner ?? ""]);
      expect(releasePath(path, owner ?? undefined)).toBe(true);
      expect(existsSync(path)).toBe(false);
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("ownership-checked release never deletes a replacement holder's lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-lock-"));
  const path = join(dir, "fenced.lock");
  try {
    const ownerA = takeOwned(path, "first");
    expect(ownerA).not.toBeNull();
    rmSync(path, { force: true });
    const ownerB = takeOwned(path, "second");
    expect(ownerB).not.toBeNull();
    expect(ownerB).not.toBe(ownerA);
    expect(releasePath(path, ownerA ?? undefined)).toBe(false);
    expect(held(path)).toMatchObject({
      note: "second",
      pid: String(process.pid),
    });
    expect(releasePath(path, ownerB ?? undefined)).toBe(true);
    expect(existsSync(path)).toBe(false);

    // oneAtATimeAcross also refuses to delete a replacement lock on exit.
    const chain = oneAtATimeAcross(path, 5);
    const captured: { owner: string | null } = { owner: null };
    await chain(() => {
      rmSync(path, { force: true });
      captured.owner = takeOwned(path, "replacement");
      return Promise.resolve();
    });
    expect(captured.owner).not.toBeNull();
    expect(held(path)).toMatchObject({
      note: "replacement",
      pid: String(process.pid),
    });
    expect(releasePath(path, captured.owner ?? undefined)).toBe(true);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** Reads newline-delimited lines from a child stdout stream one at a time. */
function lineReader(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  return async () => {
    while (!buf.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buf += decoder.decode(value, { stream: true });
    }
    const nl = buf.indexOf("\n");
    if (nl === -1) {
      const rest = buf;
      buf = "";
      return rest.trim();
    }
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    return line;
  };
}

test("concurrent stale lock takeover across processes has exactly one winner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-lock-race-"));
  const lockModule = join(import.meta.dir, "lock.ts");
  const race = async (stale: string, name: string) => {
    const sub = mkdtempSync(join(dir, `${name}-`));
    const path = join(sub, `${name}.lock`);
    writeFileSync(path, stale);
    const script = [
      `import { releasePath, takeOwned } from ${JSON.stringify(lockModule)};`,
      "const stdin = Bun.stdin.stream().getReader();",
      'console.log("READY");',
      "await stdin.read();",
      `const owner = takeOwned(${JSON.stringify(path)}, "racer");`,
      "if (owner) {",
      '  console.log("WIN:" + process.pid + ":" + owner);',
      "  while (!(await stdin.read()).done) {}",
      `  releasePath(${JSON.stringify(path)}, owner);`,
      "} else {",
      '  console.log("LOSE");',
      "}",
    ].join("\n");
    const procs = Array.from({ length: 6 }, () => {
      const p = Bun.spawn(["bun", "-e", script], {
        stderr: "pipe",
        stdin: "pipe",
        stdout: "pipe",
      });
      return { nextLine: lineReader(p.stdout), p };
    });
    // Wait until every contender is initialized, then release all 6 simultaneously.
    expect(await Promise.all(procs.map((c) => c.nextLine()))).toEqual(
      Array.from({ length: 6 }, () => "READY")
    );
    for (const { p } of procs) {
      await p.stdin.write("go\n");
      await p.stdin.flush();
    }
    const outcomes = await Promise.all(procs.map((c) => c.nextLine()));
    const winners = outcomes.filter((r) => r.startsWith("WIN:"));
    const losers = outcomes.filter((r) => r === "LOSE");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(5);
    const winnerPid = winners[0]?.split(":")[1];
    expect(held(path)).toMatchObject({ note: "racer", pid: winnerPid });
    // Close stdin so the winner receives EOF, releases its lock, and exits cleanly.
    for (const { p } of procs) {
      await p.stdin.end();
    }
    expect(await Promise.all(procs.map(({ p }) => p.exited))).toEqual(
      Array.from({ length: 6 }, () => 0)
    );
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(sub).filter((f) => f.includes(".tmp"))).toEqual([]);
    expect(existsSync(`${path}.reap.lock`)).toBe(false);
  };
  try {
    // Run the two 6-process races sequentially so Windows CI spawns 6 bun
    // processes at a time instead of 12 under the same runner load.
    await race("999999\nstale", "dead");
    await race("", "empty");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}, 20_000);

test("lock-taken-while-taking-over: a lock taken just after its last holder released it is never moved away", () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-race-"));
  const path = join(dir, "memory.lock");
  takeOwned(path);
  const link = fs.linkSync;
  const rename = fs.renameSync;
  let tries = 0;
  let third: string | null = null;
  // The third process takes the free lock just before the second one's next step on it.
  const takeFirst = () => {
    if (tries === 1 && third === null) {
      tries += 1;
      third = takeOwned(path);
    }
  };
  const links = spyOn(fs, "linkSync").mockImplementation((from, to) => {
    if (to !== path) {
      return link(from, to);
    }
    takeFirst();
    try {
      return link(from, to);
    } finally {
      // The first holder releases right after the second found it held.
      if (tries === 0) {
        tries = 1;
        rmSync(path);
      }
    }
  });
  const renames = spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (from === path) {
      takeFirst();
    }
    return rename(from, to);
  });
  try {
    const second = takeOwned(path);
    expect(third).not.toBeNull();
    expect(second).toBeNull();
  } finally {
    links.mockRestore();
    renames.mockRestore();
    rmSync(dir, { force: true, recursive: true });
  }
});

test("withSyncLock times out when held by a live owner, and releases cleanly when run throws", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-sync-lock-"));
  const path = join(dir, "sync.lock");
  try {
    expect(() =>
      withSyncLock(path, () => {
        throw new Error("boom");
      })
    ).toThrow("boom");
    expect(existsSync(path)).toBe(false);

    const owner = takeOwned(path, "holder");
    expect(owner).not.toBeNull();
    try {
      expect(() => withSyncLock(path, () => "never", 5, 40)).toThrow(
        SyncLockTimeout
      );
      expect(held(path)).toMatchObject({
        note: "holder",
        pid: String(process.pid),
      });
    } finally {
      releasePath(path, owner ?? undefined);
    }
    expect(withSyncLock(path, () => "ok", 5, 40)).toBe("ok");
    expect(existsSync(path)).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

// A process that started after its lock file was written holds a reused pid, not the lock (Windows reuses pids fast,
// and `taskkill /F` leaves a killed gateway's file). Linux has no start reader: any live pid still counts there.
test.skipIf(!(isMac || WINDOWS))(
  "a lock naming a live pid that started after the file was written blocks neither withSyncLock nor hold",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "life-reused-pid-"));
    const path = join(dir, "sync.lock");
    const unrelated = Bun.spawn([
      process.execPath,
      "-e",
      "setTimeout(() => {}, 60_000)",
    ]);
    mkdirSync(MACHINE_DIR, { recursive: true });
    try {
      // The killed writer wrote it a minute ago (after boot); the live process now on its pid started just now.
      const planted = (file: string) => {
        writeFileSync(file, `${unrelated.pid}\n/elsewhere/state\nowner`);
        const minuteAgo = new Date(Date.now() - 60_000);
        utimesSync(file, minuteAgo, minuteAgo);
      };
      planted(path);
      expect(held(path)).toBeNull();
      expect(withSyncLock(path, () => "ran", 5, 200)).toBe("ran");
      planted(lock);
      expect(holder("archive")).toBeNull();
      await hold("archive", LIFE_STATE_DIR, 5);
      expect(holder("archive")).toMatchObject({ pid: String(process.pid) });

      // The same live process, written after it started: its writer, kept.
      writeFileSync(path, `${unrelated.pid}\nholder\nowner`);
      expect(held(path)).toMatchObject({ pid: String(unrelated.pid) });
      expect(() => withSyncLock(path, () => "never", 5, 40)).toThrow(
        SyncLockTimeout
      );
    } finally {
      unrelated.kill();
      rmSync(lock, { force: true });
      rmSync(dir, { force: true, recursive: true });
    }
  }
);
