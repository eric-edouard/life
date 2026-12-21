// The daily restic backup, like Life's: with RESTIC_REPOSITORY, RESTIC_PASSWORD and RESTIC_BINARY
// set (the Mac host), an export (export.ts) is staged beside the archive and snapshotted, tagged
// `daily` from host `voice`; on Sundays old snapshots are forgotten and pruned, then 5 % of the
// data read back. It replaces the archive snapshot under `archive/` (backup.ts), which runs only
// without it. The latest snapshot is a `backup_files` row (kind `restic`); the last error is kept in
// memory. The password goes to restic in its environment, never to a log; `GET /status` (readers
// see it) shows neither it nor the repository.

import { constants } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import {
  interpretResticBackup,
  isNoResticRepository,
  parseResticSummary,
  parseResticTaggedSnapshotId,
  RESTIC_CHECK_ARGS,
  resticBackupArgs,
  resticColdPackBackupArgs,
  resticCompleteTagArgs,
  resticForgetArgs,
  resticSnapshotArgs,
} from "@life/server/src/core/restic";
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
}

// A day's tries (index.ts tries at most hourly).
const TRIES = 3;
const SUNDAY = [resticForgetArgs("voice"), RESTIC_CHECK_ARGS];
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
  if (!(RESTIC_BINARY && RESTIC_PASSWORD && RESTIC_REPOSITORY)) {
    return null;
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RESTIC_PASSWORD,
    RESTIC_REPOSITORY,
  };
  // Fixed, so restic finds the day before's snapshot as its parent.
  const staging = join(dirname(DATABASE_PATH), "restic-staging");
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

  const exec = async (args: string[]) => {
    const { BUN_BE_BUN: _bunBeBun, ...childEnv } = env;
    const proc = Bun.spawn([RESTIC_BINARY, ...args, "--json"], {
      env: childEnv,
      stderr: "pipe",
      stdout: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return {
      code,
      error: `restic ${args[0]}: ${stderr.trim().slice(-300)}`,
      stderr,
      stdout,
    };
  };
  // One restic command; throws its stderr's end unless it exits with one of `ok`.
  const run = async (args: string[], ok = [0]) => {
    const r = await exec(args);
    if (!ok.includes(r.code)) {
      throw new Error(r.error);
    }
    return r;
  };

  const ensureRepository = async () => {
    const there = await exec(["cat", "config"]);
    if (isNoResticRepository(there.code, there.stderr)) {
      await run(["init"]);
    } else if (there.code !== 0) {
      throw new Error(there.error);
    }
  };

  async function snapshot(now: Date) {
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
    const outcome = interpretResticBackup(backup.code, backup.stderr);
    if (!outcome.complete) {
      throw new Error(outcome.error ?? backup.error);
    }
    const summary = parseResticSummary(backup.stdout);
    if (!summary) {
      throw new Error("restic backup: missing snapshot summary");
    }
    await run(resticCompleteTagArgs(summary.snapshot_id));
    const missed: string[] = [];
    recordResticSnapshot(db, summary, localDate(now));
    // ponytail: a Sunday the Mac sleeps through skips that week's pass; keep the last pass if that matters.
    for (const args of now.getDay() === 0 ? SUNDAY : []) {
      await run(args).catch((error: unknown) =>
        missed.push(error instanceof Error ? error.message : String(error))
      );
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
        try {
          await ensureRepository();
          await rm(coldStaging, { force: true, recursive: true });
          for (const key of keys) {
            const from = keyPath(AUDIO_DIR, key);
            const to = keyPath(coldStaging, key);
            await mkdir(dirname(to), { recursive: true });
            await copyFile(from, to, constants.COPYFILE_FICLONE);
          }
          const backup = await exec(
            resticColdPackBackupArgs(coldStaging, { json: false })
          );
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
          const tagged = await run(resticCompleteTagArgs(summary.snapshot_id));
          const snapshotId = parseResticTaggedSnapshotId(
            tagged.stdout,
            summary.snapshot_id
          );
          const verified = await run(resticSnapshotArgs(snapshotId));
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
          lastError = (error as Error).message;
          console.error(`restic: ${lastError}`);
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
