import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, MIN } from "../../core/clock";
import {
  clearLastFailureOnSuccess,
  hasNewerFailureRecord,
  isClearedFailureAttempt,
  markFailureCleared,
  readHostUpdateStatus,
  readLastFailure,
  recordTerminalFailure,
  requestHostUpdate,
  takeHostUpdateCheck,
} from "./host-update-status";
import { clearParkedUpdate } from "./parked-update";
import {
  isBeforeWriteBoundary,
  readActiveRecoveryTransaction,
  readMigrationProgress,
  requestWriteBoundary,
  startMigrationHeartbeat,
  writeMigrationProgress,
} from "./recovery-handshake";

const temps: string[] = [];
const makeTemp = (prefix = "life-upd-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("recovery-handshake transaction, write-boundary, and rollback safety", () => {
  test("readActiveRecoveryTransaction and readMigrationProgress reject corrupt/malformed files and compute changesStoredData accurately", () => {
    const stateDir = makeTemp("life-rh-parse-");
    const hostUpdate = join(stateDir, "host-update");
    mkdirSync(hostUpdate, { recursive: true });
    const txFile = join(hostUpdate, "transaction.json");

    expect(readActiveRecoveryTransaction(stateDir)).toBeUndefined();
    expect(readMigrationProgress(stateDir)).toEqual({});

    for (const bad of [
      "",
      "{truncated",
      JSON.stringify({ id: "", phase: "preflight", target: "0.15.0" }),
      JSON.stringify({ id: "a", phase: "preflight" }),
      JSON.stringify({
        id: "a",
        phase: "preflight",
        recoveryProtocol: 0,
        target: "0.15.0",
      }),
    ]) {
      writeFileSync(txFile, bad);
      expect(readActiveRecoveryTransaction(stateDir)).toBeUndefined();
    }

    const attemptId = crypto.randomUUID();
    // Same shape -> changesStoredData: false; differing non-empty targetShape -> true.
    writeFileSync(
      txFile,
      JSON.stringify({
        id: attemptId,
        phase: "preflight",
        shape: "shape-a",
        target: "0.15.0",
        targetShape: "shape-a",
      })
    );
    expect(readActiveRecoveryTransaction(stateDir)).toEqual({
      changesStoredData: false,
      id: attemptId,
      phase: "preflight",
      recoveryProtocol: 1,
      target: "0.15.0",
    });

    writeFileSync(
      txFile,
      JSON.stringify({
        id: attemptId,
        old: "0.14.0",
        phase: "preflight",
        recoveryProtocol: 2,
        shape: "shape-a",
        target: "0.15.0",
        targetShape: "shape-b",
      })
    );
    expect(readActiveRecoveryTransaction(stateDir)).toEqual({
      changesStoredData: true,
      id: attemptId,
      old: "0.14.0",
      phase: "preflight",
      recoveryProtocol: 2,
      target: "0.15.0",
    });

    // Corrupt or strict-schema-violating migration.json returns { active } with no progress.
    const migFile = join(hostUpdate, attemptId, "migration.json");
    mkdirSync(join(hostUpdate, attemptId), { recursive: true });
    for (const badMig of [
      "{cut",
      JSON.stringify({
        at: 1000,
        attempt: attemptId,
        extra: true,
        requestWriteBoundary: true,
        stage: "migrating",
        version: "0.15.0",
      }),
      JSON.stringify({
        at: 1000,
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "migrating",
        total: 0,
        version: "0.15.0",
      }),
    ]) {
      writeFileSync(migFile, badMig);
      expect(readMigrationProgress(stateDir).progress).toBeUndefined();
      expect(readMigrationProgress(stateDir).active?.id).toBe(attemptId);
    }
  });

  test("requestWriteBoundary enforces fail-closed journal reads, protocol/version/phase guards, and rejects spoofed or corrupt ack files", async () => {
    const stateDir = makeTemp("life-rh-wb-");
    const hostUpdate = join(stateDir, "host-update");
    mkdirSync(hostUpdate, { recursive: true });
    const txFile = join(hostUpdate, "transaction.json");

    // 1. Corrupt transaction.json fails closed.
    writeFileSync(txFile, "{bad");
    await expect(
      requestWriteBoundary({ stateDir, version: "0.15.0" })
    ).rejects.toThrow("journal can't be read");

    const attemptId = crypto.randomUUID();
    const attemptDir = join(hostUpdate, attemptId);
    mkdirSync(attemptDir, { recursive: true });

    // 2. Protocol v1 skips coordination cleanly.
    writeFileSync(
      txFile,
      JSON.stringify({
        id: attemptId,
        phase: "preflight",
        recoveryProtocol: 1,
        target: "0.15.0",
      })
    );
    expect(await requestWriteBoundary({ stateDir, version: "0.15.0" })).toEqual(
      { acknowledged: false, coordinated: false }
    );

    // 3. Rolled-back older version (0.14.0 !== target 0.15.0) never requests a write boundary for the newer target.
    writeFileSync(
      txFile,
      JSON.stringify({
        id: attemptId,
        old: "0.14.0",
        phase: "preflight",
        recoveryProtocol: 2,
        shape: "a",
        target: "0.15.0",
        targetShape: "b",
      })
    );
    expect(isBeforeWriteBoundary("0.14.0", stateDir)).toBe(false);
    expect(isBeforeWriteBoundary("0.15.0", stateDir)).toBe(true);
    expect(await requestWriteBoundary({ stateDir, version: "0.14.0" })).toEqual(
      { acknowledged: false, coordinated: false }
    );
    expect(existsSync(join(attemptDir, "migration.json"))).toBe(false);

    // 4. Non-acknowledging phase ("restoring") fails closed WITHOUT writing migration.json.
    writeFileSync(
      txFile,
      JSON.stringify({
        id: attemptId,
        phase: "restoring",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );
    await expect(
      requestWriteBoundary({ stateDir, version: "0.15.0" })
    ).rejects.toThrow("no durable write until it settles");
    expect(existsSync(join(attemptDir, "migration.json"))).toBe(false);

    // 5. Spoofed / unquoted / wrong-attemptId write-boundary.ack is rejected and times out cleanly.
    writeFileSync(
      txFile,
      JSON.stringify({
        id: attemptId,
        phase: "preflight",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );
    for (const badAck of [
      JSON.stringify(crypto.randomUUID()),
      attemptId,
      "{broken",
    ]) {
      writeFileSync(join(attemptDir, "write-boundary.ack"), badAck);
      let tick = 10_000;
      await expect(
        requestWriteBoundary({
          now: () => {
            tick += 50;
            return tick;
          },
          pollMs: 1,
          stateDir,
          timeoutMs: 25,
          version: "0.15.0",
        })
      ).rejects.toThrow("did not acknowledge write boundary");
    }

    // 6. Valid pre-existing ack fast-paths even if phase later moved (e.g. restart after ack).
    writeFileSync(
      join(attemptDir, "write-boundary.ack"),
      JSON.stringify(attemptId)
    );
    writeFileSync(
      txFile,
      JSON.stringify({
        id: attemptId,
        phase: "validating",
        recoveryProtocol: 2,
        shape: "a",
        target: "0.15.0",
        targetShape: "b",
      })
    );
    expect(isBeforeWriteBoundary("0.15.0", stateDir)).toBe(false);
    expect(await requestWriteBoundary({ stateDir, version: "0.15.0" })).toEqual(
      { acknowledged: true, attemptId, coordinated: true }
    );
  });

  test("startMigrationHeartbeat publishes initial progress, applies update patches, and stops cleanly", () => {
    const stateDir = makeTemp("life-rh-hb-");
    const attemptId = crypto.randomUUID();
    mkdirSync(join(stateDir, "host-update"), { recursive: true });
    writeFileSync(
      join(stateDir, "host-update", "transaction.json"),
      JSON.stringify({
        id: attemptId,
        phase: "migrating",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );
    let now = 5_000;
    const hb = startMigrationHeartbeat(
      {
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "migrating",
        step: 1,
        total: 3,
        version: "0.15.0",
      },
      { intervalMs: 60_000, now: () => now, stateDir }
    );
    try {
      expect(readMigrationProgress(stateDir).progress).toEqual({
        at: 5_000,
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "migrating",
        step: 1,
        total: 3,
        version: "0.15.0",
      });
      now = 9_000;
      hb.update({ stage: "verifying", step: 3 });
      expect(readMigrationProgress(stateDir).progress).toEqual({
        at: 9_000,
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "verifying",
        step: 3,
        total: 3,
        version: "0.15.0",
      });
    } finally {
      hb.stop();
    }
    // Overwrite manually after stop to verify writeMigrationProgress round-trip works independently.
    writeMigrationProgress(
      {
        at: 12_000,
        attempt: attemptId,
        requestWriteBoundary: false,
        stage: "preflight",
        version: "0.15.0",
      },
      stateDir
    );
    expect(readMigrationProgress(stateDir).progress?.at).toBe(12_000);
  });
});

describe("parked-update recovery and version rollback safety", () => {
  test("clearParkedUpdate refuses non-UUID attempt IDs (path traversal guard) and handles rollback vs forward recovery", () => {
    const stateDir = makeTemp("life-parked-");
    const folder = join(stateDir, "host-update");
    mkdirSync(folder, { recursive: true });
    const txFile = join(folder, "transaction.json");

    // 1. Path-traversal id in parked transaction.json is ignored without moving anything.
    writeFileSync(
      txFile,
      JSON.stringify({
        id: "../escape",
        old: "0.14.0",
        phase: "repairNeeded",
        target: "0.15.0",
      })
    );
    clearParkedUpdate("0.15.0", stateDir);
    expect(existsSync(txFile)).toBe(true);
    expect(existsSync(join(stateDir, "escape"))).toBe(false);

    // 2. Forward recovery (target version 0.15.0 running): archives transaction without writing refused.json.
    const idForward = crypto.randomUUID();
    writeFileSync(
      txFile,
      JSON.stringify({
        id: idForward,
        old: "0.14.0",
        phase: "repairNeeded",
        target: "0.15.0",
      })
    );
    clearParkedUpdate("0.15.0", stateDir);
    expect(existsSync(txFile)).toBe(false);
    expect(existsSync(join(folder, idForward, "transaction.json"))).toBe(true);
    expect(existsSync(join(folder, "refused.json"))).toBe(false);

    // 3. Rollback recovery (old version 0.14.0 still running): writes refused.json so broken 0.15.0 is not re-offered.
    const idRollback = crypto.randomUUID();
    writeFileSync(
      txFile,
      JSON.stringify({
        id: idRollback,
        old: "0.14.0",
        phase: "manual",
        target: "0.15.0",
      })
    );
    clearParkedUpdate("0.14.0", stateDir);
    expect(existsSync(txFile)).toBe(false);
    expect(existsSync(join(folder, idRollback, "transaction.json"))).toBe(true);
    expect(
      JSON.parse(readFileSync(join(folder, "refused.json"), "utf8"))
    ).toEqual({
      old: "0.14.0",
      target: "0.15.0",
    });
  });
});

describe("host-update-status failure ledger monotonicity and check gating", () => {
  test("recordTerminalFailure and clearLastFailureOnSuccess preserve newer failures against stale writes and out-of-order successes", () => {
    const dir = makeTemp("life-status-");
    const olderId = crypto.randomUUID();
    const newerId = crypto.randomUUID();
    const tOld = 1_000_000;
    const tNew = 2_000_000;

    recordTerminalFailure(
      { at: tNew, attemptId: newerId, phase: "rolledBack", target: "0.15.1" },
      dir
    );
    // An older failure MUST NOT overwrite the newer record.
    recordTerminalFailure(
      { at: tOld, attemptId: olderId, phase: "failed", target: "0.15.0" },
      dir
    );
    expect(readLastFailure(dir, tNew + 1000)?.attemptId).toBe(newerId);
    expect(hasNewerFailureRecord(tOld, olderId, dir)).toBe(true);
    expect(hasNewerFailureRecord(tOld, newerId, dir)).toBe(false);

    // An older `.updated` journal (updatedAt < existing.at) MUST NOT erase a newer failure.
    clearLastFailureOnSuccess(dir, tNew - 1);
    expect(readLastFailure(dir, tNew + 1000)?.attemptId).toBe(newerId);

    // Marking cleared blocks resurrection and is observable via isClearedFailureAttempt.
    markFailureCleared(
      { at: tNew, attemptId: newerId, phase: "rolledBack", target: "0.15.1" },
      dir
    );
    expect(isClearedFailureAttempt(newerId, dir)).toBe(true);
    expect(isClearedFailureAttempt(olderId, dir)).toBe(false);
    expect(readLastFailure(dir, tNew + 1000)).toBeUndefined();
    // Even when cleared, hasNewerFailureRecord still recognizes it as newer than older attempts.
    expect(hasNewerFailureRecord(tOld, olderId, dir)).toBe(true);

    // Same-timestamp or newer success clears the file completely.
    clearLastFailureOnSuccess(dir, tNew);
    expect(isClearedFailureAttempt(newerId, dir)).toBe(false);
    expect(existsSync(join(dir, "last-failure.json"))).toBe(false);

    // Future `at > now` is rejected cleanly.
    recordTerminalFailure(
      {
        at: tNew + 10_000,
        attemptId: newerId,
        phase: "failed",
        target: "0.15.2",
      },
      dir
    );
    expect(readLastFailure(dir, tNew)).toBeUndefined();
    expect(readLastFailure(dir, tNew + 10_000 + 7 * DAY)).toBeUndefined();
  });

  test("readHostUpdateStatus enforces freshness, offerId, and recoveryOfferId phase invariants", () => {
    const dir = makeTemp("life-status-read-");
    const now = 5_000_000;
    const offerId = crypto.randomUUID();
    const recoveryOfferId = crypto.randomUUID();
    const write = (payload: Record<string, unknown>) =>
      writeFileSync(join(dir, "status.json"), JSON.stringify(payload));

    // Valid available status.
    write({
      at: now,
      current: "0.14.0",
      offerId,
      phase: "available",
      platform: "mac",
      target: "0.15.0",
    });
    expect(readHostUpdateStatus(dir, now)?.status.phase).toBe("available");

    // Rejected: stale (>= MIN), future (at > now), available without offerId, available with target === current,
    // non-available with offerId, non-recoverable phase with recoveryOfferId.
    for (const invalid of [
      {
        at: now - MIN,
        current: "0.14.0",
        offerId,
        phase: "available",
        platform: "mac",
        target: "0.15.0",
      },
      {
        at: now + 1,
        current: "0.14.0",
        offerId,
        phase: "available",
        platform: "mac",
        target: "0.15.0",
      },
      {
        at: now,
        current: "0.14.0",
        phase: "available",
        platform: "mac",
        target: "0.15.0",
      },
      {
        at: now,
        current: "0.14.0",
        offerId,
        phase: "available",
        platform: "mac",
        target: "0.14.0",
      },
      {
        at: now,
        current: "0.14.0",
        offerId,
        phase: "current",
        platform: "mac",
      },
      {
        at: now,
        current: "0.14.0",
        phase: "current",
        platform: "mac",
        recoveryOfferId,
      },
    ]) {
      write(invalid);
      expect(readHostUpdateStatus(dir, now)).toBeUndefined();
    }

    // Valid recoverable phase with recoveryOfferId.
    write({
      at: now,
      current: "0.14.0",
      phase: "rolledBack",
      platform: "mac",
      recoveryOfferId,
      target: "0.15.0",
    });
    expect(readHostUpdateStatus(dir, now)?.status.recoveryOfferId).toBe(
      recoveryOfferId
    );
  });

  test("requestHostUpdate enforces phase/capability gates and takeHostUpdateCheck consumes fresh checks once", () => {
    const dir = makeTemp("life-req-check-");
    const now = 8_000_000;
    const write = (payload: Record<string, unknown>) =>
      writeFileSync(join(dir, "status.json"), JSON.stringify(payload));

    expect(requestHostUpdate(dir, now, "disabled")).toEqual({
      error:
        "Checks for updates are off on this computer. In Life's Settings, open Updates and turn update checks on, then ask again.",
    });
    expect(requestHostUpdate(dir, now, "enabled")).toEqual({
      error: "The installed updater is not responding.",
    });

    // `updated` without check capability refuses until settled.
    write({
      at: now,
      capabilities: [],
      current: "0.15.0",
      phase: "updated",
      platform: "mac",
    });
    expect(requestHostUpdate(dir, now, "enabled")).toEqual({
      error: "Life is finishing the last update. Ask again in a minute.",
    });

    // `manual` and active phases refuse.
    write({ at: now, current: "0.14.0", phase: "manual", platform: "mac" });
    expect(requestHostUpdate(dir, now, "enabled")).toEqual({
      error: "Recovery needs attention on this computer.",
    });
    write({
      at: now,
      current: "0.14.0",
      phase: "downloading",
      platform: "mac",
    });
    expect(requestHostUpdate(dir, now, "enabled")).toEqual({
      error: "An update is already in progress.",
    });

    // Mac rolledBack requires confirmation on computer; Windows rolledBack allows phone or computer.
    write({
      at: now,
      current: "0.14.0",
      phase: "rolledBack",
      platform: "mac",
      target: "0.15.0",
    });
    expect(requestHostUpdate(dir, now, "enabled")).toEqual({
      confirmOn: "computer",
      state: "check_queued",
    });
    expect(takeHostUpdateCheck(dir, now + 1000)).toBe(true);
    // Consumed once.
    expect(takeHostUpdateCheck(dir, now + 1000)).toBe(false);

    write({
      at: now,
      current: "0.14.0",
      phase: "rolledBack",
      platform: "windows",
      target: "0.15.0",
    });
    expect(requestHostUpdate(dir, now, "enabled")).toEqual({
      confirmOn: "phone or computer",
      state: "check_queued",
    });
    // Stale or future check.json is consumed and rejected.
    expect(takeHostUpdateCheck(dir, now + MIN)).toBe(false);
    expect(existsSync(join(dir, "check.json"))).toBe(false);

    writeFileSync(join(dir, "check.json"), JSON.stringify(now + 100));
    expect(takeHostUpdateCheck(dir, now)).toBe(false);
    expect(existsSync(join(dir, "check.json"))).toBe(false);
  });
});
