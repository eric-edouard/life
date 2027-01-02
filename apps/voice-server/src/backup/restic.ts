// The daily restic backup, like Life's: with RESTIC_REPOSITORY, RESTIC_PASSWORD and RESTIC_BINARY
// set (the Mac host), an export (export.ts) is staged beside the archive and snapshotted, tagged
// `daily` from host `voice`; on Sundays old snapshots are forgotten and pruned, then 5 % of the
// data read back. It replaces the archive snapshot under `archive/` (backup.ts), which runs only
// without it. The latest snapshot is a `backup_files` row (kind `restic`); the last error is kept in
// memory. The password goes to restic in its environment, never to a log; `GET /status` (readers
// see it) shows neither it nor the repository.

import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { clock, HOUR, MIN } from "@life/server/src/core/clock";
import { cmdBehindOtherWork } from "@life/server/src/core/cpu-priority";
import { readJson, writeJson } from "@life/server/src/core/files";
import { appMachineDir } from "@life/server/src/core/helper-environment";
import {
  interpretResticBackup,
  isLocalRepository,
  isNoResticRepository,
  parseResticSummary,
  parseResticTaggedSnapshotId,
  RESTIC_CHECK_ARGS,
  RESTIC_COMPLETE_TAG,
  resticBackupArgs,
  resticColdPackBackupArgs,
  resticCompleteTagArgs,
  resticForgetArgs,
  resticSnapshotArgs,
} from "@life/server/src/core/restic";
import { runWithResticLockRecovery } from "@life/server/src/core/restic-locks";
import type { Db } from "@voice/db";

import {
  keyPath,
  latestResticSnapshot,
  recordResticSnapshot,
  reportError,
  resticKeptOn,
} from "../store/index";
import { exportArchive } from "./export";

interface BackupConfig {
  AUDIO_DIR?: string;
  DATABASE_PATH: string;
  RESTIC_BINARY?: string;
  RESTIC_PASSWORD?: string;
  RESTIC_REPOSITORY?: string;
  coldPacksTimeoutMs?: number;
}

const TAKEN_OVER_ERROR = "Another computer took over Life.";
// A day's tries (index.ts tries at most hourly).
const TRIES = 3;
const DEFAULT_RESTIC_TIMEOUT_MS = HOUR;
const COLD_PACKS_TIMEOUT_MS = 10 * MIN;
const SUNDAY = [resticForgetArgs("voice")];
// The Mac's day (YYYY-MM-DD), as Sunday is: a day's snapshot and its tries follow the owner's clock.
const localDate = (at: Date) => at.toLocaleDateString("sv-SE");

// Audio the archive refers to that AUDIO_DIR no longer holds: the snapshot still goes, and the
// daily triage reads why.
const reportMissingAudio = (db: Db, missingAudio: number): void => {
  if (missingAudio > 0) {
    reportError(
      db,
      "restic backup",
      new Error(`${missingAudio} audio files the archive refers to are missing`)
    );
  }
};

