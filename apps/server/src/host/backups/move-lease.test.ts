import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ActiveHostLease,
  checkHostTakeover,
  clearParkedState,
  isLeaseOwnedElsewhere,
  isMoveParked,
  isOtherHostActive,
  leasePathOf,
  readActiveHostLease,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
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
});
