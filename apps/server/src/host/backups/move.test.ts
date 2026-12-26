import { afterEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MACHINE_DIR } from "../../core/platform";
import { nightly } from "../night/nightly";
import { voiceRun, voiceStart } from "../processes/voice";
import { appAnswer } from "../status/app-answer";
import { stage } from "./export";
import type { MoveDeps } from "./move";
import {
  discoverMoveSources,
  locateExportRoot,
  MoveError,
  moveStatus,
  prepareMove,
  repositoryPathOf,
  resumeMove,
} from "./move";
import {
  isMoveParked,
  readActiveHostLease,
  readOrCreateHostId,
  writeActiveHostLease,
  writeParkedState,
} from "./move-lease";
import { restoreFromMove } from "./move-restore";
import { beginMoveSwap } from "./move-swap";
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

    const prepared = await prepareMove({
      backup: () =>
        Promise.resolve({
          at: "2026-12-25T17:00:00.000Z",
          snapshotId: "life-snap-999",
          state: "ok",
        }),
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

  test("real stage() -> restoreFromMove() with production restore() preserves nested secrets on parked return", async () => {
    const cloud = makeTemp("life-cloud-real-");
    const repo = repositoryPathOf(cloud);
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "config"), "{}", "utf8");

    const stagedDir = makeTemp("life-real-stage-");
    await stage(stagedDir);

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
    mkdirSync(join(install.state, "agent-service", "t3"), { recursive: true });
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

    const { fakeExec } = makeFakeResticExec({
      lifeExportDir: stagedDir,
      validKey: "real-key",
    });

    // Uses production `restore()` (no deps.restore stub).
    const res = await restoreFromMove(
      { folder: cloud, key: "real-key" },
      {
        exec: fakeExec,
        install,
        isSetUp: () => true,
        machineDir,
        platform: "darwin",
        resticBin: "restic",
        startVoiceAfterRestore: false,
      }
    );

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
      expect(stoppedJobs.length).toBeGreaterThanOrEqual(3);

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