const HOST_ID_RE = /^[a-zA-Z0-9-]{8,128}$/u;
const readVoiceHostId = (machineDir: string): string | undefined => {
  const path = join(machineDir, "host-id");
  try {
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
      return undefined;
    }
    const buf = Buffer.alloc(256);
    const fd = openSync(path, "r");
    try {
      const n = readSync(fd, buf, 0, buf.length, 0);
      if (n === 0 || n === buf.length) {
        return undefined;
      }
      const id = buf.subarray(0, n).toString("utf8").trim();
      return HOST_ID_RE.test(id) ? id : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
};

const voiceMachineDir = (): string =>
  process.env.LIFE_MACHINE_DIR !== undefined &&
  process.env.LIFE_MACHINE_DIR !== ""
    ? process.env.LIFE_MACHINE_DIR
    : appMachineDir(process.platform, process.env, homedir());

/** Read-only check for local park marker or active-host lease owned by another host. */
async function isVoiceHostTakenOver(
  repository: string | undefined
): Promise<boolean> {
  const machineDir = voiceMachineDir();
  if (existsSync(join(machineDir, "move-parked.json"))) {
    return true;
  }
  if (
    repository === undefined ||
    repository === "" ||
    !isLocalRepository(repository)
  ) {
    return false;
  }
  try {
    const raw: unknown = await Bun.file(
      join(dirname(resolve(repository)), "active-host.json")
    ).json();
    if (
      typeof raw !== "object" ||
      raw === null ||
      !("state" in raw) ||
      !("hostId" in raw) ||
      raw.state !== "active" ||
      typeof raw.hostId !== "string" ||
      raw.hostId === ""
    ) {
      return false;
    }
    const idFile = join(machineDir, "host-id");
    if (!existsSync(idFile)) {
      return true;
    }
    return (await Bun.file(idFile).text()).trim() !== raw.hostId;
  } catch {
    return false;
  }
}

export function resticFor(
  db: Db,
  config: BackupConfig,
  archiveWorkerUrl: string
) {
  const {
    AUDIO_DIR,
    DATABASE_PATH,
    RESTIC_BINARY,
    RESTIC_PASSWORD,
    RESTIC_REPOSITORY,
  } = config;
  if (
    RESTIC_BINARY === undefined ||
    RESTIC_BINARY === "" ||
    RESTIC_PASSWORD === undefined ||
    RESTIC_PASSWORD === "" ||
    RESTIC_REPOSITORY === undefined ||
    RESTIC_REPOSITORY === ""
  ) {
    return null;
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RESTIC_PASSWORD,
    RESTIC_REPOSITORY,
  };
  // Fixed, so restic finds the day before's snapshot as its parent.
  const staging = join(dirname(DATABASE_PATH), "restic-staging");
  const voiceBackupPath = join(dirname(DATABASE_PATH), "voice-backup.json");
  const writeVoiceBackupStatus = (patch: Record<string, unknown>) => {
    const current = readJson<Record<string, unknown>>(voiceBackupPath) ?? {};
    writeJson(voiceBackupPath, { ...current, ...patch });
  };
  let lastError: string | null = null;
  let tries = { date: "", n: 0 };
  let busy = false;
  const withLock = async <T>(
    work: () => Promise<T>,
    whenBusy: T
  ): Promise<T> => {
    if (busy) {
      return whenBusy;
    }
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  };

  const execute = async (
    args: string[],
    timeoutMs = DEFAULT_RESTIC_TIMEOUT_MS
  ) => {
    const { BUN_BE_BUN: _bunBeBun, ...childEnv } = env;
    const proc = Bun.spawn(
      cmdBehindOtherWork([RESTIC_BINARY, ...args, "--json"], process.platform),
      {
        env: childEnv,
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    const state = { timedOut: false };
    const timer = setTimeout(() => {
      state.timedOut = true;
      try {
        proc.kill("SIGKILL");
      } catch {
        // Process already exited.
      }
    }, timeoutMs);
    try {
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return {
        code: state.timedOut ? -1 : code,
        error: state.timedOut
          ? `restic ${args[0]}: timed out after ${timeoutMs} ms`
          : `restic ${args[0]}: ${stderr.trim().slice(-300)}`,
        stderr,
        stdout,
        timedOut: state.timedOut,
      };
    } finally {
      clearTimeout(timer);
    }
  };
  const exec = (args: string[], timeout = DEFAULT_RESTIC_TIMEOUT_MS) =>
    runWithResticLockRecovery(RESTIC_REPOSITORY, args, timeout, execute);
  // One restic command; throws its stderr's end unless it exits with one of `ok`.
  const run = async (
    args: string[],
    ok = [0],
    timeoutMs = DEFAULT_RESTIC_TIMEOUT_MS
  ) => {
    const r = await exec(args, timeoutMs);
    if (!ok.includes(r.code)) {
      throw new Error(r.error);
    }
    return r;
  };

  const ensureRepository = async (timeoutMs = DEFAULT_RESTIC_TIMEOUT_MS) => {
    const there = await exec(["cat", "config"], timeoutMs);
    if (there.timedOut) {
      throw new Error(there.error);
    }
    if (isNoResticRepository(there.code, there.stderr)) {
      await run(["init"], [0], timeoutMs);
    } else if (there.code !== 0) {
      throw new Error(there.error);
    }
  };

  // Looks up the rewritten complete snapshot when `restic tag` did not report `new_snapshot_id` (older restic or silent no-op).
  const findTaggedSnapshotId = async (originalId: string): Promise<string> => {
    const listed = await run([
      "snapshots",
      "--host",
      "voice",
      "--tag",
      `daily,voice,${RESTIC_COMPLETE_TAG}`,
    ]);
    try {
      const snapshots: unknown = JSON.parse(listed.stdout);
      const entries: unknown[] = Array.isArray(snapshots) ? snapshots : [];
      const match = entries.find(
        (entry): entry is { id: string; original: string } =>
          typeof entry === "object" &&
          entry !== null &&
          "original" in entry &&
          entry.original === originalId &&
          "id" in entry &&
          typeof entry.id === "string" &&
          entry.id.length > 0
      );
      if (match) {
        return match.id;
      }
    } catch {
      // Invalid JSON falls through to throw below.
    }
    throw new Error(
      `restic tag: could not find complete snapshot rewritten from ${originalId}`
    );
  };

  async function snapshot(now: Date) {
    if (await isVoiceHostTakenOver(RESTIC_REPOSITORY)) {
      throw new Error(TAKEN_OVER_ERROR);
    }
    // No repository there yet: the first snapshot makes it (the same read as Life's own backup).
    await ensureRepository();
    const date = localDate(now);
    const previous = await readFile(`${staging}.date`, "utf8").catch(
      (error: unknown) => {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          return null;
        }
        throw error;
      }
    );
    // One day's immutable staging survives retries; the next day replaces the derived copy.
    if (previous !== date) {
      await rm(staging, { force: true, recursive: true });
      await writeFile(`${staging}.date`, date);
    }
    const exported = await exportArchive(
      db,
      AUDIO_DIR,
      staging,
      archiveWorkerUrl,
      join(dirname(DATABASE_PATH), "restic-hash-cache.json"),
      true
    );
    reportMissingAudio(db, exported.missingAudio);
    // The staging is new each day (new inodes and ctimes, the same mtimes): only content that
    // changed is read again. Exit 3 is incomplete: never marked taken and never triggers forget --prune.
    const backup = await exec(
      resticBackupArgs("voice", staging, { json: false })
    );
    if (backup.timedOut) throw new Error(backup.error);
    const outcome = interpretResticBackup(backup.code, backup.stderr);
    if (!outcome.complete) {
      throw new Error(outcome.error ?? backup.error);
    }
    const summary = parseResticSummary(backup.stdout);
    if (!summary) {
      throw new Error("restic backup: missing snapshot summary");
    }
    // Verify the repository before qualifying the snapshot as `complete` so a failed check is never offered for restore.
    const checked = await exec(RESTIC_CHECK_ARGS);
    if (checked.code !== 0) {
      const verifyError =
        checked.stderr.trim().slice(-300) ||
        (checked.timedOut ? checked.error : "restic check failed");
      try {
        writeVoiceBackupStatus({ error: checked.error, verifyError });
      } catch {
        // A full disk must not mask the verification failure.
      }
      throw new Error(checked.error);
    }
    if (await isVoiceHostTakenOver(RESTIC_REPOSITORY)) {
      throw new Error(TAKEN_OVER_ERROR);
    }
    const tagged = await run(resticCompleteTagArgs(summary.snapshot_id));
    const parsedSnapshotId = parseResticTaggedSnapshotId(
      tagged.stdout,
      summary.snapshot_id
    );
    const snapshotId =
      parsedSnapshotId !== summary.snapshot_id
        ? parsedSnapshotId
        : await findTaggedSnapshotId(summary.snapshot_id);
    const missed: string[] = [];
    recordResticSnapshot(
      db,
      { ...summary, snapshot_id: snapshotId },
      localDate(now)
    );
    // ponytail: a Sunday the Mac sleeps through skips that week's pass; keep the last pass if that matters.
    for (const args of now.getDay() === 0 ? SUNDAY : []) {
      await run(args).catch((error: unknown) =>
        missed.push(error instanceof Error ? error.message : String(error))
      );
    }
    try {
      writeVoiceBackupStatus({
        error: missed.join("; ") || undefined,
        verifiedAt: now.toISOString(),
        verifiedHostId: readVoiceHostId(voiceMachineDir()),
        verifiedSnapshot: snapshotId,
        verifyError: undefined,
      });
    } catch (error) {
      missed.push(error instanceof Error ? error.message : String(error));
    }
    return missed.join("; ") || null;
  }

  return {
    // Takes a permanent `--tag cold-packs` restic snapshot of the named raw packs (never touched
    // by Sunday's `--tag daily,voice,complete` forget pass) and verifies it exists in the repo.
    archiveColdPacks(keys: string[]): Promise<string | null> {
      if (keys.length === 0 || AUDIO_DIR === undefined || AUDIO_DIR === "") {
        return Promise.resolve(null);
      }
      return withLock(async () => {
        const coldStaging = join(
          dirname(DATABASE_PATH),
          "restic-cold-packs-staging"
        );
        const coldTimeoutMs =
          config.coldPacksTimeoutMs ?? COLD_PACKS_TIMEOUT_MS;
        try {
          await ensureRepository(coldTimeoutMs);
          await rm(coldStaging, { force: true, recursive: true });
          for (const key of keys) {
            const from = keyPath(AUDIO_DIR, key);
            const to = keyPath(coldStaging, key);
            await mkdir(dirname(to), { recursive: true });
            await copyFile(from, to, constants.COPYFILE_FICLONE);
          }
          const backup = await exec(
            resticColdPackBackupArgs(coldStaging, { json: false }),
            coldTimeoutMs
          );
          if (backup.timedOut) throw new Error(backup.error);
          const outcome = interpretResticBackup(backup.code, backup.stderr);
          if (!outcome.complete) {
            throw new Error(outcome.error ?? backup.error);
          }
          const summary = parseResticSummary(backup.stdout);
          if (!summary) {
            throw new Error(
              "restic cold-packs backup: missing snapshot summary"
            );
          }
          const tagged = await run(
            resticCompleteTagArgs(summary.snapshot_id),
            [0],
            coldTimeoutMs
          );
          const snapshotId = parseResticTaggedSnapshotId(
            tagged.stdout,
            summary.snapshot_id
          );
          const verified = await run(
            resticSnapshotArgs(snapshotId),
            [0],
            coldTimeoutMs
          );
          const listed: unknown = JSON.parse(verified.stdout);
          const found = Array.isArray(listed)
            ? listed.some((entry: unknown) => {
                if (
                  typeof entry !== "object" ||
                  entry === null ||
                  !("id" in entry) ||
                  typeof entry.id !== "string"
                ) {
                  return false;
                }
                return (
                  entry.id === snapshotId ||
                  entry.id.startsWith(snapshotId) ||
                  snapshotId.startsWith(entry.id)
                );
              })
            : false;
          if (!found) {
            throw new Error(
              `restic cold-packs verify: snapshot ${snapshotId} not listed`
            );
          }
          return snapshotId;
        } finally {
          await rm(coldStaging, { force: true, recursive: true });
        }
      }, null);
    },
    // Today's snapshot, unless it is taken, three tries failed today, or one runs. True once taken.
    daily(now = clock()) {
      const date = localDate(now);
      const taken = resticKeptOn(db, date);
      if (tries.date !== date) {
        tries = { date, n: 0 };
      }
      if (taken || tries.n >= TRIES) {
        return Promise.resolve(false);
      }
      return withLock(async () => {
        tries.n += 1;
        try {
          lastError = await snapshot(now);
          await rm(staging, { force: true, recursive: true });
          await rm(`${staging}.date`, { force: true });
          return true;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
          if (lastError !== TAKEN_OVER_ERROR) {
            try {
              writeVoiceBackupStatus({ error: lastError });
            } catch {
              // A full disk must not mask the backup error already held in memory.
            }
          }
          process.stderr.write(`restic: ${lastError}\n`);
          return false;
        }
      }, false);
    },
    // `GET /status` `backup.restic`.
    status() {
      const latest = latestResticSnapshot(db);
      return {
        lastError,
        lastSnapshotAt: latest?.at.toISOString() ?? null,
      };
    },
  };
}

export type Restic = NonNullable<ReturnType<typeof resticFor>>;
