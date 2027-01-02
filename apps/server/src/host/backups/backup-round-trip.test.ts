import { expect, setSystemTime, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readJson, writeJson } from "../../core/files";
import {
  readActiveHostLease,
  readOrCreateHostId,
  writeActiveHostLease,
} from "../../core/host-lease";
import {
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  selfCommandOf,
} from "../../core/paths";
import { exec } from "../../core/proc";
import { SECRETS } from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import { readBackup } from "../health/backup-status";
import { backup, saidKeySaved, startBackup } from "./backup";
import { linesIn } from "./export";
import { restore } from "./restore";

// A backup's whole way, with the real restic, on this computer's own paths (Windows' drive letters included): setup's
// `backup start`, the nightly's snapshot, then the restore `use/backup.md` gives him: `restic restore` and an import
// into a new install. Synthetic data only (`bun test`'s own copy). Runs where restic is on the PATH: the Windows job puts
// the packaged one there.

const temp = (name: string) => mkdtempSync(join(tmpdir(), `life-${name}-`));

/** The export inside a restored snapshot: restic puts it back at its original path, under `target`. */
const restoredExportIn = (target: string) => {
  const manifest = readdirSync(target, { recursive: true, withFileTypes: true })
    .map((entry) => join(entry.parentPath, entry.name))
    .find((path) => path.endsWith("manifest.json"));
  if (manifest === undefined || manifest === "") {
    throw new Error("no export in the restored snapshot");
  }
  return dirname(manifest);
};

test.skipIf(Bun.which("restic") === null)(
  "a backup restic snapshotted comes back whole into a new install",
  async () => {
    const before = settings().backup;
    setSettings({ backup: null });
    const folder = temp("cloud");
    const staging = join(temp("staging"), "backup-staging");
    const target = temp("restored");
    const newInstall = temp("to");
    try {
      startBackup(folder);
      const independentKey = join(newInstall, "saved-key");
      copyFileSync(SECRETS.backupKey, independentKey);
      saidKeySaved();
      // The test copy nests state beneath data. The export carries it separately.
      const lines = Object.fromEntries(
        Object.entries(linesIn(OWNER_DATA_DIR)).filter(
          ([p]) => !p.startsWith("state/")
        )
      );
      expect(await backup({ staging })).toMatchObject({ state: "ok" });
      // Simulate losing the original computer. Only the separately saved key survives.
      rmSync(SECRETS.backupKey);
      const env = {
        ...process.env,
        RESTIC_PASSWORD_FILE: independentKey,
        RESTIC_REPOSITORY: join(folder, "Life backup", "restic"),
      };
      const list = () =>
        exec(
          [
            "restic",
            "snapshots",
            "--json",
            "--host",
            "life",
            "--tag",
            "daily,life,complete",
          ],
          { env, timeout: 120_000 }
        );
      const listed = await list();
      expect(listed).toMatchObject({ code: 0 });
      const parsedSnapshots: unknown = JSON.parse(listed.stdout);
      const snapshots = Array.isArray(parsedSnapshots)
        ? parsedSnapshots.flatMap((s: unknown): { id: string }[] =>
            typeof s === "object" &&
            s !== null &&
            "id" in s &&
            typeof s.id === "string"
              ? [{ id: s.id }]
              : []
          )
        : [];
      expect(snapshots.length).toBe(1);
      expect(readBackup()).toMatchObject({
        snapshot: snapshots[0]?.id.slice(0, 8),
        verifiedSnapshot: snapshots[0]?.id,
      });
      const restored = await exec(
        ["restic", "restore", String(snapshots[0]?.id), "--target", target],
        { env, timeout: 120_000 }
      );
      expect(restored).toMatchObject({ code: 0 });
      const to = {
        archive: join(newInstall, "archive"),
        data: join(newInstall, "data"),
        state: join(newInstall, "state"),
      };
      const r = await restore(restoredExportIn(target), to);
      expect(r.files).toBeGreaterThan(0);
      expect(readdirSync(staging)).toEqual(["manifest.json"]);
      expect(Object.keys(lines).length).toBeGreaterThan(0);
      expect(linesIn(to.data)).toEqual(lines);
      // The recovery key lives outside the export. Supply it to the restored install.
      copyFileSync(independentKey, join(to.state, "backup.key"));
      // Park the original host's lease before the restored install takes over the shared backup folder.
      const priorLease = readActiveHostLease(env.RESTIC_REPOSITORY);
      if (priorLease !== undefined) {
        writeActiveHostLease(env.RESTIC_REPOSITORY, {
          ...priorLease,
          parkedAt: priorLease.updatedAt,
          state: "parked",
        });
      }
      const next = await exec(selfCommandOf(["backup"]), {
        env: {
          ...process.env,
          HOME: newInstall,
          USERPROFILE: newInstall,
          LIFE_MACHINE_DIR: join(newInstall, "machine"),
          LIFE_OWNER_DATA_DIR: to.data,
          LIFE_STATE_DIR: to.state,
          NODE_ENV: "",
        },
        timeout: 120_000,
      });
      expect(next.code).toBe(0);
      expect(readActiveHostLease(env.RESTIC_REPOSITORY)).toMatchObject({
        hostId: readOrCreateHostId(join(newInstall, "machine")),
        state: "active",
      });
      const after = await list();
      expect(after.code).toBe(0);
      const status = readJson<{ verifiedSnapshot: string }>(
        join(to.state, "backup.json")
      );
      expect(status?.verifiedSnapshot).toBeString();
      expect(status?.verifiedSnapshot).not.toBe(snapshots[0]?.id);
      expect(JSON.parse(after.stdout)).toContainEqual(
        expect.objectContaining({ id: status?.verifiedSnapshot })
      );
    } finally {
      rmSync(SECRETS.backupKey, { force: true });
      setSettings({ backup: before ?? null });
      for (const dir of [folder, dirname(staging), target, newInstall]) {
        rmSync(dir, { force: true, recursive: true });
      }
    }
  },
  300_000
);

