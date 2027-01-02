import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MoveError, waitForMemoryLockFree } from "./move-discovery";
import {
  ActiveHostLease,
  checkHostTakeover,
  clearMoveGate,
  clearParkedState,
  forgetMoveStaging,
  isLeaseOwnedElsewhere,
  isMoveGateActive,
  isMoveInProgress,
  isMoveParked,
  isMovePreparing,
  isMoveRestoring,
  isOtherHostActive,
  isPidAlive,
  leasePathOf,
  makeMoveStaging,
  MOVE_GATE_MAX_AGE_MS,
  moveGatePath,
  readActiveHostLease,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
  writeMoveGate,
  writeParkedState,
} from "./move-lease";

const temps: string[] = [];
const makeTemp = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-move-lease-"));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("move-lease", () => {
  test("a move unpacks inside Life's folder, and a crashed move's folder goes while a running one's stays", () => {
    const dir = makeTemp();
    const root = join(dir, "move-staging");
    const own = makeMoveStaging("restore", dir);
    writeFileSync(join(own, "memory"), "private");
    // A process number no system gives: its move is gone.
    const left = join(root, "999999999-restore-abc");
    mkdirSync(left);
    writeFileSync(join(left, "memory"), "private");

    const next = makeMoveStaging("handoff", dir);

    expect(own.startsWith(root)).toBe(true);
    expect(existsSync(left)).toBe(false);
    expect(readFileSync(join(own, "memory"), "utf8")).toBe("private");
    expect(readdirSync(root).length).toBe(2);
    expect(existsSync(next)).toBe(true);
    // Never throws, also where no move ever ran.
    forgetMoveStaging(join(dir, "none"));
  });

  test("creates a stable hostId once and reuses it", () => {
    const dir = makeTemp();
    const first = readOrCreateHostId(dir);
    const second = readOrCreateHostId(dir);
    expect(first).toBe(second);
    expect(first.length).toBeGreaterThanOrEqual(8);
  });

  test("round-trips non-PII active-host.json beside the restic repo and rejects unknown PII fields", () => {
    const root = makeTemp();
    const repo = join(root, "Life backup", "restic");
    const lease = writeActiveHostLease(repo, {
      hostId: "11111111-2222-3333-4444-555555555555",
      lifeSnapshotId: "abcdef123456",
      parkedAt: "2026-12-25T17:00:00.000Z",
      platform: "darwin",
      state: "parked",
      updatedAt: "2026-12-25T17:00:00.000Z",
      version: 1,
    });
    expect(readActiveHostLease(repo)).toEqual(lease);
    expect(readFileSync(leasePathOf(repo), "utf8")).not.toContain("hostName");

    // Strict schema rejects any accidental PII field like hostName.
    expect(() =>
      ActiveHostLease.parse({
        ...lease,
        hostName: "Owner MacBook Pro",
      })
    ).toThrow();
  });

  test("returns undefined for malformed active-host.json", () => {
    const root = makeTemp();
    const repo = join(root, "restic");
    writeFileSync(leasePathOf(repo), "{not json", "utf8");
    expect(readActiveHostLease(repo)).toBeUndefined();
  });

  test("tracks parked state cleanly", () => {
    const dir = makeTemp();
    expect(isMoveParked(dir)).toBe(false);
    const saved = writeParkedState(
      {
        hostId: "11111111-2222-3333-4444-555555555555",
        lifeSnapshotId: "snap1234",
        parkedAt: "2026-12-25T17:00:00.000Z",
        repository: "/tmp/Life backup/restic",
        version: 1,
      },
      dir
    );
    expect(isMoveParked(dir)).toBe(true);
    expect(readParkedState(dir)).toEqual(saved);
    clearParkedState(dir);
    expect(isMoveParked(dir)).toBe(false);
    expect(readParkedState(dir)).toBeUndefined();
  });

  test("detects split-brain and newer remote lease numerically", () => {
    const remoteActive = {
      hostId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      platform: "win32" as const,
      state: "active" as const,
      updatedAt: "2026-12-25T18:00:00.000Z",
      version: 1 as const,
    };
    const localId = "11111111-2222-3333-4444-555555555555";
    expect(isOtherHostActive(remoteActive, localId)).toBe(true);
    expect(isOtherHostActive(remoteActive, remoteActive.hostId)).toBe(false);
    expect(
      isLeaseOwnedElsewhere(remoteActive, localId, "2026-12-25T17:00:00.000Z")
    ).toBe(true);

    const remoteNewerPark = {
      ...remoteActive,
      parkedAt: "2026-12-25T19:00:00.000Z",
      state: "parked" as const,
      updatedAt: "2026-12-25T19:00:00.000Z",
    };
    expect(
      isLeaseOwnedElsewhere(
        remoteNewerPark,
        localId,
        "2026-12-25T17:00:00.000Z"
      )
    ).toBe(true);
    expect(
      isLeaseOwnedElsewhere(
        { ...remoteNewerPark, updatedAt: "2026-12-25T16:00:00.000Z" },
        localId,
        "2026-12-25T17:00:00.000Z"
      )
    ).toBe(false);
  });

  test("checkHostTakeover allows own lease or remote URL and parks on another active host", () => {
    const dir = makeTemp();
    const repo = join(dir, "Life backup", "restic");
    const myId = readOrCreateHostId(dir);

    expect(checkHostTakeover({ machineDir: dir, repository: repo })).toEqual({
      stopped: false,
    });
    expect(
      checkHostTakeover({
        machineDir: dir,
        repository: "s3:example.invalid/life",
      })
    ).toEqual({ stopped: false });

    writeActiveHostLease(repo, {
      hostId: myId,
      platform: "darwin",
      state: "active",
      updatedAt: "2026-12-29T01:00:00.000Z",
      version: 1,
    });
    expect(checkHostTakeover({ machineDir: dir, repository: repo })).toEqual({
      stopped: false,
    });
    expect(isMoveParked(dir)).toBe(false);

    writeActiveHostLease(repo, {
      hostId: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff",
      platform: "win32",
      state: "active",
      updatedAt: "2026-12-29T01:05:00.000Z",
      version: 1,
    });
    expect(
      checkHostTakeover({ machineDir: dir, repository: repo })
    ).toMatchObject({ reason: "taken_over", stopped: true });
    expect(isMoveParked(dir)).toBe(true);

    expect(checkHostTakeover({ machineDir: dir, repository: repo })).toEqual({
      reason: "parked",
      stopped: true,
    });
  });

  test("transient move gates enforce strict schema, PID liveness bounds, and exact TTL expiry", () => {
    const dir = makeTemp();
    const startedMs = Date.parse("2026-12-26T10:00:00.000Z");
    writeMoveGate("preparing", dir, {
      pid: process.pid,
      startedAt: new Date(startedMs).toISOString(),
    });
    expect(
      isMovePreparing(dir, {
        nowMs: startedMs + MOVE_GATE_MAX_AGE_MS - 1,
        pidAlive: () => true,
      })
    ).toBe(true);
    expect(
      isMoveInProgress(dir, {
        nowMs: startedMs + MOVE_GATE_MAX_AGE_MS - 1,
        pidAlive: () => true,
      })
    ).toBe(true);
    // Exact expiry boundary (nowMs - startedMs === MOVE_GATE_MAX_AGE_MS) is treated as stale.
    expect(
      isMovePreparing(dir, {
        nowMs: startedMs + MOVE_GATE_MAX_AGE_MS,
        pidAlive: () => true,
      })
    ).toBe(false);
    // ignoreAge overrides expiry while holder PID is still alive.
    expect(
      isMoveGateActive("preparing", dir, {
        ignoreAge: true,
        nowMs: startedMs + MOVE_GATE_MAX_AGE_MS + 60_000,
        pidAlive: () => true,
      })
    ).toBe(true);
    // Dead holder PID is inactive even within TTL.
    expect(
      isMovePreparing(dir, { nowMs: startedMs + 1000, pidAlive: () => false })
    ).toBe(false);

    clearMoveGate("preparing", dir);
    expect(existsSync(moveGatePath("preparing", dir))).toBe(false);

    // Corrupt, unknown-field, or invalid-PID gate files fail safe to inactive.
    for (const bad of [
      "{truncated",
      JSON.stringify({
        extra: true,
        pid: process.pid,
        startedAt: new Date(startedMs).toISOString(),
      }),
      JSON.stringify({ pid: -5, startedAt: new Date(startedMs).toISOString() }),
      JSON.stringify({ pid: process.pid, startedAt: "not-a-date" }),
    ]) {
      writeFileSync(moveGatePath("restoring", dir), bad);
      expect(
        isMoveRestoring(dir, { nowMs: startedMs + 1000, pidAlive: () => true })
      ).toBe(false);
    }

    // isPidAlive guards out-of-range and non-integer PIDs.
    for (const badPid of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
      expect(isPidAlive(badPid)).toBe(false);
    }
    expect(isPidAlive(process.pid)).toBe(true);
  });

  test("waitForMemoryLockFree handles live lock contention with backoff, timeout refusal, and stale-PID reaping", async () => {
    const dir = makeTemp();
    const lockPath = join(dir, "memory.lock");

    // 1. Live lock released after 2 polls: notifies onWait once, backs off 250 -> 500, and resolves.
    writeFileSync(lockPath, String(process.pid));
    let waits = 0;
    const delays: number[] = [];
    await waitForMemoryLockFree(
      lockPath,
      5_000,
      (ms) => {
        delays.push(ms);
        if (delays.length >= 2) {
          rmSync(lockPath, { force: true });
        }
        return Promise.resolve();
      },
      () => {
        waits += 1;
      }
    );
    expect(waits).toBe(1);
    expect(delays).toEqual([250, 500]);

    // 2. Persistent live lock past maxWaitMs throws MoveError("backup_failed") without deleting the lock.
    writeFileSync(lockPath, String(process.pid));
    await expect(
      waitForMemoryLockFree(lockPath, 1, () => Bun.sleep(2))
    ).rejects.toMatchObject({
      code: "backup_failed",
      name: MoveError.name,
    });
    expect(existsSync(lockPath)).toBe(true);

    // 3. Stale dead-PID lock is ignored immediately by read-only `held()` with zero waiting.
    writeFileSync(lockPath, "999999999");
    let staleWaits = 0;
    await waitForMemoryLockFree(
      lockPath,
      5_000,
      () => {
        staleWaits += 1;
        return Promise.resolve();
      },
      () => {
        staleWaits += 1;
      }
    );
    expect(staleWaits).toBe(0);
  });
});
