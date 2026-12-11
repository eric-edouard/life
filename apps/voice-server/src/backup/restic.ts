// The daily restic backup, like Life's: with RESTIC_REPOSITORY, RESTIC_PASSWORD and RESTIC_BINARY
// set (the Mac host), an export (export.ts) is staged beside the archive and snapshotted, tagged
// `daily` from host `voice`; on Sundays old snapshots are forgotten and pruned, then 5 % of the
// data read back. It replaces the archive snapshot under `archive/` (backup.ts), which runs only
// without it. The latest snapshot is a `backup_files` row (kind `restic`); the last error is kept in
// memory. The password goes to restic in its environment, never to a log; `GET /status` (readers
// see it) shows neither it nor the repository.

import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { clock } from "@life/server/src/core/clock";
import {
  interpretResticBackup,
  isNoResticRepository,
  parseResticSummary,
  RESTIC_CHECK_ARGS,
  resticBackupArgs,
  resticCompleteTagArgs,
  resticForgetArgs,
} from "@life/server/src/core/restic";
import type { Db } from "@voice/db";
import {
  latestResticSnapshot,
  recordResticSnapshot,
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
  const env = { ...process.env, RESTIC_PASSWORD, RESTIC_REPOSITORY };
  // Fixed, so restic finds the day before's snapshot as its parent.
  const staging = join(dirname(DATABASE_PATH), "restic-staging");
  let lastError: string | null = null;
  let tries = { date: "", n: 0 };
  let busy = false;

  const exec = async (args: string[]) => {
    const proc = Bun.spawn([RESTIC_BINARY, ...args, "--json"], {
      env,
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

  async function snapshot(now: Date) {
    // No repository there yet: the first snapshot makes it (the same read as Life's own backup).
    const there = await exec(["cat", "config"]);
    if (isNoResticRepository(there.code, there.stderr)) {
      await run(["init"]);
    } else if (there.code !== 0) {
      throw new Error(there.error);
    }
    const date = localDate(now);
    const previous = await readFile(`${staging}.date`, "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") {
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
    await exportArchive(
      db,
      AUDIO_DIR,
      staging,
      archiveWorkerUrl,
      join(dirname(DATABASE_PATH), "restic-hash-cache.json"),
      true
    );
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
      // biome-ignore lint/performance/noAwaitInLoops: forget, then check
      await run(args).catch((error: Error) => missed.push(error.message));
    }
    return missed.join("; ") || null;
  }

  return {
    // Today's snapshot, unless it is taken, three tries failed today, or one runs. True once taken.
    async daily(now = clock()) {
      const date = localDate(now);
      const taken = resticKeptOn(db, date);
      if (tries.date !== date) {
        tries = { date, n: 0 };
      }
      if (taken || busy || tries.n >= TRIES) {
        return false;
      }
      busy = true;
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
      } finally {
        busy = false;
      }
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