const PRIOR_BACKUP_STATUS = {
  bytes: 256,
  okAt: "2026-10-26T03:00:00.000Z",
  snapshot: "prior123",
  verifiedAt: "2026-10-26T03:00:10.000Z",
  verifiedSnapshot: "prior1234567890",
};

const runOlderResticTagCase = async ({
  prior,
  snapshotsReply,
  tagStdout,
}: {
  prior?: typeof PRIOR_BACKUP_STATUS;
  snapshotsReply: { code: number; stderr: string; stdout: string };
  tagStdout: string;
}) => {
  const before = settings().backup;
  const statusFile = join(LIFE_STATE_DIR, "backup.json");
  const staging = join(temp("staging"), "backup-staging");
  if (prior !== undefined) {
    writeJson(statusFile, prior);
  }
  // Sunday 25 Oct 2026, noon local: exercises Sunday forget --prune on success and confirms it is skipped on failure.
  setSystemTime(new Date(2026, 9, 25, 12));
  setSettings({
    backup: {
      password: "printf made-up-key",
      repository: join(dirname(staging), "restic"),
    },
  });
  const calls: string[][] = [];
  const fakeExec: typeof exec = async (cmd) => {
    await Promise.resolve();
    calls.push(cmd);
    if (cmd[1] === "backup") {
      return {
        code: 0,
        killed: null,
        stderr: "",
        stdout:
          '{"backup_end":"2026-10-27T12:00:05.000Z","snapshot_id":"pretag0011223344","total_bytes_processed":512}\n',
        timedOut: false,
      };
    }
    if (cmd[1] === "tag") {
      return {
        code: 0,
        killed: null,
        stderr: "",
        stdout: tagStdout,
        timedOut: false,
      };
    }
    if (cmd[1] === "snapshots") {
      return { ...snapshotsReply, killed: null, timedOut: false };
    }
    return { code: 0, killed: null, stderr: "", stdout: "", timedOut: false };
  };
  try {
    const result = await backup({ exec: fakeExec, staging });
    return {
      calls: calls.map((c) => c[1]),
      result,
      status: readBackup(),
    };
  } finally {
    setSystemTime();
    setSettings({ backup: before ?? null });
    rmSync(statusFile, { force: true });
    rmSync(dirname(staging), { force: true, recursive: true });
  }
};

