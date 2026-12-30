import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "./hash";
import { runWithResticLockRecovery } from "./restic-locks";

test("restic lock recovery requires an unchanged local lock and a dead PID, with at most one retry", async () => {
  const repo = mkdtempSync(join(tmpdir(), "life-locks-"));
  const dir = join(repo, "locks");
  mkdirSync(dir);
  const id = sha256Hex("lock");
  const file = join(dir, id);
  const owner = {
    hostname: hostname(),
    pid: 2147483647,
    time: "2026-01-01T00:00:00Z",
    exclusive: true,
  };
  const calls: string[][] = [];
  const args = ["check"];
  async function check(
    lock: unknown,
    code = 11,
    timedOut = false,
    replace = false,
    repository = repo
  ) {
    calls.length = 0;
    writeFileSync(file, "lock");
    return await runWithResticLockRecovery(
      repository,
      args,
      5000,
      (cmd, timeout) => {
        calls.push(cmd);
        if (cmd[0] !== "cat")
          return Promise.resolve({ code, stdout: "", timedOut });
        expect(timeout).toBeLessThanOrEqual(5000);
        if (replace) writeFileSync(file, "swap");
        return Promise.resolve({
          code: 0,
          stdout: JSON.stringify(lock),
          timedOut: false,
        });
      }
    );
  }
  try {
    for (const lock of [
      { ...owner, pid: process.pid },
      { ...owner, hostname: `other-${hostname()}` },
      { ...owner, pid: 0 },
      { ...owner, pid: 4294967297 },
      {},
    ]) {
      expect((await check(lock)).code).toBe(11);
      expect(calls).toEqual([args, ["cat", "lock", id, "--no-lock"]]);
      expect(existsSync(file)).toBe(true);
    }
    await check(owner, 11, false, true);
    expect(existsSync(file)).toBe(true);
    for (const code of [0, 1, 3, 10, 12]) {
      await check(owner, code);
      expect(calls).toEqual([args]);
    }
    await check(owner, 11, true);
    expect(calls).toEqual([args]);
    await check(owner, 11, false, false, "s3:bucket");
    expect(calls).toEqual([args]);
    expect((await check(owner)).code).toBe(11);
    expect(calls).toEqual([args, ["cat", "lock", id, "--no-lock"], args]);
    expect(existsSync(file)).toBe(false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a broken neighboring lock cannot prevent recovery or cancel its retry", async () => {
  const repo = mkdtempSync(join(tmpdir(), "life-locks-"));
  const dir = join(repo, "locks");
  mkdirSync(dir);
  const dead = JSON.stringify({
    hostname: hostname(),
    pid: 2147483647,
    time: "2026-01-01T00:00:00Z",
    exclusive: true,
  });
  try {
    for (const badIndex of [0, 1]) {
      for (const value of ["a", "b"])
        writeFileSync(join(dir, sha256Hex(value)), value);
      const inspected: string[] = [];
      let attempts = 0;
      await runWithResticLockRecovery(repo, ["backup"], 5000, (args) => {
        if (args[0] !== "cat") {
          attempts++;
          return Promise.resolve({ code: 11, stdout: "", timedOut: false });
        }
        const broken = inspected.length === badIndex;
        inspected.push(args[2] ?? "");
        return Promise.resolve({
          code: 0,
          stdout: broken ? "{" : dead,
          timedOut: false,
        });
      });
      expect(inspected).toHaveLength(2);
      expect(attempts).toBe(2);
      expect(inspected.map((id) => existsSync(join(dir, id)))).toEqual([
        badIndex === 0,
        badIndex === 1,
      ]);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
