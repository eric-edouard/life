import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDecipheriv, createHmac } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as files from "../../core/files";
import { sha256Of } from "../../core/hash";
import { releasePath, takeOwned } from "../../core/lock";
import { MACHINE_DIR, WINDOWS } from "../../core/platform";
import * as secret from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import { OWNER_WRITES } from "../../core/write-allowlists";
import { nightly } from "../night/nightly";
import {
  voicePathsHere,
  voiceRun,
  voiceServerLaunchOf,
  voiceStart,
} from "../processes/voice";
import { appAnswer } from "../status/app-answer";
import { supervisorOf } from "../windows/supervisor-loop";
import { backup } from "./backup";
import {
  changeCodeSaves,
  codeSavesPath,
  readCodeSaves,
  replaceVaultItems,
} from "./code-saves";
import { stage } from "./export";
import type { MoveDeps } from "./move";
import {
  discoverMoveSources,
  locateExportRoot,
  MAC_MOVE_STOP_JOBS,
  MoveError,
  moveStatus,
  prepareMove,
  repositoryPathOf,
  resumeMove,
  stopMacLaunchdWriters,
  waitForSupervisedStop,
} from "./move";
import {
  checkHostTakeover,
  clearMoveGate,
  hostIdPath,
  isMoveParked,
  isMovePreparing,
  isMoveRestoring,
  leasePathOf,
  parkedStatePath,
  readActiveHostLease,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
  writeMoveGate,
  writeParkedState,
} from "./move-lease";
import { readMoveReceipt } from "./move-receipt";
import { restoreFromMove } from "./move-restore";
import { beginMoveSwap } from "./move-swap";
import { restore } from "./restore";
import type { Install } from "./restore";

const temps: string[] = [];
const makeTemp = (prefix = "life-move-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const EMPTY_LEFT_OUT = {
  codex: "",
  embeddedT3: "",
  env: [],
  keychain: "",
  secrets: "",
};

/** Creates a minimal valid staged Life export folder matching `manifest.json` (`format: 1`). */
function makeFakeLifeExport(root: string, marker = "new-life-data") {
  mkdirSync(join(root, "data"), { recursive: true });
  mkdirSync(join(root, "state"), { recursive: true });
  mkdirSync(join(root, "archive"), { recursive: true });
  writeFileSync(join(root, "data", "marker.txt"), marker, "utf8");
  writeFileSync(
    join(root, "state", "settings.json"),
    JSON.stringify({
      backup: {
        password: "security find-generic-password -w",
        repository:
          "/Users/old-mac/Library/Mobile Documents/Life backup/restic",
      },
      owner: "test",
    }),
    "utf8"
  );
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({ files: [], format: 1 }),
    "utf8"
  );
}

/** Creates a minimal valid staged Voice export folder (`app: "lifelog"`). */
function makeFakeVoiceExport(root: string, marker = "new-voice-db") {
  mkdirSync(join(root, "audio"), { recursive: true });
  writeFileSync(join(root, "archive.sqlite"), marker, "utf8");
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({ app: "lifelog", files: {}, format: 1 }),
    "utf8"
  );
}

function handleFakeSnapshots(
  cmd: string[],
  opts: {
    lifeExportDir?: string;
    voiceExportDir?: string;
    lifeSnapId: string;
    voiceSnapId: string;
  }
) {
  if (cmd.includes("move-handoff")) {
    return { code: 0, stderr: "", stdout: "[]" };
  }
  const isVoice = cmd.includes("voice");
  const hasVoice =
    opts.voiceExportDir !== undefined && opts.voiceExportDir.length > 0;
  const hasLife =
    opts.lifeExportDir !== undefined && opts.lifeExportDir.length > 0;
  const list = isVoice
    ? hasVoice
      ? [{ id: opts.voiceSnapId, time: "2026-12-25T17:00:00Z" }]
      : []
    : hasLife
      ? [{ id: opts.lifeSnapId, time: "2026-12-25T17:00:00Z" }]
      : [];
  return { code: 0, stderr: "", stdout: JSON.stringify(list) };
}

function handleFakeRestore(
  cmd: string[],
  opts: {
    lifeExportDir?: string;
    voiceExportDir?: string;
    lifeSnapId: string;
    voiceSnapId: string;
  }
) {
  const snapId = cmd[2];
  const targetDir = cmd[cmd.indexOf("--target") + 1];
  if (targetDir === undefined || targetDir.length === 0) {
    return { code: 1, stderr: "missing target", stdout: "" };
  }
  // Life's own folder, never the system's temporary one, where a crash would leave it readable.
  expect(targetDir).toContain(join("move-staging", String(process.pid)));
  if (snapId === opts.lifeSnapId && opts.lifeExportDir !== undefined) {
    cpSync(
      opts.lifeExportDir,
      join(targetDir, "Users", "old", "backup-staging"),
      {
        recursive: true,
      }
    );
    return { code: 0, stderr: "", stdout: "" };
  }
  if (snapId === opts.voiceSnapId && opts.voiceExportDir !== undefined) {
    cpSync(opts.voiceExportDir, join(targetDir, "tmp", "voice-staging"), {
      recursive: true,
    });
    return { code: 0, stderr: "", stdout: "" };
  }
  return { code: 1, stderr: "snapshot not found", stdout: "" };
}

function blockRestic(
  repo: string,
  command: string,
  pid: number,
  execute: NonNullable<MoveDeps["exec"]>
) {
  const dir = join(repo, "locks");
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, Bun.SHA256.hash("lock", "hex"));
  writeFileSync(lock, "lock");
  const calls: string[][] = [];
  const run: NonNullable<MoveDeps["exec"]> = (cmd, opts) => {
    calls.push(cmd);
    const probe = cmd[1] === "cat" && cmd[2] === "lock";
    if (!probe && (cmd[1] !== command || !existsSync(lock))) {
      return execute(cmd, opts);
    }
    return Promise.resolve({
      code: probe ? 0 : 11,
      stderr: "locked",
      killed: null,
      timedOut: false,
      stdout: probe
        ? JSON.stringify({
            hostname: hostname(),
            pid,
            time: "2026-01-01T00:00:00Z",
            exclusive: true,
          })
        : "",
    });
  };
  return { run, calls, lock };
}

/** Builds a fake `exec` stub that simulates `restic` cat config, snapshots, backup, tag, and restore. */
function makeFakeResticExec(opts: {
  validKey?: string;
  lifeExportDir?: string;
  voiceExportDir?: string;
  lifeSnapId?: string;
  voiceSnapId?: string;
}) {
  const validKey = opts.validKey ?? "secret-recovery-key";
  const resolved = {
    lifeExportDir: opts.lifeExportDir,
    lifeSnapId: opts.lifeSnapId ?? "1111aaaa2222bbbb",
    voiceExportDir: opts.voiceExportDir,
    voiceSnapId: opts.voiceSnapId ?? "3333cccc4444dddd",
  };
  const calls: string[][] = [];

  const execRes = (r: { code: number; stderr: string; stdout: string }) =>
    Promise.resolve({ ...r, killed: null, timedOut: false });

  const fakeExec: NonNullable<MoveDeps["exec"]> = (cmd, runOpts) => {
    calls.push(cmd);
    if (runOpts?.env?.RESTIC_PASSWORD !== validKey) {
      return execRes({
        code: 1,
        stderr: "wrong password or no key found",
        stdout: "",
      });
    }
    switch (cmd[1] ?? "") {
      case "cat":
        return execRes({
          code: 0,
          stderr: "",
          stdout: '{"id":"repo"}',
        });
      case "backup":
        return execRes({
          code: 0,
          stderr: "",
          stdout: `${JSON.stringify({ message_type: "summary", snapshot_id: "raw-voice-snap-1" })}\n`,
        });
      case "check":
        return execRes({
          code: 0,
          stderr: "",
          stdout: "",
        });
      case "tag":
        return execRes({
          code: 0,
          stderr: "",
          stdout: `${JSON.stringify({ new_snapshot_id: resolved.voiceSnapId })}\n`,
        });
      case "snapshots":
        return execRes(handleFakeSnapshots(cmd, resolved));
      case "restore":
        return execRes(handleFakeRestore(cmd, resolved));
      default:
        return execRes({
          code: 1,
          stderr: `unexpected cmd: ${cmd.join(" ")}`,
          stdout: "",
        });
    }
  };

  return { calls, fakeExec };
}

// Release the simulated writer only when Move actually waits for it under its gate.
function holdSave(machine: string, gated: (dir: string) => boolean) {
  const path = join(machine, "code-saves.lock");
  const owner = takeOwned(path);
  if (owner === null) throw new Error("Missing test lock");
  let drained = false;
  const wait = spyOn(Atomics, "wait").mockImplementation(() => {
    drained = gated(machine);
    releasePath(path, owner);
    wait.mockRestore();
    return "ok";
  });
  return () => {
    wait.mockRestore();
    expect(drained).toBe(true);
  };
}

test("a restoring, parked or taken-over host refuses new saves", () => {
  const state = makeTemp();
  const machine = makeTemp();
  const repo = join(makeTemp(), "restic");
  const save = () =>
    changeCodeSaves(
      { vault: "a".repeat(64), remove: "b".repeat(32) },
      state,
      machine
    );
  writeMoveGate("restoring", machine);
  expect(save).toThrow();
  clearMoveGate("restoring", machine);
  writeFileSync(parkedStatePath(machine), "damaged");
  expect(save).toThrow();
  rmSync(parkedStatePath(machine));
  const before = settings().backup;
  try {
    setSettings({ backup: { password: "printf synthetic", repository: repo } });
    writeActiveHostLease(repo, {
      hostId: "other-computer-9999",
      platform: "win32",
      state: "active",
      updatedAt: "2026-12-25T17:00:00.000Z",
      version: 1,
    });
    expect(save).toThrow();
    expect(isMoveParked(machine)).toBe(true);
    expect(readCodeSaves(state)).toBeNull();
  } finally {
    setSettings({ backup: before ?? null });
  }
});

