import { expect, test } from "bun:test";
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

import {
  isSnapshotFailedCheck,
  listBackupSnapshots,
  matchesSnapshotId,
  restoreBackupSnapshot,
} from "./restore-snapshot";

const SNAP_NEW =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SNAP_OLD =
  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SNAP_VOICE =
  "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

test("matchesSnapshotId and isSnapshotFailedCheck handle 8-char backup.json prefixes against 64-char restic IDs", () => {
  expect(matchesSnapshotId(SNAP_NEW, "aaaaaaaa")).toBe(true);
  expect(matchesSnapshotId(SNAP_NEW, SNAP_NEW)).toBe(true);
  expect(matchesSnapshotId(SNAP_OLD, "aaaaaaaa")).toBe(false);

  const failedStatus = {
    bytes: 1000,
    okAt: "2026-12-28T09:00:00Z",
    snapshot: "aaaaaaaa",
    verifiedSnapshot: "bbbbbbbb",
    verifyError: "restic check exited 1",
  };
  expect(isSnapshotFailedCheck(SNAP_NEW, failedStatus)).toBe(true);
  expect(isSnapshotFailedCheck(SNAP_OLD, failedStatus)).toBe(false);
  expect(
    isSnapshotFailedCheck(SNAP_NEW, { ...failedStatus, verifyError: undefined })
  ).toBe(false);
});

test("listBackupSnapshots returns newest-first verified snapshots, excludes failed check, and handles no backup", async () => {
  expect(
    await listBackupSnapshots({
      readBackupTarget: () => Promise.resolve(undefined),
    })
  ).toEqual({
    hasBackup: false,
    repository: null,
    skippedUnverifiedCount: 0,
    snapshots: [],
  });

  const fakeExec = (args: string[]) => {
    if (args.includes("cat")) {
      return Promise.resolve({ code: 0, stderr: "", stdout: "{}" });
    }
    if (args.includes("life")) {
      return Promise.resolve({
        code: 0,
        stderr: "",
        stdout: JSON.stringify([
          { id: SNAP_OLD, time: "2026-12-27T09:00:00Z" },
          { id: SNAP_NEW, time: "2026-12-28T09:00:00Z" },
        ]),
      });
    }
    return Promise.resolve({
      code: 0,
      stderr: "",
      stdout: JSON.stringify([
        { id: SNAP_VOICE, time: "2026-12-27T08:30:00Z" },
      ]),
    });
  };

  const listed = await listBackupSnapshots({
    exec: fakeExec as never,
    readBackupStatus: () => ({
      bytes: 1000,
      okAt: "2026-12-28T09:00:00Z",
      snapshot: "aaaaaaaa",
      verifiedSnapshot: "bbbbbbbb",
      verifyError: "5% check failed",
    }),
    readBackupTarget: () =>
      Promise.resolve({ password: "secret", repository: "/tmp/repo" }),
    resticBin: "restic",
  });
  expect(listed).toEqual({
    hasBackup: true,
    repository: "/tmp/repo",
    skippedUnverifiedCount: 1,
    snapshots: [
      {
        hasVoiceSnapshot: true,
        id: SNAP_OLD,
        isLatest: true,
        time: "2026-12-27T09:00:00Z",
        voiceSnapshotId: SNAP_VOICE,
      },
    ],
  });
});

test("restoreBackupSnapshot refuses unconfirmed, missing, or failed-check snapshots without touching live data", async () => {
  await expect(
    restoreBackupSnapshot({ confirmed: false, snapshotId: SNAP_OLD })
  ).rejects.toThrow("Explicit confirmation");

  const fakeExec = (args: string[]) => {
    if (args.includes("cat")) {
      return Promise.resolve({ code: 0, stderr: "", stdout: "{}" });
    }
    if (args.includes("life")) {
      return Promise.resolve({
        code: 0,
        stderr: "",
        stdout: JSON.stringify([
          { id: SNAP_NEW, time: "2026-12-28T09:00:00Z" },
        ]),
      });
    }
    return Promise.resolve({ code: 0, stderr: "", stdout: "[]" });
  };
  const deps = {
    exec: fakeExec as never,
    inBackupTurn: <T>(fn: () => Promise<T>) => fn(),
    readBackupStatus: () => ({
      bytes: 1000,
      okAt: "2026-12-28T09:00:00Z",
      snapshot: "aaaaaaaa",
      verifyError: "check failed",
    }),
    readBackupTarget: () =>
      Promise.resolve({ password: "secret", repository: "/tmp/repo" }),
    resticBin: "restic",
  };
  await expect(
    restoreBackupSnapshot({ confirmed: true, snapshotId: SNAP_NEW }, deps)
  ).rejects.toThrow("didn't pass verification");
  await expect(
    restoreBackupSnapshot({ confirmed: true, snapshotId: SNAP_OLD }, deps)
  ).rejects.toThrow("didn't pass verification");
});