test("older restic without JSON tag output resolves the rewritten complete snapshot ID via original", async () => {
  // restic < 0.17.3 (e.g. 0.16.4 on Ubuntu 24.04) ignores --json on `tag` and prints plain text.
  const { calls, result, status } = await runOlderResticTagCase({
    snapshotsReply: {
      code: 0,
      stderr: "",
      stdout: JSON.stringify([
        { id: "older0000", original: "someoneelse" },
        {
          id: "complete99887766554433221100",
          original: "pretag0011223344",
        },
      ]),
    },
    tagStdout:
      "create exclusive lock for repository\nmodified tags on 1 snapshots\n",
  });
  expect(result).toMatchObject({ state: "ok" });
  expect(calls).toStrictEqual([
    "cat",
    "backup",
    "check",
    "tag",
    "snapshots",
    "forget",
  ]);
  expect(status).toMatchObject({
    snapshot: "complete",
    verifiedSnapshot: "complete99887766554433221100",
  });
});

test("older restic lookup failure on non-zero snapshots exit fails the run, skips Sunday forget --prune and preserves prior verifiedSnapshot", async () => {
  const { calls, result, status } = await runOlderResticTagCase({
    prior: PRIOR_BACKUP_STATUS,
    snapshotsReply: { code: 1, stderr: "snapshots read failed", stdout: "" },
    tagStdout: "modified tags on 1 snapshots\n",
  });
  expect(result).toMatchObject({ state: "failed" });
  const error = result.state === "failed" ? result.error : undefined;
  expect(error).toContain("snapshots read failed");
  expect(calls).toStrictEqual(["cat", "backup", "check", "tag", "snapshots"]);
  expect(calls).not.toContain("forget");
  expect(status).toStrictEqual({ ...PRIOR_BACKUP_STATUS, error });
});

test("older restic lookup with exit 0 and no matching original fails the run, skips Sunday forget --prune and preserves prior verifiedSnapshot", async () => {
  // restic 0.16.4 exits 0 with this plain-text line when changeTags fails.
  const { calls, result, status } = await runOlderResticTagCase({
    prior: PRIOR_BACKUP_STATUS,
    snapshotsReply: {
      code: 0,
      stderr: "",
      stdout: JSON.stringify([{ id: "other999", original: "someoneelse" }]),
    },
    tagStdout: "no snapshots were modified\n",
  });
  expect(result).toMatchObject({ state: "failed" });
  const error = result.state === "failed" ? result.error : undefined;
  expect(error).toContain("pretag0011223344");
  expect(calls).toStrictEqual(["cat", "backup", "check", "tag", "snapshots"]);
  expect(calls).not.toContain("forget");
  expect(status).toStrictEqual({ ...PRIOR_BACKUP_STATUS, error });
});

test("restic 0.19+ tag exit 0 with changed_snapshots: 0 falls through to snapshots lookup, skips Sunday forget --prune and preserves prior verifiedSnapshot", async () => {
  // restic 0.19.1 prints {"message_type":"summary","changed_snapshots":0} and exits 0 when tag fails to rewrite the snapshot.
  const { calls, result, status } = await runOlderResticTagCase({
    prior: PRIOR_BACKUP_STATUS,
    snapshotsReply: {
      code: 0,
      stderr: "",
      stdout: JSON.stringify([{ id: "other999", original: "someoneelse" }]),
    },
    tagStdout: '{"message_type":"summary","changed_snapshots":0}\n',
  });
  expect(result).toMatchObject({ state: "failed" });
  const error = result.state === "failed" ? result.error : undefined;
  expect(error).toContain("pretag0011223344");
  expect(calls).toStrictEqual(["cat", "backup", "check", "tag", "snapshots"]);
  expect(calls).not.toContain("forget");
  expect(status).toStrictEqual({ ...PRIOR_BACKUP_STATUS, error });
});