describe("discoverMoveSources & locateExportRoot", () => {
  test("discovers existing restic repos across cloud + custom folders and reads lease without password", () => {
    const cloud = makeTemp("life-cloud-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    writeActiveHostLease(repo, {
      hostId: "host-mac-mini-1234",
      lifeSnapshotId: "snap-life-1",
      parkedAt: "2026-12-25T17:00:00.000Z",
      platform: "darwin",
      state: "parked",
      updatedAt: "2026-12-25T17:00:00.000Z",
      version: 1,
    });

    const found = discoverMoveSources([cloud], {
      cloudFolders: () => [{ name: "iCloud Drive", path: cloud }],
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.hasConfig).toBe(true);
    expect(found[0]?.activeHost?.state).toBe("parked");
    expect(found[0]?.activeHost?.hostId).toBe("host-mac-mini-1234");
  });

  test("discovery identifies only a matching active lease without creating or repairing identity", () => {
    const machineDir = makeTemp("life-machine-");
    const path = hostIdPath(machineDir);
    const cloud = makeTemp("life-cloud-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    const discover = () =>
      discoverMoveSources([cloud], { cloudFolders: () => [], machineDir })[0];
    const lease = {
      hostId: "this-computer",
      platform: "win32",
      state: "active",
      updatedAt: "2026-12-25T17:00:00.000Z",
      version: 1,
    } as const;
    writeActiveHostLease(repo, lease);
    expect(discover()).not.toHaveProperty("isActiveHere");
    expect(existsSync(path)).toBe(false);
    for (const id of ["bad", "another-computer"]) {
      writeFileSync(path, id);
      expect(discover()).not.toHaveProperty("isActiveHere");
      expect(readFileSync(path, "utf8")).toBe(id);
    }
    writeFileSync(path, `${lease.hostId}\n`);
    expect(discover()).toMatchObject({ activeHost: lease, isActiveHere: true });
    rmSync(path);
    mkdirSync(path);
    expect(discover()).not.toHaveProperty("isActiveHere");
    expect(lstatSync(path).isDirectory()).toBe(true);
    rmSync(path, { recursive: true });
    const target = join(machineDir, "target");
    if (WINDOWS) mkdirSync(target);
    else writeFileSync(target, lease.hostId);
    symlinkSync(target, path, WINDOWS ? "junction" : "file");
    expect(discover()).not.toHaveProperty("isActiveHere");
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
  });

  test("locateExportRoot picks shallowest valid manifest and ignores nested project manifests", () => {
    const root = makeTemp("life-locate-");
    const exportDir = join(root, "Users", "owner", "backup-staging");
    makeFakeLifeExport(exportDir);
    const nestedProject = join(exportDir, "state", "projects", "demo");
    mkdirSync(join(nestedProject, "data"), { recursive: true });
    mkdirSync(join(nestedProject, "state"), { recursive: true });
    writeFileSync(
      join(nestedProject, "manifest.json"),
      JSON.stringify({ format: 1 }),
      "utf8"
    );

    expect(locateExportRoot(root, "life")).toBe(exportDir);
  });

  test("locateExportRoot rejects missing or ambiguous roots", () => {
    const empty = makeTemp("life-empty-");
    expect(() => locateExportRoot(empty, "life")).toThrow(MoveError);

    const ambig = makeTemp("life-ambig-");
    makeFakeLifeExport(join(ambig, "a"));
    makeFakeLifeExport(join(ambig, "b"));
    expect(() => locateExportRoot(ambig, "life")).toThrow(/ambiguous/i);
  });
});

describe("prepareMove & resumeMove", () => {
  test("locked Move preflight recovers a dead local owner before stopping helpers and refuses a live one", async () => {
    for (const live of [true, false]) {
      const repo = makeTemp();
      const machineDir = makeTemp();
      writeFileSync(join(repo, "config"), "config");
      const blocked = blockRestic(
        repo,
        "cat",
        live ? process.pid : 2147483647,
        makeFakeResticExec({ validKey: "pw" }).fakeExec
      );
      let stopped = false;
      await expect(
        prepareMove({
          machineDir,
          exec: blocked.run,
          resticBin: "bundled-restic",
          readBackupTarget: () =>
            Promise.resolve({ repository: repo, password: "pw" }),
          notifyPhoneHostMoving: () => Promise.resolve(false),
          stopHelpers: () => {
            stopped = true;
            return Promise.resolve();
          },
          restartHelpers: () => Promise.resolve(),
          backup: () =>
            Promise.resolve({ state: "failed", error: "stop here", at: "now" }),
        })
      ).rejects.toMatchObject({
        code: live ? "backup_not_ready" : "backup_failed",
      });
      expect(stopped).toBe(!live);
      expect(existsSync(blocked.lock)).toBe(live);
      expect(blocked.calls[0]).toEqual(["bundled-restic", "cat", "config"]);
      expect(blocked.calls).toHaveLength(live ? 2 : 3);
    }
  });

  test("refuses prepareMove when no backup is configured or unreachable", async () => {
    const machineDir = makeTemp("life-machine-");
    await expect(
      prepareMove({
        machineDir,
        readBackupTarget: () => Promise.resolve(undefined),
      })
    ).rejects.toMatchObject({ code: "no_backup" });

    const repo = join(makeTemp("life-repo-"), "Life backup", "restic");
    await expect(
      prepareMove({
        isBackupReady: () => Promise.resolve(false),
        machineDir,
        readBackupTarget: () =>
          Promise.resolve({ password: "pw", repository: repo }),
      })
    ).rejects.toMatchObject({ code: "backup_not_ready" });
    expect(isMoveParked(machineDir)).toBe(false);
  });

  test("refuses prepareMove if another computer is active, or if backup() fails", async () => {
    const machineDir = makeTemp("life-machine-");
    const repo = join(makeTemp("life-repo-"), "Life backup", "restic");
    writeActiveHostLease(repo, {
      hostId: "other-computer-9999",
      platform: "win32",
      state: "active",
      updatedAt: "2026-12-25T17:00:00.000Z",
      version: 1,
    });
    await expect(
      prepareMove({
        isBackupReady: () => Promise.resolve(true),
        machineDir,
        readBackupTarget: () =>
          Promise.resolve({ password: "pw", repository: repo }),
      })
    ).rejects.toMatchObject({ code: "active_elsewhere" });

    const repo2 = join(makeTemp("life-repo2-"), "Life backup", "restic");
    await expect(
      prepareMove({
        backup: () =>
          Promise.resolve({
            at: "2026-12-25T17:00:00.000Z",
            error: "disk full",
            state: "failed",
          }),
        isBackupReady: () => Promise.resolve(true),
        machineDir,
        readBackupTarget: () =>
          Promise.resolve({ password: "pw", repository: repo2 }),
      })
    ).rejects.toMatchObject({ code: "backup_failed" });
    expect(isMoveParked(machineDir)).toBe(false);
    expect(readActiveHostLease(repo2)).toBeUndefined();
  });

  test("prepareMove snapshots Life + Voice, stops Voice, parks host; resumeMove unparks or refuses if claimed elsewhere", async () => {
    const machineDir = makeTemp("life-machine-");
    const repo = join(makeTemp("life-repo-"), "Life backup", "restic");
    const voiceSupport = makeTemp("life-voice-");
    writeFileSync(join(voiceSupport, "archive.sqlite"), "voice-bytes", "utf8");
    let voiceStopped = false;
    const { fakeExec } = makeFakeResticExec({ validKey: "pw" });

    const drained = holdSave(machineDir, isMovePreparing);
    const prepared = await prepareMove({
      backup: () => {
        drained();
        return Promise.resolve({
          at: "2026-12-25T17:00:00.000Z",
          snapshotId: "life-snap-999",
          state: "ok",
        });
      },
      exec: fakeExec,
      isBackupReady: () => Promise.resolve(true),
      machineDir,
      platform: "darwin",
      readBackupTarget: () =>
        Promise.resolve({ password: "pw", repository: repo }),
      resticBin: "restic",
      stopVoice: () => {
        voiceStopped = true;
        return Promise.resolve();
      },
      voiceExport: (staging) => {
        expect(staging).toStartWith(join(machineDir, "move-staging"));
        makeFakeVoiceExport(staging);
        return Promise.resolve();
      },
      voicePaths: {
        helpers: voiceSupport,
        resources: voiceSupport,
        serverEnv: join(voiceSupport, "server.env"),
        support: voiceSupport,
      },
    });

    expect(voiceStopped).toBe(true);
    expect(prepared.lifeSnapshotId).toBe("life-snap-999");
    expect(prepared.voiceSnapshotId).toBe("3333cccc4444dddd");
    expect(isMoveParked(machineDir)).toBe(true);
    expect(readActiveHostLease(repo)?.state).toBe("parked");

    // If another host claims the lease meanwhile, resumeMove must refuse.
    writeActiveHostLease(repo, {
      hostId: "new-mac-mini-8888",
      platform: "darwin",
      state: "active",
      updatedAt: "2026-12-25T18:00:00.000Z",
      version: 1,
    });
    await expect(
      resumeMove({ machineDir, platform: "darwin" })
    ).rejects.toThrow(MoveError);
    expect(isMoveParked(machineDir)).toBe(true);

    // When still owned by this host, resumeMove succeeds cleanly.
    writeActiveHostLease(repo, {
      hostId: prepared.hostId,
      parkedAt: prepared.parkedAt,
      platform: "darwin",
      state: "parked",
      updatedAt: prepared.parkedAt,
      version: 1,
    });
    const resumed = await resumeMove({ machineDir, platform: "darwin" });
    expect(resumed.hostId).toBe(prepared.hostId);
    expect(isMoveParked(machineDir)).toBe(false);
    expect(readActiveHostLease(repo)?.state).toBe("active");
    expect(
      moveStatus({ isSetUp: () => true, machineDir, platform: "darwin" }).parked
    ).toBeNull();
  });
});

describe("recordings that wait in the holding store", () => {
  const prepareOver = (support: string, isBackedUp: boolean) => {
    const machineDir = makeTemp("life-machine-");
    const repository = join(makeTemp("life-repo-"), "Life backup", "restic");
    const restarts: boolean[] = [];
    const prepared = prepareMove({
      restartHelpers: () => {
        restarts.push(isMovePreparing(machineDir));
        return Promise.resolve();
      },
      backup: () =>
        Promise.resolve(
          isBackedUp
            ? {
                at: "2026-12-28T17:00:00.000Z",
                snapshotId: "life-snap",
                state: "ok",
              }
            : {
                at: "2026-12-28T17:00:00.000Z",
                error: "disk full",
                state: "failed",
              }
        ),
      exec: makeFakeResticExec({ validKey: "pw" }).fakeExec,
      isBackupReady: () => Promise.resolve(true),
      machineDir,
      notifyPhoneHostMoving: () => Promise.resolve(true),
      platform: "darwin",
      readBackupTarget: () => Promise.resolve({ password: "pw", repository }),
      resticBin: "restic",
      stopVoice: () => Promise.resolve(),
      voiceExport: (staging) => {
        // Still there: until the backups are saved the move may fail.
        expect(existsSync(join(support, "holding.sqlite"))).toBe(true);
        makeFakeVoiceExport(staging);
        return Promise.resolve();
      },
      voicePaths: {
        helpers: support,
        resources: support,
        serverEnv: join(support, "server.env"),
        support,
      },
    });
    return { machineDir, prepared, repository, restarts };
  };
  const voiceFolder = () => {
    const support = makeTemp("life-voice-");
    mkdirSync(join(support, "holding", "pages", "pendant"), {
      recursive: true,
    });
    for (const name of [
      "archive.sqlite",
      "holding.sqlite",
      "holding.sqlite-wal",
      join("holding", "a.ogg"),
      join("holding", "pages", "pendant", "0-a.bin"),
    ]) {
      writeFileSync(join(support, name), "x");
    }
    return support;
  };

  test("holding cleanup failure restarts writers only after successful Resume", async () => {
    for (const claimed of [false, true]) {
      const { machineDir, repository, prepared, restarts } = prepareOver(
        voiceFolder(),
        true
      );
      using failure = spyOn(files, "onceReleased").mockImplementationOnce(
        () => {
          if (claimed) {
            writeActiveHostLease(repository, {
              hostId: "remote-host",
              state: "active",
              platform: "win32",
              updatedAt: "2026-12-29T00:00:00Z",
              version: 1,
            });
          }
          return Promise.reject(new Error("holding cleanup failed"));
        }
      );
      await expect(prepared).rejects.toMatchObject(
        claimed ? { code: "active_elsewhere" } : { code: "voice_backup_failed" }
      );
      expect(readActiveHostLease(repository)?.hostId).toBe(
        claimed ? "remote-host" : readOrCreateHostId(machineDir)
      );
      expect(isMovePreparing(machineDir)).toBe(false);
      expect(isMoveParked(machineDir)).toBe(claimed);
      expect(failure).toHaveBeenCalledTimes(1);
      expect(restarts).toEqual(claimed ? [] : [false]);
    }
  });

  test("a parked computer keeps none of them, and all else", async () => {
    const support = voiceFolder();
    const { machineDir, prepared } = prepareOver(support, true);
    await prepared;
    expect(isMoveParked(machineDir)).toBe(true);
    expect(readdirSync(support)).toEqual(["archive.sqlite"]);
  });

  test("a move that fails at the backup leaves them where they wait", async () => {
    const support = voiceFolder();
    const { machineDir, prepared } = prepareOver(support, false);
    await expect(prepared).rejects.toMatchObject({ code: "backup_failed" });
    expect(isMoveParked(machineDir)).toBe(false);
    expect(readdirSync(support)).toHaveLength(4);
    expect(existsSync(join(support, "holding", "a.ogg"))).toBe(true);
  });

  test.skipIf(process.platform === "win32")(
    "a computer that can't delete them isn't parked",
    async () => {
      const support = voiceFolder();
      chmodSync(join(support, "holding"), 0o500);
      try {
        const { machineDir, prepared, repository } = prepareOver(support, true);
        await expect(prepared).rejects.toMatchObject({
          code: "voice_backup_failed",
        });
        expect(isMoveParked(machineDir)).toBe(false);
        expect(readActiveHostLease(repository)?.state).toBe("active");
        expect(existsSync(join(support, "holding.sqlite"))).toBe(true);
        expect(existsSync(join(support, "holding.sqlite-wal"))).toBe(true);
        expect(existsSync(join(support, "holding", "a.ogg"))).toBe(true);
        expect(existsSync(join(support, "holding.deleting"))).toBe(false);
        expect(existsSync(join(support, "holding.sqlite.deleting"))).toBe(
          false
        );
        expect(existsSync(join(support, "holding.sqlite-wal.deleting"))).toBe(
          false
        );
      } finally {
        for (const name of ["holding", "holding.deleting"]) {
          const path = join(support, name);
          if (existsSync(path)) chmodSync(path, 0o700);
        }
      }
    }
  );

  test("holding.sqlite removal failure rolls back holding.deleting to holding and preserves all held audio", async () => {
    const support = voiceFolder();
    const realOnceReleased = files.onceReleased;
    let calls = 0;
    let sawRenamed = false;
    let sawAudioMoved = false;
    using spy = spyOn(files, "onceReleased").mockImplementation((act, ms) => {
      calls += 1;
      if (calls === 2) {
        // Rename to holding.deleting already happened before holding.sqlite removal is attempted.
        sawRenamed = !existsSync(join(support, "holding"));
        sawAudioMoved = existsSync(join(support, "holding.deleting", "a.ogg"));
        return Promise.reject(new Error("holding.sqlite locked"));
      }
      return realOnceReleased(act, ms);
    });
    const { machineDir, prepared, repository } = prepareOver(support, true);
    await expect(prepared).rejects.toMatchObject({
      code: "voice_backup_failed",
    });
    expect(sawRenamed).toBe(true);
    expect(sawAudioMoved).toBe(true);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(isMoveParked(machineDir)).toBe(false);
    expect(readActiveHostLease(repository)?.state).toBe("active");
    expect(existsSync(join(support, "holding.deleting"))).toBe(false);
    expect(existsSync(join(support, "holding", "a.ogg"))).toBe(true);
    expect(
      existsSync(join(support, "holding", "pages", "pendant", "0-a.bin"))
    ).toBe(true);
    expect(existsSync(join(support, "holding.sqlite"))).toBe(true);
    expect(existsSync(join(support, "holding.sqlite-wal"))).toBe(true);
  });

  test("a move that can't say in the cloud folder that this computer is parked leaves them too", async () => {
    const support = voiceFolder();
    const { machineDir, prepared, repository } = prepareOver(support, true);
    // A folder where the lease goes: it can't be written.
    mkdirSync(join(leasePathOf(repository), "x"), { recursive: true });
    await expect(prepared).rejects.toThrow();
    expect(isMoveParked(machineDir)).toBe(false);
    expect(existsSync(join(support, "holding", "a.ogg"))).toBe(true);
  });

  test("on Windows a move from the command line waits until the voice server is stopped, or gives up", async () => {
    const answers = [true, true, false];
    let slept = 0;
    const sleep = () => {
      slept += 1;
      return Promise.resolve();
    };
    await waitForSupervisedStop(
      () => Promise.resolve(answers.shift() ?? false),
      sleep
    );
    expect(slept).toBe(2);
    await expect(
      waitForSupervisedStop(() => Promise.resolve(true), sleep)
    ).rejects.toMatchObject({ code: "backup_failed" });
  });

  test("a folder of that name without the store's file isn't Life's to delete", async () => {
    const support = makeTemp("life-voice-");
    mkdirSync(join(support, "holding"));
    writeFileSync(join(support, "holding", "notes.txt"), "x");
    await prepareOver(support, true).prepared;
    expect(readdirSync(join(support, "holding"))).toEqual(["notes.txt"]);
  });
});

describe("Move recovery key rollback", () => {
  function fixture(previous?: Buffer, blockedCommand?: string) {
    const folder = makeTemp();
    const repo = repositoryPathOf(folder);
    mkdirSync(repo, { recursive: true });
    const lifeExportDir = makeTemp();
    makeFakeLifeExport(lifeExportDir);
    const { fakeExec, calls } = makeFakeResticExec({
      lifeExportDir,
      validKey: "incoming",
    });
    const machineDir = makeTemp();
    const install = {
      archive: makeTemp(),
      data: makeTemp(),
      state: makeTemp(),
    };
    const blocked =
      blockedCommand !== undefined
        ? blockRestic(repo, blockedCommand, 2147483647, fakeExec)
        : undefined;
    const key = join(install.state, "backup.key");
    const marker = join(install.data, "marker.txt");
    if (previous !== undefined) {
      writeFileSync(key, previous);
      writeFileSync(marker, "prior");
      writeParkedState(
        {
          hostId: readOrCreateHostId(machineDir),
          parkedAt: "2026-12-25T16:00:00.000Z",
          repository: repo,
          version: 1,
        },
        machineDir
      );
    }
    const run = (duringRestore?: () => void, takeover = false) =>
      restoreFromMove(
        { folder, key: "incoming", takeover },
        {
          exec: blocked?.run ?? fakeExec,
          install,
          machineDir,
          isSetUp: () => previous !== undefined,
          resticBin: "restic",
          restore: () => {
            mkdirSync(install.data, { recursive: true });
            writeFileSync(marker, "restored");
            duringRestore?.();
            return Promise.resolve({
              files: 1,
              kept: null,
              leftOut: EMPTY_LEFT_OUT,
              notRestored: null,
            });
          },
        }
      );
    return {
      blocked,
      calls,
      key,
      repo,
      marker,
      machineDir,
      run,
      stateDir: install.state,
    };
  }

  test("Move restore recovers a dead lock during config or unpack", async () => {
    for (const command of ["cat", "restore"]) {
      const { blocked, run, marker } = fixture(undefined, command);
      await run();
      expect(readFileSync(marker, "utf8")).toBe("restored");
      expect(blocked?.calls.filter((cmd) => cmd[2] === "lock")).toHaveLength(1);
    }
  });

  test("lease refusal restores prior bytes or absence and permits retry", async () => {
    for (const previous of [
      undefined,
      Buffer.alloc(0),
      Buffer.from([255, 32, 13, 10]),
    ]) {
      const { key, repo, marker, machineDir, run } = fixture(previous);
      const lease = leasePathOf(repo);
      const write = secret.writePrivate;
      const spy = spyOn(secret, "writePrivate").mockImplementation(
        (path, value) => {
          write(path, value);
          if (path === key && value === "incoming") mkdirSync(lease);
        }
      );
      try {
        await expect(run()).rejects.toThrow();
      } finally {
        spy.mockRestore();
      }
      expect(isMoveRestoring(machineDir)).toBe(false);
      expect(existsSync(key) ? readFileSync(key) : undefined).toEqual(previous);
      expect(
        existsSync(marker) ? readFileSync(marker, "utf8") : undefined
      ).toBe(previous === undefined ? undefined : "prior");
      expect(isMoveParked(machineDir)).toBe(previous !== undefined);
      rmSync(lease, { recursive: true });
      await run();
      expect(readFileSync(key, "utf8")).toBe("incoming");
      expect(readFileSync(marker, "utf8")).toBe("restored");
    }
  });

  test("failed unpark restores the local key even after the host claimed the lease", async () => {
    const { key, repo, machineDir, marker, run } = fixture(
      Buffer.from("prior-key")
    );
    const parked = parkedStatePath(machineDir);
    rmSync(parked);
    mkdirSync(parked);
    await expect(run()).rejects.toThrow();
    expect(readActiveHostLease(repo)?.state).toBe("active");
    expect(readFileSync(key, "utf8")).toBe("prior-key");
    expect(readFileSync(marker, "utf8")).toBe("prior");
    expect(isMoveRestoring(machineDir)).toBe(false);
  });

  test("same snapshots after failed unpark require an offline key check and unchanged ownership", async () => {
    const { machineDir, key, stateDir, repo, run } = fixture(
      Buffer.from("bad")
    );
    const path = parkedStatePath(machineDir);
    const hostId = readOrCreateHostId(machineDir);
    const settings = join(stateDir, "settings.json");
    const backup = { repository: repo };
    writeFileSync(settings, JSON.stringify({ backup }));
    writeFileSync(join(repo, "config"), "config");
    rmSync(path);
    mkdirSync(path);
    await expect(run()).rejects.toThrow("Move Life back here");
    const claimed = readActiveHostLease(repo);
    expect(claimed?.lifeSnapshotId).toBe("1111aaaa2222bbbb");
    rmSync(path, { recursive: true });
    writeParkedState(
      {
        hostId,
        repository: repo,
        version: 1,
        lifeSnapshotId: "1111aaaa2222bbbb",
        parkedAt: "2026-12-25T16:00:00.000Z",
      },
      machineDir
    );
    let checks = 0;
    let timedOut = false;
    let changed = false;
    const exec: NonNullable<MoveDeps["exec"]> = (args, options) => {
      checks++;
      expect(args).toEqual([
        "restic",
        "--no-cache",
        "--no-lock",
        "cat",
        "config",
      ]);
      expect(options?.timeout).toBe(10000);
      expect(options?.stdin).toBeUndefined();
      expect(options?.env?.RESTIC_REPOSITORY).toBe(repo);
      expect(
        Object.keys(options?.env ?? {})
          .filter((k) => k.startsWith("RESTIC_"))
          .sort()
      ).toEqual(["RESTIC_PASSWORD", "RESTIC_REPOSITORY"]);
      if (changed)
        writeActiveHostLease(repo, {
          hostId: "new-owner",
          platform: "win32",
          version: 1,
          state: "active",
          updatedAt: "2026-12-29T00:00:00Z",
        });
      return Promise.resolve({
        code: options?.env?.RESTIC_PASSWORD === "incoming" ? 0 : 1,
        killed: null,
        timedOut,
        stdout: "",
        stderr: "",
      });
    };
    const resume = () =>
      resumeMove({ machineDir, stateDir, exec, resticBin: "restic" });
    await expect(resume()).rejects.toThrow("Move Life back here");
    expect(readFileSync(key, "utf8")).toBe("bad");
    writeFileSync(key, "incoming\n");
    for (const invalid of [
      { ...backup, password: "never-run" },
      { repository: stateDir },
      { ...backup, off: true },
    ]) {
      writeFileSync(settings, JSON.stringify({ backup: invalid }));
      await expect(resume()).rejects.toThrow("Move Life back here");
    }
    expect(checks).toBe(1);
    writeFileSync(settings, JSON.stringify({ backup }));
    timedOut = true;
    await expect(resume()).rejects.toThrow("Move Life back here");
    expect(readActiveHostLease(repo)).toEqual(claimed);
    timedOut = false;
    changed = true;
    await expect(resume()).rejects.toThrow();
    expect(readActiveHostLease(repo)?.hostId).toBe("new-owner");
    expect(isMoveParked(machineDir)).toBe(true);
    changed = false;
    if (!claimed) throw new Error("Missing test claim");
    writeActiveHostLease(repo, claimed);
    await resume();
    expect(checks).toBe(4);
    expect(isMoveParked(machineDir)).toBe(false);
  });

  test("failed unpark blocks stale Resume on both computers but permits restore retry", async () => {
    const { repo, machineDir, run, marker } = fixture(Buffer.from("prior"));
    const other = makeTemp();
    const hostId = readOrCreateHostId(other);
    const parkedAt = "2026-12-26T00:00:00.000Z";
    writeParkedState({ hostId, parkedAt, repository: repo, version: 1 }, other);
    writeActiveHostLease(repo, {
      hostId,
      platform: "win32",
      state: "parked",
      updatedAt: parkedAt,
      version: 1,
    });
    const path = parkedStatePath(machineDir);
    const saved = readFileSync(path);
    rmSync(path);
    mkdirSync(path);
    await expect(run()).rejects.toThrow();
    const claimed = readActiveHostLease(repo);
    expect(claimed?.hostId).toBe(readOrCreateHostId(machineDir));
    expect(
      checkHostTakeover({ machineDir: other, repository: repo }).stopped
    ).toBe(true);
    await expect(resumeMove({ machineDir: other })).rejects.toMatchObject({
      code: "active_elsewhere",
    });
    expect(
      checkHostTakeover({ machineDir: makeTemp(), repository: repo })
    ).toMatchObject({ reason: "taken_over", stopped: true });
    rmSync(path, { recursive: true });
    for (const contents of ["damaged", saved]) {
      writeFileSync(path, contents);
      await expect(
        resumeMove({ machineDir, readBackupRepository: () => repo })
      ).rejects.toMatchObject({ code: "parked_damaged" });
      expect(checkHostTakeover({ machineDir, repository: repo }).stopped).toBe(
        true
      );
      expect(readActiveHostLease(repo)).toEqual(claimed);
    }
    await run();
    expect(readFileSync(marker, "utf8")).toBe("restored");
    expect(checkHostTakeover({ machineDir, repository: repo }).stopped).toBe(
      false
    );
  });

  test("Resume preserves matching retries and refuses a different Voice snapshot", async () => {
    const { repo, machineDir } = fixture(Buffer.from("prior"));
    const active = {
      hostId: readOrCreateHostId(machineDir),
      platform: "darwin",
      state: "active",
      updatedAt: "2026-12-26T00:00:00.000Z",
      version: 1,
    } as const;
    writeActiveHostLease(repo, { ...active, voiceSnapshotId: "new-voice" });
    await expect(resumeMove({ machineDir })).rejects.toMatchObject({
      code: "parked_damaged",
    });
    writeActiveHostLease(repo, active);
    await resumeMove({ machineDir, stateDir: makeTemp() });
    expect(isMoveParked(machineDir)).toBe(false);
  });

  test("unreadable ownership cannot be replaced by Resume or restore", async () => {
    const { repo, machineDir, run } = fixture(Buffer.from("prior"));
    for (const invalid of ["{", '{"version":2}']) {
      writeFileSync(leasePathOf(repo), invalid);
      await expect(resumeMove({ machineDir })).rejects.toMatchObject({
        code: "restore_failed",
      });
      await expect(run()).rejects.toMatchObject({ code: "restore_failed" });
      expect(readFileSync(leasePathOf(repo), "utf8")).toBe(invalid);
    }
  });

  test("takeover cannot overwrite a lease that changed during restore", async () => {
    const { repo, marker, key, run } = fixture(Buffer.from("prior"));
    const lease = leasePathOf(repo);
    const active = {
      hostId: "previous-host",
      platform: "win32",
      state: "active",
      updatedAt: "2026-12-26T00:00:00.000Z",
      version: 1,
    } as const;
    for (const state of ["active", "parked", "lost", "unreadable"] as const) {
      writeActiveHostLease(repo, active);
      const change = () => {
        if (state === "lost") return rmSync(lease);
        if (state === "unreadable") return writeFileSync(lease, "{");
        writeActiveHostLease(repo, { ...active, hostId: "newer-owner", state });
      };
      const spy = spyOn(secret, "writePrivate");
      try {
        await expect(run(change, true)).rejects.toMatchObject({
          code: "restore_failed",
        });
        expect(spy).not.toHaveBeenCalledWith(key, "incoming");
      } finally {
        spy.mockRestore();
      }
      expect(readActiveHostLease(repo)?.hostId).toBe(
        state === "lost" || state === "unreadable" ? undefined : "newer-owner"
      );
      expect(readFileSync(marker, "utf8")).toBe("prior");
    }
  });

  test("refuses a directory, link or dangling link without touching its target", async () => {
    const { calls, key, marker, run } = fixture();
    mkdirSync(key);
    await expect(run()).rejects.toThrow("regular file");
    rmSync(key, { recursive: true });
    const target = makeTemp();
    const sentinel = join(target, "sentinel");
    writeFileSync(sentinel, "untouched");
    symlinkSync(target, key, "junction");
    await expect(run()).rejects.toThrow("regular file");
    expect(readFileSync(sentinel, "utf8")).toBe("untouched");
    rmSync(target, { recursive: true });
    await expect(run()).rejects.toThrow("regular file");
    expect(calls).toHaveLength(0);
    expect(lstatSync(key).isSymbolicLink()).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("restore rechecks a key path replaced while unpacking", async () => {
    const { key, repo, run } = fixture();
    await expect(run(() => mkdirSync(key))).rejects.toThrow("backup.key");
    expect(lstatSync(key).isDirectory()).toBe(true);
    expect(readActiveHostLease(repo)).toBeUndefined();
  });

  test("a key rollback error preserves the lease failure and still rolls back data", async () => {
    const { key, repo, marker, machineDir, run } = fixture(
      Buffer.from("prior-key")
    );
    const write = secret.writePrivate;
    const failure = new Error("rollback blocked");
    const spy = spyOn(secret, "writePrivate").mockImplementation(
      (path, value) => {
        if (path === key && typeof value !== "string") throw failure;
        write(path, value);
        if (path === key) mkdirSync(leasePathOf(repo));
      }
    );
    try {
      const error = await run().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AggregateError);
      if (!(error instanceof AggregateError)) throw error;
      expect(error.errors).toEqual([expect.any(Error), failure]);
      expect(error.message).not.toContain("prior-key");
      expect(error.message).not.toContain("incoming");
      expect(readFileSync(marker, "utf8")).toBe("prior");
      expect(isMoveRestoring(machineDir)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("restoreFromMove", () => {
  test("restores onto a fresh install, rewrites settings.backup for target OS, and enforces active_elsewhere unless --takeover", async () => {
    const cloud = makeTemp("life-cloud-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    const lifeExport = makeTemp("life-exp-");
    const voiceExport = makeTemp("voice-exp-");
    makeFakeLifeExport(lifeExport, "fresh-data");
    makeFakeVoiceExport(voiceExport, "fresh-voice");

    const machineDir = makeTemp("life-machine-");
    const targetRoot = makeTemp("life-target-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    const voiceSupport = join(targetRoot, "voice");
    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: lifeExport,
      validKey: "my-key",
      voiceExportDir: voiceExport,
    });

    // Active elsewhere without --takeover must refuse.
    writeActiveHostLease(repo, {
      hostId: "dead-old-mac-7777",
      platform: "darwin",
      state: "active",
      updatedAt: "2026-12-25T16:00:00.000Z",
      version: 1,
    });
    await expect(
      restoreFromMove(
        { folder: cloud, key: "my-key" },
        {
          exec: fakeExec,
          install,
          isSetUp: () => false,
          machineDir,
          platform: "win32",
          resticBin: "restic",
        }
      )
    ).rejects.toMatchObject({ code: "active_elsewhere" });

    // Wrong key must refuse before touching target.
    await expect(
      restoreFromMove(
        { folder: cloud, key: "wrong-key", takeover: true },
        {
          exec: fakeExec,
          install,
          isSetUp: () => false,
          machineDir,
          platform: "win32",
          resticBin: "restic",
        }
      )
    ).rejects.toMatchObject({ code: "invalid_key" });

    // With --takeover + valid key: restores Life + Voice, rewrites settings.backup (stripping legacy password).
    let voiceImportedFrom = "";
    writeFileSync(join(machineDir, "backup-key-unsaved"), "");
    const result = await restoreFromMove(
      { folder: cloud, key: "my-key", takeover: true },
      {
        exec: fakeExec,
        install,
        isSetUp: () => false,
        machineDir,
        platform: "win32",
        resticBin: "restic",
        restore: (staged, to) => {
          if (to) {
            cpSync(join(staged, "data"), to.data, { recursive: true });
            cpSync(join(staged, "state"), to.state, { recursive: true });
            cpSync(join(staged, "archive"), to.archive, { recursive: true });
          }
          return Promise.resolve({
            files: 3,
            kept: null,
            leftOut: EMPTY_LEFT_OUT,
            notRestored: null,
          });
        },
        startVoiceAfterRestore: false,
        stopVoice: () => Promise.resolve(),
        voiceImport: (dir) => {
          voiceImportedFrom = dir;
          return Promise.resolve();
        },
        voicePaths: {
          helpers: voiceSupport,
          resources: voiceSupport,
          serverEnv: join(voiceSupport, "server.env"),
          support: voiceSupport,
        },
      }
    );

    expect(result.lifeFiles).toBe(3);
    expect(result.voiceRestored).toBe(true);
    // Kept for the list of what is left, still there after a restart.
    expect(readMoveReceipt(machineDir)).toEqual({
      failed: [],
      had: { address: undefined, apps: [] },
      handoff: "none",
      restoredAt: result.restoredAt,
      version: 1,
      voice: true,
    });
    expect(result.preservedLocalSecrets).toBe(false);
    expect(voiceImportedFrom).not.toBe("");
    const savedSettings: unknown = JSON.parse(
      readFileSync(join(install.state, "settings.json"), "utf8")
    );
    expect(savedSettings).toEqual({
      backup: { repository: repo },
      owner: "test",
    });
    expect(readFileSync(join(install.state, "backup.key"), "utf8")).toBe(
      "my-key"
    );
    // The key he moved with is kept already: this computer's own first key no longer waits for anyone.
    expect(existsSync(join(machineDir, "backup-key-unsaved"))).toBe(false);
    expect(readActiveHostLease(repo)?.hostId).toBe(result.hostId);
    expect(readActiveHostLease(repo)?.state).toBe("active");
  });

  test("parked-return preserves nested SECRETS/SECRET_DIRS/EMBEDDED_T3_BASE and rolls back cleanly on partial failure", async () => {
    const cloud = makeTemp("life-cloud-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    const lifeExport = makeTemp("life-exp-");
    const voiceExport = makeTemp("voice-exp-");
    makeFakeLifeExport(lifeExport, "updated-from-mini");
    makeFakeVoiceExport(voiceExport, "updated-voice");

    const machineDir = makeTemp("life-machine-");
    const hostId = readOrCreateHostId(machineDir);
    writeParkedState(
      {
        hostId,
        parkedAt: "2026-12-25T16:00:00.000Z",
        repository: repo,
        version: 1,
      },
      machineDir
    );
    writeActiveHostLease(repo, {
      hostId: "mac-mini-other-host",
      parkedAt: "2026-12-25T17:00:00.000Z",
      platform: "darwin",
      state: "parked",
      updatedAt: "2026-12-25T17:00:00.000Z",
      version: 1,
    });

    const targetRoot = makeTemp("life-parked-target-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    const voiceSupport = join(targetRoot, "voice");
    mkdirSync(install.data, { recursive: true });
    mkdirSync(install.archive, { recursive: true });
    mkdirSync(join(install.state, "oauth"), { recursive: true });
    mkdirSync(join(install.state, "peers"), { recursive: true });
    mkdirSync(join(install.state, "agent-service", "t3"), { recursive: true });
    mkdirSync(voiceSupport, { recursive: true });

    // Existing local data, non-preserved state, AND nested secrets/T3 that must survive.
    writeFileSync(join(install.data, "marker.txt"), "old-macbook-data", "utf8");
    writeFileSync(join(install.archive, "old.txt"), "old-archive", "utf8");
    writeFileSync(join(install.state, "old-state.json"), "old-state", "utf8");
    writeFileSync(
      join(install.state, "agent-service", "agent-service.sqlite"),
      "old-agent-db",
      "utf8"
    );
    writeFileSync(
      join(install.state, "oauth", "state.json"),
      "keep-oauth-secret",
      "utf8"
    );
    writeFileSync(
      join(install.state, "peers", "state.json"),
      "keep-peers-secret",
      "utf8"
    );
    writeFileSync(
      join(install.state, "agent-service", "t3", "providers.json"),
      "keep-t3-login",
      "utf8"
    );
    writeFileSync(join(voiceSupport, "archive.sqlite"), "old-voice", "utf8");

    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: lifeExport,
      validKey: "my-key",
      voiceExportDir: voiceExport,
    });

    const originalSaves = JSON.stringify(
      { records: [], deleted: [], vault: "a".repeat(64) },
      null,
      2
    );
    secret.writePrivate(codeSavesPath(install.state), originalSaves);
    // 1. Simulate failure AFTER partial state write & during Voice import -> full rollback.
    await expect(
      restoreFromMove(
        { folder: cloud, key: "my-key" },
        {
          exec: fakeExec,
          install,
          isSetUp: () => true,
          machineDir,
          platform: "darwin",
          resticBin: "restic",
          restore: (staged, to) => {
            if (to) {
              cpSync(join(staged, "data"), to.data, { recursive: true });
              cpSync(join(staged, "state"), to.state, { recursive: true });
              cpSync(join(staged, "archive"), to.archive, { recursive: true });
              writeFileSync(join(to.state, "partial-new.txt"), "junk", "utf8");
            }
            return Promise.resolve({
              files: 3,
              kept: null,
              leftOut: EMPTY_LEFT_OUT,
              notRestored: null,
            });
          },
          startVoiceAfterRestore: false,
          stopVoice: () => Promise.resolve(),
          voiceImport: () =>
            Promise.reject(new Error("simulated voice import boom")),
          voicePaths: {
            helpers: voiceSupport,
            resources: voiceSupport,
            serverEnv: join(voiceSupport, "server.env"),
            support: voiceSupport,
          },
        }
      )
    ).rejects.toThrow(/simulated voice import boom/);

    expect(readFileSync(codeSavesPath(install.state), "utf8")).toBe(
      originalSaves
    );
    // Verify complete rollback: old data, old state, old voice, AND all nested secrets intact.
    expect(readFileSync(join(install.data, "marker.txt"), "utf8")).toBe(
      "old-macbook-data"
    );
    expect(readFileSync(join(install.state, "old-state.json"), "utf8")).toBe(
      "old-state"
    );
    expect(existsSync(join(install.state, "partial-new.txt"))).toBe(false);
    expect(readFileSync(join(voiceSupport, "archive.sqlite"), "utf8")).toBe(
      "old-voice"
    );
    expect(
      readFileSync(join(install.state, "oauth", "state.json"), "utf8")
    ).toBe("keep-oauth-secret");
    expect(
      readFileSync(join(install.state, "peers", "state.json"), "utf8")
    ).toBe("keep-peers-secret");
    expect(
      readFileSync(
        join(install.state, "agent-service", "t3", "providers.json"),
        "utf8"
      )
    ).toBe("keep-t3-login");
    expect(isMoveParked(machineDir)).toBe(true);

    // 2. Now succeed: new data/state/voice installed AND nested local secrets/T3 preserved.
    const ok = await restoreFromMove(
      { folder: cloud, key: "my-key" },
      {
        exec: fakeExec,
        install,
        isSetUp: () => true,
        machineDir,
        platform: "darwin",
        resticBin: "restic",
        restore: (staged, to) => {
          if (to) {
            cpSync(join(staged, "data"), to.data, { recursive: true });
            cpSync(join(staged, "state"), to.state, { recursive: true });
            cpSync(join(staged, "archive"), to.archive, { recursive: true });
          }
          return Promise.resolve({
            files: 4,
            kept: null,
            leftOut: EMPTY_LEFT_OUT,
            notRestored: null,
          });
        },
        startVoiceAfterRestore: false,
        stopVoice: () => Promise.resolve(),
        voiceImport: () => {
          writeFileSync(
            join(voiceSupport, "archive.sqlite"),
            "updated-voice",
            "utf8"
          );
          return Promise.resolve();
        },
        voicePaths: {
          helpers: voiceSupport,
          resources: voiceSupport,
          serverEnv: join(voiceSupport, "server.env"),
          support: voiceSupport,
        },
      }
    );

    expect(ok.preservedLocalSecrets).toBe(true);
    expect(readFileSync(join(install.data, "marker.txt"), "utf8")).toBe(
      "updated-from-mini"
    );
    expect(existsSync(join(install.state, "old-state.json"))).toBe(false);
    expect(readFileSync(join(voiceSupport, "archive.sqlite"), "utf8")).toBe(
      "updated-voice"
    );
    expect(
      readFileSync(join(install.state, "oauth", "state.json"), "utf8")
    ).toBe("keep-oauth-secret");
    expect(
      readFileSync(join(install.state, "peers", "state.json"), "utf8")
    ).toBe("keep-peers-secret");
    expect(
      readFileSync(
        join(install.state, "agent-service", "t3", "providers.json"),
        "utf8"
      )
    ).toBe("keep-t3-login");
    expect(isMoveParked(machineDir)).toBe(false);
    expect(readActiveHostLease(repo)?.hostId).toBe(hostId);
    expect(readActiveHostLease(repo)?.state).toBe("active");
  });

  test("fresh-install failure cleans partial target for retry; post-commit voiceStart failure never rolls back", async () => {
    const cloud = makeTemp("life-cloud-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    const lifeExport = makeTemp("life-exp-");
    const voiceExport = makeTemp("voice-exp-");
    makeFakeLifeExport(lifeExport, "fresh-data");
    makeFakeVoiceExport(voiceExport, "fresh-voice");

    const machineDir = makeTemp("life-machine-");
    const targetRoot = makeTemp("life-fresh-target-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    const voiceSupport = join(targetRoot, "voice");
    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: lifeExport,
      validKey: "my-key",
      voiceExportDir: voiceExport,
    });

    // 1. Fresh install fails during Voice import -> cleans newly written data/state/archive so retry works cleanly.
    await expect(
      restoreFromMove(
        { folder: cloud, key: "my-key" },
        {
          exec: fakeExec,
          install,
          isSetUp: () => existsSync(join(install.data, "marker.txt")),
          machineDir,
          platform: "win32",
          resticBin: "restic",
          restore: (staged, to) => {
            if (to) {
              cpSync(join(staged, "data"), to.data, { recursive: true });
              cpSync(join(staged, "state"), to.state, { recursive: true });
              cpSync(join(staged, "archive"), to.archive, { recursive: true });
            }
            return Promise.resolve({
              files: 3,
              kept: null,
              leftOut: EMPTY_LEFT_OUT,
              notRestored: null,
            });
          },
          stopVoice: () => Promise.resolve(),
          voiceImport: () =>
            Promise.reject(new Error("transient voice failure")),
          voicePaths: {
            helpers: voiceSupport,
            resources: voiceSupport,
            serverEnv: join(voiceSupport, "server.env"),
            support: voiceSupport,
          },
        }
      )
    ).rejects.toThrow(/transient voice failure/);

    expect(existsSync(install.data)).toBe(false);
    expect(existsSync(install.archive)).toBe(false);
    expect(existsSync(join(install.state, "settings.json"))).toBe(false);

    // 2. Retry succeeds even when post-commit voiceStart throws (must NOT roll back committed restore!).
    const ok = await restoreFromMove(
      { folder: cloud, key: "my-key" },
      {
        exec: fakeExec,
        install,
        isSetUp: () => existsSync(join(install.data, "marker.txt")),
        machineDir,
        platform: "win32",
        resticBin: "restic",
        restore: (staged, to) => {
          if (to) {
            cpSync(join(staged, "data"), to.data, { recursive: true });
            cpSync(join(staged, "state"), to.state, { recursive: true });
            cpSync(join(staged, "archive"), to.archive, { recursive: true });
          }
          return Promise.resolve({
            files: 3,
            kept: null,
            leftOut: EMPTY_LEFT_OUT,
            notRestored: null,
          });
        },
        startVoiceAfterRestore: true,
        stopVoice: () => Promise.resolve(),
        voiceImport: () => Promise.resolve(),
        voicePaths: {
          helpers: voiceSupport,
          resources: voiceSupport,
          serverEnv: join(voiceSupport, "server.env"),
          support: voiceSupport,
        },
        voiceStart: () => Promise.reject(new Error("launchd hiccup")),
      }
    );

    expect(ok.voiceRestored).toBe(true);
    expect(readFileSync(join(install.data, "marker.txt"), "utf8")).toBe(
      "fresh-data"
    );
    expect(readActiveHostLease(repo)?.state).toBe("active");
  });

  test("a native encrypted save survives export, fresh Move and divergent parked return", async () => {
    const sourceMachine = makeTemp();
    const key = Buffer.alloc(32, 7);
    const vault = createHmac("sha256", key)
      .update("life-vault-id-v1")
      .digest("hex");
    // Swift VaultRecovery.seal output from the synthetic interoperability test.
    const save = {
      id: "a096d76a3874428b89cedd6d5e01b653",
      sealed:
        "K6uIyKOQwoHZLyPNIPWvrGSbw932Ct9fQFhC07/WIV8WwlTy+TnBNBRhQduSj00TYPozrq3NoE0rxoKjzkmd4WZbUpUFOc0c/X6gNk2TpZmt+aJTE8r1nj0Lu7nCxjSGUKasx55EE0NdtgbyHyISFhZHFki43fIM2ltJooarNLPb5jQtdYUGImcFQiLdOCuG0MXeQJxq4Qj9xEr+EbFBuXtbI8veYtR3Kz4XoHIS02KbmmpTQ3jTfF4KKeZk19JK8IQ0Wu6rsgXbj+3D4+/oCjST/6A=",
    };
    const deletedHere = "1".repeat(32);
    const deletedThere = "2".repeat(32);
    const staged = makeTemp();
    const older = makeTemp();
    await stage(older);
    try {
      changeCodeSaves({ vault, save }, undefined, sourceMachine);
      changeCodeSaves(
        { vault, save: { ...save, id: deletedHere } },
        undefined,
        sourceMachine
      );
      changeCodeSaves(
        { vault, remove: deletedThere },
        undefined,
        sourceMachine
      );
      replaceVaultItems(
        {
          expected: null,
          replacement: { vault: "e".repeat(64), records: [save], deleted: [] },
        },
        undefined,
        sourceMachine
      );
      await stage(staged);
    } finally {
      rmSync(codeSavesPath(undefined, "items"), { force: true });
      rmSync(codeSavesPath(), { force: true });
    }
    const stagedText = readFileSync(
      codeSavesPath(join(staged, "state")),
      "utf8"
    );
    for (const text of [
      "synthetic802",
      "wifi",
      "msg:",
      key.toString("base64url"),
    ])
      expect(stagedText).not.toContain(text);
    function fresh() {
      const root = makeTemp();
      return {
        archive: join(root, "archive"),
        data: join(root, "data"),
        state: join(root, "state"),
      };
    }
    function open(state: string, recipient: Buffer) {
      const record = readCodeSaves(state)?.records.find(
        (r) => r.id === save.id
      );
      if (!record) throw new Error("Missing synthetic record");
      const data = Buffer.from(record.sealed, "base64");
      const cipher = createDecipheriv(
        "aes-256-gcm",
        recipient,
        data.subarray(0, 12)
      );
      cipher.setAAD(Buffer.from(`life-vault-v1/${record.id}`));
      cipher.setAuthTag(data.subarray(-16));
      return Buffer.concat([
        cipher.update(data.subarray(12, -16)),
        cipher.final(),
      ]).toString("utf8");
    }
    const target = fresh();
    await restore(staged, target);
    expect(open(target.state, key)).toContain("synthetic802");
    expect(readCodeSaves(target.state, "items")).toEqual({
      vault: "e".repeat(64),
      records: [save],
      deleted: [],
    });
    const itemsOnly = fresh();
    replaceVaultItems(
      { expected: null, replacement: { vault, records: [save], deleted: [] } },
      itemsOnly.state,
      sourceMachine
    );
    await expect(restore(older, itemsOnly)).rejects.toThrow(
      "holds another file"
    );
    expect(readCodeSaves(itemsOnly.state, "items")?.records).toEqual([save]);
    expect(() => open(target.state, Buffer.alloc(32, 1))).toThrow();
    const leftover = fresh();
    changeCodeSaves({ vault, save }, leftover.state, sourceMachine);
    await expect(restore(older, leftover)).rejects.toThrow(
      "holds another file"
    );
    expect(open(leftover.state, key)).toContain("synthetic802");
    for (const parked of [false, true]) {
      const cloud = makeTemp();
      const repo = repositoryPathOf(cloud);
      mkdirSync(repo, { recursive: true });
      writeFileSync(join(repo, "config"), "{}");
      const machineDir = makeTemp();
      const install = fresh();
      const local = "3".repeat(32);
      if (parked) {
        changeCodeSaves(
          { vault, save: { ...save, id: local } },
          install.state,
          machineDir
        );
        changeCodeSaves(
          { vault, save: { ...save, id: deletedThere } },
          install.state,
          machineDir
        );
        changeCodeSaves(
          { vault, remove: deletedHere },
          install.state,
          machineDir
        );
        writeParkedState(
          {
            hostId: readOrCreateHostId(machineDir),
            parkedAt: "2026-12-25T16:00:00.000Z",
            repository: repo,
            version: 1,
          },
          machineDir
        );
      }
      const { fakeExec } = makeFakeResticExec({
        lifeExportDir: staged,
        validKey: "synthetic-backup",
      });
      const retry = () =>
        restoreFromMove(
          { folder: cloud, key: "synthetic-backup" },
          {
            exec: fakeExec,
            install,
            isSetUp: () => parked,
            machineDir,
            platform: "darwin",
            resticBin: "restic",
            startVoiceAfterRestore: false,
          }
        );
      const checkConflict = async () => {
        changeCodeSaves({ vault, save }, install.state, machineDir);
        const original = readFileSync(codeSavesPath(install.state));
        await expect(retry()).rejects.toThrow("Cannot combine encrypted saves");
        expect(readFileSync(codeSavesPath(install.state))).toEqual(original);
      };
      const aside = join(dirname(install.state), ".importing-stopped");
      if (parked) {
        cpSync(install.state, aside, { recursive: true });
        rmSync(codeSavesPath(install.state));
      } else {
        await checkConflict();
        rmSync(codeSavesPath(install.state));
        secret.writePrivate(codeSavesPath(aside), stagedText);
      }
      const drained = holdSave(machineDir, isMoveRestoring);
      await retry();
      drained();
      expect(open(install.state, key)).toContain("synthetic802");
      expect(() => open(install.state, Buffer.alloc(32, 1))).toThrow();
      const merged = readCodeSaves(install.state);
      expect(merged?.records.map((r) => r.id).sort()).toEqual(
        [parked ? local : deletedHere, save.id].sort()
      );
      expect(merged?.deleted.sort()).toEqual(
        parked ? [deletedHere, deletedThere] : [deletedThere]
      );
    }
  });

  async function parkedReturn(withVoice: boolean) {
    const cloud = makeTemp("life-cloud-real-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");

    const stagedDir = makeTemp("life-real-stage-");
    const manifest = await stage(stagedDir);
    const files = [...manifest.files];
    const records = ["synthetic", "direct-synthetic", "dismissed"];
    for (const name of records) {
      const path = `state/activity-bindings/${name}`;
      const file = join(stagedDir, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "stale");
      files.push({
        path,
        mtime: Date.now(),
        sha256: await sha256Of(file),
        size: 5,
      });
    }
    writeFileSync(
      join(stagedDir, "manifest.json"),
      JSON.stringify({ ...manifest, files })
    );

    const machineDir = makeTemp("life-machine-real-");
    const hostId = readOrCreateHostId(machineDir);
    writeParkedState(
      {
        hostId,
        parkedAt: "2026-12-25T16:00:00.000Z",
        repository: repo,
        version: 1,
      },
      machineDir
    );
    const targetRoot = makeTemp("life-real-target-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    mkdirSync(install.data, { recursive: true });
    mkdirSync(install.archive, { recursive: true });
    mkdirSync(join(install.state, "oauth"), { recursive: true });
    mkdirSync(join(install.state, "peers"), { recursive: true });
    mkdirSync(join(install.state, "agent-service", "t3"), {
      recursive: true,
    });
    writeFileSync(join(install.data, "stale.txt"), "stale", "utf8");
    writeFileSync(
      join(install.state, "oauth", "state.json"),
      "real-oauth-secret",
      "utf8"
    );
    writeFileSync(
      join(install.state, "peers", "state.json"),
      "real-peers-secret",
      "utf8"
    );
    writeFileSync(
      join(install.state, "agent-service", "t3", "providers.json"),
      "real-t3-secret",
      "utf8"
    );

    const bindings = join(install.state, "activity-bindings");
    mkdirSync(bindings, { recursive: true });
    for (const name of records)
      writeFileSync(join(bindings, name), `current-${name}`);
    const checkCurrent = () => {
      for (const name of records)
        expect(readFileSync(join(bindings, name), "utf8")).toBe(
          `current-${name}`
        );
    };
    const voiceExportDir = makeTemp("voice-export-");
    makeFakeVoiceExport(voiceExportDir);
    const support = makeTemp("voice-support-");
    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: stagedDir,
      ...(withVoice ? { voiceExportDir } : {}),
      validKey: "real-key",
    });
    const restoreParked = (fail: boolean) =>
      restoreFromMove(
        { folder: cloud, key: "real-key" },
        {
          exec: fakeExec,
          install,
          isSetUp: () => true,
          machineDir,
          platform: "darwin",
          resticBin: "restic",
          startVoiceAfterRestore: false,
          stopVoice: () => Promise.resolve(),
          voicePaths: {
            helpers: support,
            resources: support,
            serverEnv: join(support, "server.env"),
            support,
          },
          voiceImport: () => {
            checkCurrent();
            if (fail) return Promise.reject(new Error("interrupted import"));
            writeFileSync(join(support, "archive.sqlite"), "synthetic");
            return Promise.resolve();
          },
        }
      );
    return { restoreParked, checkCurrent, install };
  }

  test("real stage() -> restoreFromMove() rolls back a failed voice import and preserves activity state on retry", async () => {
    const { restoreParked, checkCurrent, install } = await parkedReturn(true);
    await expect(restoreParked(true)).rejects.toThrow("interrupted import");
    checkCurrent();
    expect(existsSync(join(install.data, "stale.txt"))).toBe(true);
    expect((await restoreParked(false)).preservedLocalSecrets).toBe(true);
    checkCurrent();
    expect(existsSync(join(install.data, "stale.txt"))).toBe(false);
  });

  test("real stage() -> restoreFromMove() with production restore() preserves nested secrets on parked return", async () => {
    const { restoreParked, checkCurrent, install } = await parkedReturn(false);
    const res = await restoreParked(false);
    checkCurrent();
    expect(res.preservedLocalSecrets).toBe(true);
    expect(res.lifeFiles).toBeGreaterThan(0);
    expect(existsSync(join(install.data, "stale.txt"))).toBe(false);
    expect(
      readFileSync(join(install.state, "oauth", "state.json"), "utf8")
    ).toBe("real-oauth-secret");
    expect(
      readFileSync(join(install.state, "peers", "state.json"), "utf8")
    ).toBe("real-peers-secret");
    expect(
      readFileSync(
        join(install.state, "agent-service", "t3", "providers.json"),
        "utf8"
      )
    ).toBe("real-t3-secret");
  });

  test("a carried part that can't be read never stops the restore", async () => {
    const cloud = makeTemp("life-cloud-throws-");
    mkdirSync(repositoryPathOf(cloud), { recursive: true });
    writeFileSync(join(repositoryPathOf(cloud), "config"), "{}", "utf8");
    const exported = makeTemp("life-throws-export-");
    makeFakeLifeExport(exported);
    const machineDir = makeTemp("life-machine-throws-");
    const root = makeTemp("life-throws-target-");
    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: exported,
      validKey: "throws-key",
    });
    await restoreFromMove(
      { folder: cloud, key: "throws-key" },
      {
        exec: (cmd, options) =>
          cmd.includes("move-handoff")
            ? Promise.reject(new Error("spawn failed"))
            : fakeExec(cmd, options),
        install: {
          archive: join(root, "archive"),
          data: join(root, "data"),
          state: join(root, "state"),
        },
        isSetUp: () => false,
        machineDir,
        platform: "darwin",
        resticBin: "restic",
        restore: (staged, to) => {
          if (to) {
            cpSync(join(staged, "data"), to.data, { recursive: true });
            cpSync(join(staged, "state"), to.state, { recursive: true });
          }
          return Promise.resolve({
            files: 2,
            kept: null,
            leftOut: EMPTY_LEFT_OUT,
            notRestored: null,
          });
        },
        startVoiceAfterRestore: false,
      }
    );
    expect(existsSync(join(root, "data", "marker.txt"))).toBe(true);
    expect(readMoveReceipt(machineDir)?.handoff).toBe("unreadable");
  });

  test("a carried part that can't be applied is still named after the restore", async () => {
    const cloud = makeTemp("life-cloud-part-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    const exported = makeTemp("life-part-export-");
    makeFakeLifeExport(exported);
    const machineDir = makeTemp("life-machine-part-");
    const targetRoot = makeTemp("life-part-target-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: exported,
      validKey: "part-key",
    });
    const used = {
      connectedLives: false,
      onePassword: true,
      phone: true,
      plugins: ["github"],
    };
    const withHandoff: typeof fakeExec = async (cmd, options) => {
      const done = await fakeExec(cmd, options);
      if (cmd[1] === "snapshots" && cmd.includes("move-handoff")) {
        return {
          ...done,
          stdout: JSON.stringify([
            { id: "handoff-1", time: "2026-12-25T17:00:00Z" },
          ]),
        };
      }
      if (cmd[1] === "restore" && cmd[2] === "handoff-1") {
        writeFileSync(
          join(cmd[cmd.indexOf("--target") + 1] ?? "", "handoff.json"),
          JSON.stringify({
            oauth: { clients: {}, refresh: {} },
            openRouterKey: "sk-or-made-up",
            used,
            version: 1,
          })
        );
        return { ...done, code: 0 };
      }
      return done;
    };

    await restoreFromMove(
      { folder: cloud, key: "part-key" },
      {
        exec: withHandoff,
        install,
        isSetUp: () => false,
        machineDir,
        platform: "darwin",
        resticBin: "restic",
        restore: (staged, to) => {
          if (to) {
            cpSync(join(staged, "data"), to.data, { recursive: true });
            cpSync(join(staged, "state"), to.state, { recursive: true });
            // A folder where the key's file goes: that part alone can't be written.
            mkdirSync(join(to.state, "sign-in-keys.json", "in-the-way"), {
              recursive: true,
            });
          }
          return Promise.resolve({
            files: 2,
            kept: null,
            leftOut: EMPTY_LEFT_OUT,
            notRestored: null,
          });
        },
        startVoiceAfterRestore: false,
      }
    );

    expect(readMoveReceipt(machineDir)).toMatchObject({
      failed: ["openrouter"],
      handoff: "read",
      used,
    });
  });

  test("parked host stops appAnswer() supervised daemons, nightly(), and voiceStart()/voiceRun()", async () => {
    const repo = join(makeTemp("life-park-gate-"), "Life backup", "restic");
    writeParkedState(
      {
        hostId: readOrCreateHostId(MACHINE_DIR),
        parkedAt: "2026-12-25T17:00:00.000Z",
        repository: repo,
        version: 1,
      },
      MACHINE_DIR
    );
    try {
      const app = appAnswer();
      expect(app.moveParked).toBe(true);
      expect(app.openAtLogin).toBe(false);
      expect(app.supervised).toEqual([]);

      const night = await nightly(1);
      expect(night).toEqual({ failed: 0 });

      const stoppedJobs: string[] = [];
      const voiceStates = await voiceStart(undefined, {
        keep: () => Promise.resolve(),
        loaded: () => Promise.resolve(false),
        stop: (job) => {
          stoppedJobs.push(job);
          return Promise.resolve();
        },
      });
      expect(voiceStates.server).toBe("parked");
      expect(WINDOWS ? stoppedJobs.length === 0 : stoppedJobs.length >= 3).toBe(
        true
      );
      const exec = spyOn(
        { run: () => Promise.reject(new Error("unexpected backup")) },
        "run"
      );
      expect(await backup({ exec })).toMatchObject({ state: "failed" });
      expect(exec).not.toHaveBeenCalled();

      const ran = await voiceRun("server");
      expect(ran.state).toBe("refused");
    } finally {
      rmSync(join(MACHINE_DIR, "move-parked.json"), { force: true });
    }
  });

  test("fresh-install rollback never wipes a pre-existing occupied archive", async () => {
    const cloud = makeTemp("life-cloud-archive-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    const lifeExport = makeTemp("life-exp-archive-");
    makeFakeLifeExport(lifeExport, "fresh-data");

    const machineDir = makeTemp("life-machine-archive-");
    const targetRoot = makeTemp("life-target-archive-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    mkdirSync(install.archive, { recursive: true });
    writeFileSync(
      join(install.archive, "deleted-messages.sqlite"),
      "precious-archive",
      "utf8"
    );
    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: lifeExport,
      validKey: "my-key",
    });

    await expect(
      restoreFromMove(
        { folder: cloud, key: "my-key" },
        {
          exec: fakeExec,
          install,
          isSetUp: () => false,
          machineDir,
          platform: "darwin",
          resticBin: "restic",
          restore: () =>
            Promise.reject(new Error("archive holds other files: refused")),
        }
      )
    ).rejects.toThrow(/refused/);

    expect(
      readFileSync(join(install.archive, "deleted-messages.sqlite"), "utf8")
    ).toBe("precious-archive");
  });

  test("mid-parkVoice failure moves parked entries back without deleting un-parked audio/", async () => {
    const targetRoot = makeTemp("life-mid-voice-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    const voiceSupport = join(targetRoot, "voice");
    mkdirSync(install.data, { recursive: true });
    mkdirSync(install.archive, { recursive: true });
    mkdirSync(install.state, { recursive: true });
    mkdirSync(join(voiceSupport, "audio"), { recursive: true });
    writeFileSync(join(voiceSupport, "archive.sqlite"), "voice-db", "utf8");
    writeFileSync(
      join(voiceSupport, "archive.sqlite-wal"),
      "voice-wal",
      "utf8"
    );
    writeFileSync(
      join(voiceSupport, "audio", "clip.ogg"),
      "precious-audio",
      "utf8"
    );

    const swap = await beginMoveSwap(install, true, (from, to) => {
      if (String(from).endsWith("archive.sqlite-wal")) {
        throw new Error("simulated EACCES mid-parkVoice");
      }
      cpSync(String(from), String(to), { recursive: true });
      rmSync(from, { force: true, recursive: true });
    });

    await expect(swap.parkVoice(voiceSupport)).rejects.toThrow(/EACCES/);
    swap.rollback();
    await swap.dispose();

    expect(readFileSync(join(voiceSupport, "archive.sqlite"), "utf8")).toBe(
      "voice-db"
    );
    expect(readFileSync(join(voiceSupport, "archive.sqlite-wal"), "utf8")).toBe(
      "voice-wal"
    );
    expect(readFileSync(join(voiceSupport, "audio", "clip.ogg"), "utf8")).toBe(
      "precious-audio"
    );
  });
});

describe("B1: quiesce-before-snapshot, crash-safe gates, layer-clean voice restore, and dev checkout launch", () => {
  test("prepareMove writes preparing gate, quiesces all writers BEFORE snapshot, waits on memory.lock, and restarts helpers on backup failure", async () => {
    const machineDir = makeTemp("life-b1-machine-");
    const repo = join(makeTemp("life-b1-repo-"), "Life backup", "restic");
    const lockPath = join(makeTemp("life-b1-lock-"), ".nightly.lock");
    const voiceSupport = makeTemp("life-b1-voice-");
    writeFileSync(join(voiceSupport, "archive.sqlite"), "voice-bytes", "utf8");

    // Verify exact macOS launchd job list stopped during quiesce.
    const stoppedJobs: string[] = [];
    await stopMacLaunchdWriters((job) => {
      stoppedJobs.push(job);
      return Promise.resolve();
    });
    expect(stoppedJobs).toEqual([...MAC_MOVE_STOP_JOBS]);
    expect(stoppedJobs).toEqual([
      "bridges",
      "voice-server",
      "voice-identity",
      "voice-embedder",
      "ota",
    ]);

    // Hold memory.lock initially and release it on the second sleep tick to verify bounded wait.
    const owner = takeOwned(lockPath, "simulated-nightly");
    expect(owner).not.toBeNull();
    let sleepCount = 0;
    const events: string[] = [];
    const { fakeExec } = makeFakeResticExec({ validKey: "pw" });

    const ok = await prepareMove({
      backup: () => {
        events.push(`backup:preparing=${isMovePreparing(machineDir)}`);
        return Promise.resolve({
          at: "2026-12-26T12:00:00.000Z",
          snapshotId: "life-snap-b1",
          state: "ok",
        });
      },
      exec: fakeExec,
      isBackupReady: () => Promise.resolve(true),
      machineDir,
      memoryLockPath: lockPath,
      memoryLockWaitMs: 5000,
      platform: "darwin",
      readBackupTarget: () =>
        Promise.resolve({ password: "pw", repository: repo }),
      resticBin: "restic",
      sleep: () => {
        sleepCount += 1;
        events.push(`wait-lock-${sleepCount}`);
        if (sleepCount === 2 && owner !== null) {
          releasePath(lockPath, owner);
        }
        return Promise.resolve();
      },
      stopHelpers: () => {
        events.push(`stopHelpers:preparing=${isMovePreparing(machineDir)}`);
        return Promise.resolve();
      },
      voiceExport: (staging) => {
        events.push(`voiceExport:preparing=${isMovePreparing(machineDir)}`);
        makeFakeVoiceExport(staging);
        return Promise.resolve();
      },
      voicePaths: {
        helpers: voiceSupport,
        resources: voiceSupport,
        serverEnv: join(voiceSupport, "server.env"),
        support: voiceSupport,
      },
    });

    expect(ok.lifeSnapshotId).toBe("life-snap-b1");
    expect(events).toEqual([
      "stopHelpers:preparing=true",
      "wait-lock-1",
      "wait-lock-2",
      "backup:preparing=true",
      "voiceExport:preparing=true",
    ]);
    // Preparing gate is cleared in finally; host remains parked.
    expect(isMovePreparing(machineDir)).toBe(false);
    expect(isMoveParked(machineDir)).toBe(true);

    // Simulated backup failure: clears preparing gate BEFORE restarting helpers and leaves host active.
    const machineDirFail = makeTemp("life-b1-fail-");
    const repoFail = join(
      makeTemp("life-b1-repo-fail-"),
      "Life backup",
      "restic"
    );
    const failEvents: string[] = [];
    await expect(
      prepareMove({
        backup: () => {
          failEvents.push("backup-fail");
          return Promise.resolve({
            at: "2026-12-26T12:00:00.000Z",
            error: "restic boom",
            state: "failed",
          });
        },
        isBackupReady: () => Promise.resolve(true),
        machineDir: machineDirFail,
        memoryLockPath: lockPath,
        platform: "darwin",
        readBackupTarget: () =>
          Promise.resolve({ password: "pw", repository: repoFail }),
        restartHelpers: () => {
          failEvents.push(
            `restartHelpers:preparing=${isMovePreparing(machineDirFail)}`
          );
          return Promise.resolve();
        },
        stopHelpers: () => {
          failEvents.push("stopHelpers");
          return Promise.resolve();
        },
      })
    ).rejects.toMatchObject({ code: "backup_failed" });

    expect(failEvents).toEqual([
      "stopHelpers",
      "backup-fail",
      "restartHelpers:preparing=false",
    ]);
    expect(isMovePreparing(machineDirFail)).toBe(false);
    expect(isMoveParked(machineDirFail)).toBe(false);
  });

  test("restoreFromMove writes move-restoring gate, quiesces helpers before swap, passes replaceBootstrap on fresh install, and leaves preexisting Voice intact on OccupiedError", async () => {
    const cloud = makeTemp("life-b1-cloud-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    const lifeExport = makeTemp("life-b1-life-");
    const voiceExport = makeTemp("life-b1-voice-");
    makeFakeLifeExport(lifeExport, "fresh-life");
    makeFakeVoiceExport(voiceExport, "fresh-voice");

    const machineDir = makeTemp("life-b1-rest-machine-");
    const targetRoot = makeTemp("life-b1-rest-target-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    const voiceSupport = join(targetRoot, "voice");
    mkdirSync(join(voiceSupport, "audio"), { recursive: true });
    writeFileSync(
      join(voiceSupport, "archive.sqlite"),
      "owner-health-db",
      "utf8"
    );
    writeFileSync(
      join(voiceSupport, "audio", "keep.ogg"),
      "owner-audio",
      "utf8"
    );

    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: lifeExport,
      validKey: "my-key",
      voiceExportDir: voiceExport,
    });
    const order: string[] = [];

    // 1. Fresh install with preexisting real Voice owner data: voiceImport sees it in place, refuses, and rollback leaves preexisting Voice intact!
    await expect(
      restoreFromMove(
        { folder: cloud, key: "my-key" },
        {
          exec: fakeExec,
          install,
          isSetUp: () => false,
          machineDir,
          platform: "darwin",
          resticBin: "restic",
          restore: (staged, to) => {
            order.push(`restore:restoring=${isMoveRestoring(machineDir)}`);
            if (to) {
              cpSync(join(staged, "data"), to.data, { recursive: true });
              cpSync(join(staged, "state"), to.state, { recursive: true });
              cpSync(join(staged, "archive"), to.archive, { recursive: true });
            }
            return Promise.resolve({
              files: 3,
              kept: null,
              leftOut: EMPTY_LEFT_OUT,
              notRestored: null,
            });
          },
          stopHelpers: () => {
            order.push(`stopHelpers:restoring=${isMoveRestoring(machineDir)}`);
            return Promise.resolve();
          },
          restartHelpers: () => {
            order.push(
              `restartHelpers:restoring=${isMoveRestoring(machineDir)}`
            );
            return Promise.resolve();
          },
          voiceImport: (_dir, opts) => {
            order.push(
              `voiceImport:replaceBootstrap=${opts?.replaceBootstrap === true}:dbInPlace=${existsSync(join(voiceSupport, "archive.sqlite"))}`
            );
            return Promise.reject(
              new Error(
                "archive.sqlite (apple_health) holds an archive already"
              )
            );
          },
          voicePaths: {
            helpers: voiceSupport,
            resources: voiceSupport,
            serverEnv: join(voiceSupport, "server.env"),
            support: voiceSupport,
          },
        }
      )
    ).rejects.toThrow(/apple_health/);

    expect(order).toEqual([
      "stopHelpers:restoring=true",
      "restore:restoring=true",
      "voiceImport:replaceBootstrap=true:dbInPlace=true",
      "restartHelpers:restoring=false",
    ]);
    // Gate cleared in finally, preexisting Voice untouched, newly written Life rolled back.
    expect(isMoveRestoring(machineDir)).toBe(false);
    expect(readFileSync(join(voiceSupport, "archive.sqlite"), "utf8")).toBe(
      "owner-health-db"
    );
    expect(readFileSync(join(voiceSupport, "audio", "keep.ogg"), "utf8")).toBe(
      "owner-audio"
    );
    expect(existsSync(install.data)).toBe(false);
  });

  test("stale move-preparing / move-restoring gate is ignored by Windows supervisor-loop while live gate stops children", async () => {
    const machineDir = makeTemp("life-b1-win-");
    let suppressed = false;
    let moveParked = false;
    const started: string[] = [];
    const stopped: string[] = [];
    const sup = supervisorOf({
      app: () =>
        Promise.resolve({
          moveParked,
          nightlyEveryMinutes: 30,
          phonePaired: true,
          restartAfterSeconds: 5,
          started: true,
          supervised: [["gateway"], ["watch"]],
        }),
      isMoveSuppressed: () => suppressed,
      letGoOfScreen: () => undefined,
      menu: () =>
        Promise.resolve({
          broken: false,
          rows: [],
          showExportRecordings: false,
          showTeachVoice: false,
        }),
      now: () => 1000,
      start: (name) => {
        started.push(name);
        return {
          exited: new Promise<number>(() => {
            // Kept alive until stopped by the supervisor.
          }),
          kill: () => undefined,
          pid: 123,
        };
      },
      stop: () => {
        stopped.push("stopped");
      },
      wait: () => Promise.resolve(),
    });

    await sup.reconcile();
    expect(started).toEqual(["gateway", "watch"]);

    // Live gate stops all supervised children.
    writeMoveGate("preparing", machineDir);
    suppressed = isMovePreparing(machineDir);
    expect(suppressed).toBe(true);
    await sup.reconcile();
    expect(stopped).toHaveLength(2);

    // Dead PID gate is ignored -> supervisor restarts children cleanly.
    writeMoveGate("preparing", machineDir, {
      pid: 2_147_483_640,
      startedAt: new Date().toISOString(),
    });
    suppressed = isMovePreparing(machineDir);
    expect(suppressed).toBe(false);
    await sup.reconcile();
    expect(started).toEqual(["gateway", "watch", "gateway", "watch"]);

    const beforePark = started.length;
    const running = stopped.length;
    moveParked = true;
    await sup.reconcile();
    sup.nightly();
    expect(stopped).toHaveLength(running + 2);
    expect(started).toHaveLength(beforePark);
    moveParked = false;
    await sup.reconcile();

    // whileAllStopped stops every supervised child before running a move task, then reconciles after.
    const countBefore = stopped.length;
    let ranInside = false;
    await sup.whileAllStopped(() => {
      expect(stopped.length).toBeGreaterThan(countBefore);
      ranInside = true;
      return Promise.resolve();
    });
    expect(ranInside).toBe(true);
  });

  test("stopMacLaunchdWriters fails if even a single launchd job refuses to stop", async () => {
    const { stopMacLaunchdWriters } = await import("./move");
    await expect(
      stopMacLaunchdWriters((job) =>
        job === "voice-server"
          ? Promise.reject(new Error("voice-server hung"))
          : Promise.resolve()
      )
    ).rejects.toThrow(/voice-server hung/);
  });

  test("isMoveSuppressedOnDisk tracks live preparing/restoring gates and ignores dead PIDs", async () => {
    const { isMoveSuppressedOnDisk } = await import("../../core/platform");
    const { clearMoveGate } = await import("./move-lease");
    const dir = makeTemp("life-b1-disk-gate-");
    expect(isMoveSuppressedOnDisk(dir)).toBe(false);
    writeMoveGate("preparing", dir);
    expect(isMoveSuppressedOnDisk(dir)).toBe(true);
    clearMoveGate("preparing", dir);
    expect(isMoveSuppressedOnDisk(dir)).toBe(false);
    writeMoveGate("restoring", dir);
    expect(isMoveSuppressedOnDisk(dir)).toBe(true);
    writeMoveGate("restoring", dir, {
      pid: 2_147_483_640,
      startedAt: new Date().toISOString(),
    });
    expect(isMoveSuppressedOnDisk(dir)).toBe(false);
  });

  test("voiceServerLaunchOf falls back to dev checkout entry when invoked via bun instead of missing dirname(execPath)/life", () => {
    const at = voicePathsHere();
    expect(at.helpers).toBe(dirname(process.execPath));
    const launch = voiceServerLaunchOf(at, false, ["export", "/tmp/out"], {
      DATABASE_PATH: "/tmp/archive.sqlite",
    });
    expect(launch.binary).toBe(process.execPath);
    expect(launch.args[0]).toBe("run");
    expect(launch.args[1]).toEndWith("apps/voice-server/src/index.ts");
    expect(launch.args.slice(2)).toEqual(["export", "/tmp/out"]);
  });

  test("OWNER_WRITES still refuses registered agent execution of move prepare, resume, restore, and finish", () => {
    expect(OWNER_WRITES.move).toEqual([
      "prepare",
      "resume",
      "restore",
      "finish",
    ]);
  });

  test("prepareMove emits real ordered progress stages (including waiting_lock) and calls backfillPhotoFingerprints best-effort", async () => {
    const root = makeTemp("life-c2-prepare-progress-");
    const repo = join(root, "cloud", "Life backup", "restic");
    const machineDir = join(root, "machine");
    const voiceDir = join(root, "voice");
    const lockPath = join(root, "memory.lock");
    mkdirSync(repo, { recursive: true });
    mkdirSync(voiceDir, { recursive: true });
    writeFileSync(join(voiceDir, "archive.sqlite"), "voice-db", "utf8");
    const owner = takeOwned(lockPath, "simulated-nightly");
    const events: { label: string; phase: string; stage: number }[] = [];
    let backfillCalls = 0;
    let sleepCalls = 0;

    const result = await prepareMove({
      backfillPhotoFingerprints: () => {
        backfillCalls += 1;
        throw new Error("Photos library unavailable");
      },
      backup: () =>
        Promise.resolve({
          at: "2026-12-26T12:00:00.000Z",
          error: undefined,
          snapshotId: "life-snap-c2",
          state: "ok" as const,
        }),
      exec: (cmd) => {
        if (cmd.includes("backup")) {
          return Promise.resolve({
            code: 0,
            killed: null,
            stderr: "",
            stdout: JSON.stringify({
              message_type: "summary",
              snapshot_id: "voice-snap-c2",
            }),
            timedOut: false,
          });
        }
        return Promise.resolve({
          code: 0,
          killed: null,
          stderr: "",
          stdout: "[]",
          timedOut: false,
        });
      },
      isBackupReady: () => Promise.resolve(true),
      machineDir,
      memoryLockPath: lockPath,
      memoryLockWaitMs: 5000,
      notifyPhoneHostMoving: () => Promise.resolve(false),
      onProgress: (ev) => {
        events.push(ev);
      },
      readBackupTarget: () =>
        Promise.resolve({ password: "secret", repository: repo }),
      resticBin: "restic",
      sleep: () => {
        sleepCalls += 1;
        if (sleepCalls === 1) {
          releasePath(lockPath, owner ?? undefined);
        }
        return Promise.resolve();
      },
      stopHelpers: () => Promise.resolve(),
      voiceExport: () => Promise.resolve(),
      voicePaths: {
        helpers: root,
        resources: root,
        serverEnv: join(root, "server.env"),
        support: voiceDir,
      },
    });

    expect(result.lifeSnapshotId).toBe("life-snap-c2");
    expect(backfillCalls).toBe(1);
    expect(events.map((e) => e.phase)).toEqual([
      "quiescing",
      "waiting_lock",
      "backup_life",
      "backup_voice",
      "saving_handoff",
      "parking",
      "done",
    ]);
    // Stages must be monotonically non-decreasing.
    for (let i = 1; i < events.length; i++) {
      expect(events[i]?.stage ?? -1).toBeGreaterThanOrEqual(
        events[i - 1]?.stage ?? 0
      );
    }
  });

  test("restoreFromMove emits monotonic real progress stages through life, voice, and commit", async () => {
    const root = makeTemp("life-c2-restore-progress-");
    const repo = join(root, "cloud", "Life backup", "restic");
    const machineDir = join(root, "machine");
    const lifeExportDir = join(root, "staged-life");
    const voiceExportDir = join(root, "staged-voice");
    const install: Install = {
      archive: join(root, "install", "archive"),
      data: join(root, "install", "data"),
      state: join(root, "install", "state"),
    };
    const voiceDir = join(root, "install", "voice");
    mkdirSync(repo, { recursive: true });
    mkdirSync(install.state, { recursive: true });
    mkdirSync(voiceDir, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    makeFakeLifeExport(lifeExportDir);
    makeFakeVoiceExport(voiceExportDir);

    const events: { label: string; phase: string; stage: number }[] = [];
    const result = await restoreFromMove(
      { folder: repo, key: "recovery-key-c2" },
      {
        exec: (cmd) => {
          if (cmd[1] === "cat" && cmd[2] === "config") {
            return Promise.resolve({
              code: 0,
              killed: null,
              stderr: "",
              stdout: "{}",
              timedOut: false,
            });
          }
          if (cmd[1] === "snapshots") {
            return Promise.resolve({
              killed: null,
              timedOut: false,
              ...handleFakeSnapshots(cmd, {
                lifeExportDir,
                lifeSnapId: "life-snap-1",
                voiceExportDir,
                voiceSnapId: "voice-snap-1",
              }),
            });
          }
          if (cmd[1] === "restore") {
            const snapId = cmd[2];
            const targetIdx = cmd.indexOf("--target");
            const target = cmd[targetIdx + 1] ?? "";
            const src =
              snapId === "life-snap-1" ? lifeExportDir : voiceExportDir;
            cpSync(src, join(target, "export"), { recursive: true });
            return Promise.resolve({
              code: 0,
              killed: null,
              stderr: "",
              stdout: "",
              timedOut: false,
            });
          }
          return Promise.resolve({
            code: 0,
            killed: null,
            stderr: "",
            stdout: "",
            timedOut: false,
          });
        },
        install,
        isSetUp: () => false,
        machineDir,
        onProgress: (ev) => {
          events.push(ev);
        },
        resticBin: "restic",
        restore: () =>
          Promise.resolve({
            files: 42,
            kept: null,
            leftOut: EMPTY_LEFT_OUT,
            notRestored: null,
          }),
        startVoiceAfterRestore: false,
        stopHelpers: () => Promise.resolve(),
        voiceImport: () => Promise.resolve(),
        voicePaths: {
          helpers: root,
          resources: root,
          serverEnv: join(root, "server.env"),
          support: voiceDir,
        },
      }
    );

    expect(result.lifeFiles).toBe(42);
    expect(result.voiceRestored).toBe(true);
    expect(events.map((e) => e.phase)).toEqual([
      "verifying",
      "unpacking_life",
      "unpacking_voice",
      "restoring_life",
      "importing_voice",
      "committing",
      "done",
    ]);
    for (let i = 1; i < events.length; i++) {
      expect(events[i]?.stage ?? -1).toBeGreaterThanOrEqual(
        events[i - 1]?.stage ?? 0
      );
    }
  });

  test("rehomeRestoredAgentServiceNotes clears stale runtime blocks and queues old-host blockers for re-evaluation", async () => {
    const { Database } = await import("bun:sqlite");
    const { SCHEMA } =
      await import("../../agent-service-reads/agent-service-schema");
    const { STORE_VERSION } =
      await import("../../agent-service-reads/agent-service-shape");
    const { rehomeRestoredAgentServiceNotes } = await import("./store-copies");

    const dir = makeTemp("life-c2-rehome-blockers-");
    const dbPath = join(dir, "agent-service.sqlite");
    const db = new Database(dbPath);
    db.exec(SCHEMA);
    db.run(`pragma user_version = ${STORE_VERSION}`);
    db.run(
      "insert into agent (id, brief, runtime, folder, status, created_at) values ('agt_1', 'b', 'claude', '/Users/old/state/projects/demo', 'active', '2026-12-20T00:00:00Z')"
    );
    db.run(
      "insert into runtime_block (runtime, why, checked_at) values ('claude', 'CLI not installed on old host', '2026-12-20T00:00:00Z')"
    );
    db.run(
      `insert into assignment (id, agent_id, opened_at, opened_by, wait_until, wait_reason, why_not_started, matter_id) values
        ('asg_path', 'agt_1', '2026-12-20T00:00:00Z', 'owner', '2027-01-01T00:00:00Z', 'Missing folder /Users/old/work/repo', null, 'mat_1'),
        ('asg_start', 'agt_1', '2026-12-20T00:00:00Z', 'owner', '2027-01-01T00:00:00Z', null, 'Tool binary not found', 'mat_2'),
        ('asg_normal', 'agt_1', '2026-12-20T00:00:00Z', 'owner', '2027-01-01T00:00:00Z', 'Waiting for reply from vendor', null, 'mat_3')`
    );
    db.close();

    rehomeRestoredAgentServiceNotes(dbPath, join(dir, "new-state"));

    const after = new Database(dbPath, { readonly: true });
    try {
      const blocks = after.query("select * from runtime_block").all();
      expect(blocks).toHaveLength(0);

      const rows = after
        .query<
          {
            id: string;
            wait_reason: string | null;
            wait_until: string | null;
            why_not_started: string | null;
          },
          []
        >(
          "select id, wait_until, wait_reason, why_not_started from assignment order by id"
        )
        .all();
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(byId.asg_path?.wait_reason).toBe(
        "Re-evaluating after moving to this computer"
      );
      expect(byId.asg_path?.wait_until).not.toBe("2027-01-01T00:00:00Z");
      expect(byId.asg_start?.why_not_started).toBeNull();
      expect(byId.asg_start?.wait_reason).toBe(
        "Re-evaluating after moving to this computer"
      );
      expect(byId.asg_normal?.wait_reason).toBe(
        "Waiting for reply from vendor"
      );
      expect(byId.asg_normal?.wait_until).toBe("2027-01-01T00:00:00Z");
    } finally {
      after.close();
    }
  });

  test("prepareMove triggers notifyPhoneHostMoving before stopping helpers and still succeeds if push fails", async () => {
    const machineDir = makeTemp("life-move-notify-machine-");
    const repoDir = makeTemp("life-move-notify-repo-");
    const voiceDir = makeTemp("life-move-notify-voice-");
    const stateDir = makeTemp("life-move-notify-state-");
    const memoryLockPath = join(
      makeTemp("life-move-notify-lock-"),
      "memory.lock"
    );

    const events: string[] = [];
    const okResult = await prepareMove({
      backup: () =>
        Promise.resolve({
          at: "2026-12-26T12:00:00.000Z",
          snapshotId: "snap-life-1",
          state: "ok",
        }),
      exec: makeFakeResticExec({ validKey: "pw" }).fakeExec,
      isBackupReady: () => Promise.resolve(true),
      machineDir,
      memoryLockPath,
      notifyPhoneHostMoving: () => {
        events.push("notify");
        return Promise.resolve(true);
      },
      platform: "darwin",
      readBackupTarget: () =>
        Promise.resolve({ password: "pw", repository: repoDir }),
      stateDir,
      stopHelpers: () => {
        events.push("stopHelpers");
        return Promise.resolve();
      },
      voicePaths: {
        helpers: voiceDir,
        resources: voiceDir,
        serverEnv: join(voiceDir, "server.env"),
        support: voiceDir,
      },
    });
    expect(okResult.lifeSnapshotId).toBe("snap-life-1");
    expect(events).toEqual(["notify", "stopHelpers"]);
    expect(isMoveParked(machineDir)).toBe(true);
    expect(readActiveHostLease(repoDir)?.state).toBe("parked");

    // A failing push notification must never abort or roll back prepareMove.
    const machineDir2 = makeTemp("life-move-notify-fail-machine-");
    const repoDir2 = makeTemp("life-move-notify-fail-repo-");
    let failedPushCalled = false;
    const failResult = await prepareMove({
      backup: () =>
        Promise.resolve({
          at: "2026-12-26T12:00:00.000Z",
          snapshotId: "snap-life-2",
          state: "ok",
        }),
      exec: makeFakeResticExec({ validKey: "pw" }).fakeExec,
      isBackupReady: () => Promise.resolve(true),
      machineDir: machineDir2,
      memoryLockPath,
      notifyPhoneHostMoving: () => {
        failedPushCalled = true;
        return Promise.reject(new Error("push relay unreachable"));
      },
      platform: "darwin",
      readBackupTarget: () =>
        Promise.resolve({ password: "pw", repository: repoDir2 }),
      stateDir,
      stopHelpers: () => Promise.resolve(),
      voicePaths: {
        helpers: voiceDir,
        resources: voiceDir,
        serverEnv: join(voiceDir, "server.env"),
        support: voiceDir,
      },
    });
    expect(failedPushCalled).toBe(true);
    expect(failResult.lifeSnapshotId).toBe("snap-life-2");
    expect(isMoveParked(machineDir2)).toBe(true);
    expect(readActiveHostLease(repoDir2)?.state).toBe("parked");
  });

  test("prepareMove records vaultItemsSha256 and parked-return Move succeeds when Vault items changed V1 -> V2 on the other computer", async () => {
    const cloud = makeTemp("life-vault-return-cloud-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");
    const machineDir = makeTemp("life-vault-return-machine-");
    const targetRoot = makeTemp("life-vault-return-target-");
    const install: Install = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    mkdirSync(install.data, { recursive: true });
    mkdirSync(install.archive, { recursive: true });
    mkdirSync(install.state, { recursive: true });
    writeFileSync(join(install.data, "marker.txt"), "old-data", "utf8");

    const vault = "a".repeat(64);
    const save1 = {
      id: "1".repeat(32),
      sealed: Buffer.alloc(48, 1).toString("base64"),
    };
    const save2 = {
      id: "2".repeat(32),
      sealed: Buffer.alloc(48, 2).toString("base64"),
    };
    const v1 = { vault, records: [save1], deleted: [] };
    const v2 = { vault, records: [save1, save2], deleted: [] };
    replaceVaultItems(
      { expected: null, replacement: v1 },
      install.state,
      machineDir
    );
    const v1Sha = await sha256Of(codeSavesPath(install.state, "items"));

    const voiceDir = makeTemp("life-vault-return-voice-");
    await prepareMove({
      backup: () =>
        Promise.resolve({
          at: "2026-12-26T12:00:00.000Z",
          snapshotId: "life-snap-v1",
          state: "ok",
        }),
      exec: makeFakeResticExec({ validKey: "pw" }).fakeExec,
      isBackupReady: () => Promise.resolve(true),
      machineDir,
      notifyPhoneHostMoving: () => Promise.resolve(false),
      platform: "darwin",
      readBackupTarget: () =>
        Promise.resolve({ password: "pw", repository: repo }),
      resticBin: "restic",
      stateDir: install.state,
      stopHelpers: () => Promise.resolve(),
      voicePaths: {
        helpers: voiceDir,
        resources: voiceDir,
        serverEnv: join(voiceDir, "server.env"),
        support: voiceDir,
      },
    });
    expect(readParkedState(machineDir)?.vaultItemsSha256).toBe(v1Sha);

    // Other computer updated Vault items V1 -> V2 and parked.
    const lifeExportV2 = makeTemp("life-vault-return-exp-");
    makeFakeLifeExport(lifeExportV2, "new-data-v2");
    replaceVaultItems(
      { expected: null, replacement: v2 },
      join(lifeExportV2, "state"),
      makeTemp("other-machine-")
    );
    writeActiveHostLease(repo, {
      hostId: "other-computer-v2",
      parkedAt: "2026-12-26T13:00:00.000Z",
      platform: "win32",
      state: "parked",
      updatedAt: "2026-12-26T13:00:00.000Z",
      version: 1,
    });

    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: lifeExportV2,
      validKey: "my-key",
    });
    await restoreFromMove(
      { folder: cloud, key: "my-key" },
      {
        exec: fakeExec,
        install,
        isSetUp: () => true,
        machineDir,
        platform: "darwin",
        resticBin: "restic",
        restore: (staged, to) => {
          if (to) {
            cpSync(join(staged, "data"), to.data, { recursive: true });
            cpSync(join(staged, "state"), to.state, { recursive: true });
            cpSync(join(staged, "archive"), to.archive, { recursive: true });
          }
          return Promise.resolve({
            files: 2,
            kept: null,
            leftOut: EMPTY_LEFT_OUT,
            notRestored: null,
          });
        },
        startVoiceAfterRestore: false,
        stopHelpers: () => Promise.resolve(),
      }
    );

    expect(isMoveParked(machineDir)).toBe(false);
    expect(readCodeSaves(install.state, "items")).toEqual(v2);
    expect(readFileSync(join(install.data, "marker.txt"), "utf8")).toBe(
      "new-data-v2"
    );
  });

  test("prepareMove aborts with active_elsewhere without clobbering a concurrent --takeover lease", async () => {
    const repo = join(makeTemp("life-takeover-repo-"), "Life backup", "restic");
    mkdirSync(repo, { recursive: true });
    const machineDir = makeTemp("life-takeover-machine-");
    const voiceDir = makeTemp("life-takeover-voice-");
    mkdirSync(join(voiceDir, "holding"), { recursive: true });
    writeFileSync(join(voiceDir, "archive.sqlite"), "voice");
    writeFileSync(join(voiceDir, "holding.sqlite"), "held-db");
    writeFileSync(join(voiceDir, "holding", "a.ogg"), "held-audio");

    const takeoverLease = {
      hostId: "concurrent-takeover-host",
      platform: "win32" as const,
      state: "active" as const,
      updatedAt: "2026-12-26T14:00:00.000Z",
      version: 1 as const,
    };
    let restarted = false;

    await expect(
      prepareMove({
        backup: () =>
          Promise.resolve({
            at: "2026-12-26T13:59:00.000Z",
            snapshotId: "life-snap-1",
            state: "ok",
          }),
        exec: makeFakeResticExec({ validKey: "pw" }).fakeExec,
        isBackupReady: () => Promise.resolve(true),
        machineDir,
        notifyPhoneHostMoving: () => Promise.resolve(false),
        platform: "darwin",
        readBackupTarget: () =>
          Promise.resolve({ password: "pw", repository: repo }),
        restartHelpers: () => {
          restarted = true;
          return Promise.resolve();
        },
        resticBin: "restic",
        stopHelpers: () => Promise.resolve(),
        voiceExport: (staging) => {
          makeFakeVoiceExport(staging);
          // Another computer runs --takeover while voice backup is in flight.
          writeActiveHostLease(repo, takeoverLease);
          return Promise.resolve();
        },
        voicePaths: {
          helpers: voiceDir,
          resources: voiceDir,
          serverEnv: join(voiceDir, "server.env"),
          support: voiceDir,
        },
      })
    ).rejects.toMatchObject({ code: "active_elsewhere" });

    expect(readActiveHostLease(repo)).toEqual(takeoverLease);
    expect(restarted).toBe(false);
    expect(isMovePreparing(machineDir)).toBe(false);
    expect(existsSync(join(voiceDir, "holding", "a.ogg"))).toBe(true);
    expect(existsSync(join(voiceDir, "holding.sqlite"))).toBe(true);
  });
});