test("restoreBackupSnapshot swaps verified snapshot, manages gate/hooks/voice restart, and rolls back on failure", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-restore-snap-"));
  try {
    const install = {
      archive: join(root, "archive"),
      data: join(root, "data"),
      state: join(root, "state"),
    };
    const machineDir = join(root, "machine");
    const voiceSupport = join(root, "voice");
    for (const d of [
      install.archive,
      install.data,
      install.state,
      machineDir,
      voiceSupport,
    ]) {
      mkdirSync(d, { recursive: true });
    }
    writeFileSync(join(install.data, "live.txt"), "before");
    writeFileSync(join(install.state, "settings.json"), "{}");

    const events: string[] = [];
    const fakeExec = (args: string[]) => {
      if (args.includes("cat")) {
        return Promise.resolve({ code: 0, stderr: "", stdout: "{}" });
      }
      if (args.includes("snapshots")) {
        return Promise.resolve({
          code: 0,
          stderr: "",
          stdout: args.includes("life")
            ? JSON.stringify([{ id: SNAP_OLD, time: "2026-12-27T09:00:00Z" }])
            : "[]",
        });
      }
      if (args.includes("restore")) {
        const target = args[args.indexOf("--target") + 1] ?? "";
        const exp = join(target, "export");
        mkdirSync(join(exp, "data"), { recursive: true });
        mkdirSync(join(exp, "state"), { recursive: true });
        writeFileSync(
          join(exp, "manifest.json"),
          JSON.stringify({ format: 1 })
        );
        return Promise.resolve({ code: 0, stderr: "", stdout: "" });
      }
      return Promise.resolve({ code: 1, stderr: "unexpected", stdout: "" });
    };

    // 1. Failure during restore() rolls back live data and clears gate + restarts writers/voice.
    await expect(
      restoreBackupSnapshot(
        { confirmed: true, snapshotId: SNAP_OLD },
        {
          beforeSwap: () => {
            events.push("beforeSwap");
          },
          exec: fakeExec as never,
          inBackupTurn: <T>(fn: () => Promise<T>) => fn(),
          install,
          machineDir,
          memoryLockPath: join(root, "no.lock"),
          readBackupStatus: () => undefined,
          readBackupTarget: () =>
            Promise.resolve({ password: "secret", repository: "/tmp/repo" }),
          restartHelpers: () => {
            events.push("restartHelpers");
            return Promise.resolve();
          },
          resticBin: "restic",
          restore: () => Promise.reject(new Error("corrupt manifest")),
          stopHelpers: () => {
            events.push("stopHelpers");
            return Promise.resolve();
          },
          voicePaths: {
            helpers: root,
            resources: root,
            serverEnv: join(voiceSupport, "server.env"),
            support: voiceSupport,
          },
          voiceStart: () => {
            events.push("voiceStart");
            return Promise.resolve();
          },
        }
      )
    ).rejects.toThrow("corrupt manifest");
    expect(readFileSync(join(install.data, "live.txt"), "utf8")).toBe("before");
    expect(existsSync(join(machineDir, "move-gate.json"))).toBe(false);
    expect(events).toEqual([
      "stopHelpers",
      "beforeSwap",
      "restartHelpers",
      "voiceStart",
    ]);

    // 2. Successful restore replaces live data, rewrites backup repo, and restarts voice even without a voice snapshot.
    events.length = 0;
    const res = await restoreBackupSnapshot(
      { confirmed: true, snapshotId: SNAP_OLD },
      {
        afterSwap: () => {
          events.push("afterSwap");
        },
        beforeSwap: () => {
          events.push("beforeSwap");
        },
        exec: fakeExec as never,
        inBackupTurn: <T>(fn: () => Promise<T>) => fn(),
        install,
        machineDir,
        memoryLockPath: join(root, "no.lock"),
        readBackupStatus: () => undefined,
        readBackupTarget: () =>
          Promise.resolve({ password: "secret", repository: "/tmp/repo" }),
        restartHelpers: () => {
          events.push("restartHelpers");
          return Promise.resolve();
        },
        resticBin: "restic",
        restore: (_root, target = install) => {
          mkdirSync(target.data, { recursive: true });
          mkdirSync(target.state, { recursive: true });
          writeFileSync(join(target.data, "live.txt"), "restored");
          writeFileSync(join(target.state, "settings.json"), "{}");
          return Promise.resolve({ files: 42 } as never);
        },
        stopHelpers: () => {
          events.push("stopHelpers");
          return Promise.resolve();
        },
        voicePaths: {
          helpers: root,
          resources: root,
          serverEnv: join(voiceSupport, "server.env"),
          support: voiceSupport,
        },
        voiceStart: () => {
          events.push("voiceStart");
          return Promise.resolve();
        },
      }
    );
    expect(res).toMatchObject({
      lifeFiles: 42,
      restored: true,
      snapshotId: SNAP_OLD,
      voiceRestored: false,
      voiceSnapshotId: null,
    });
    expect(readFileSync(join(install.data, "live.txt"), "utf8")).toBe(
      "restored"
    );
    expect(
      JSON.parse(readFileSync(join(install.state, "settings.json"), "utf8"))
    ).toEqual({ backup: { repository: "/tmp/repo" } });
    expect(existsSync(join(machineDir, "move-gate.json"))).toBe(false);
    expect(events).toEqual([
      "stopHelpers",
      "beforeSwap",
      "afterSwap",
      "restartHelpers",
      "voiceStart",
    ]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
