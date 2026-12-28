import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { isThere } from "../core/files";
import { IS_COMPILED_HELPER } from "../core/helper-environment";
import { LIFE_CODE_DIR } from "../core/paths";
import { allowlistEnv, exec } from "../core/proc";

const ArchiveSeqResult = z.object({
  error: z.string().optional(),
  hasComputerCalls: z.boolean().optional(),
  maxSeq: z.number().optional(),
  ok: z.boolean().optional(),
});

const PASSED_ENV = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "SystemRoot",
  "WINDIR",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "COMSPEC",
  "PATHEXT",
] as const;

interface ArchiveHost {
  resources: (helpers: string) => string;
  bunExecutable: string;
  lifeExecutable: string;
}

function launchForArchiveSeq(databasePath: string, host: ArchiveHost) {
  const helpers = dirname(process.execPath);
  const resources = host.resources(helpers);
  const baseEnv = allowlistEnv(PASSED_ENV);
  const bundleDir = join(resources, "voice-server");
  const bundleEntry = join(bundleDir, "index.js");
  if (!IS_COMPILED_HELPER && !existsSync(bundleEntry)) {
    const devEntry = join(
      LIFE_CODE_DIR,
      "apps",
      "voice-server",
      "src",
      "index.ts"
    );
    if (existsSync(devEntry)) {
      return {
        args: ["run", devEntry, "archive-seq"],
        binary: process.execPath,
        env: { ...baseEnv, DATABASE_PATH: databasePath },
      };
    }
  }
  const bunPath = join(helpers, host.bunExecutable);
  const lifePath = join(helpers, host.lifeExecutable);
  const useLifeFallback = !isThere(bunPath) && isThere(lifePath);
  return {
    args: [
      `--config=${join(bundleDir, "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      bundleEntry,
      "archive-seq",
    ],
    binary: useLifeFallback ? lifePath : bunPath,
    env: {
      ...baseEnv,
      ...(useLifeFallback ? { BUN_BE_BUN: "1" } : {}),
      DATABASE_PATH: databasePath,
    },
  };
}

/**
 * Runs read-only `voice-server archive-seq` over the CLI boundary for `databasePath` (never opens
 * `archive.sqlite` directly in `apps/server`).
 */
export async function readVoiceArchiveSeq(
  databasePath: string,
  host: ArchiveHost
): Promise<{ hasComputerCalls: boolean; maxSeq: number }> {
  const launch = launchForArchiveSeq(databasePath, host);
  const res = await exec([launch.binary, ...launch.args], {
    env: launch.env,
    timeout: 30_000,
  });
  const last = res.stdout.trim().split("\n").at(-1) ?? "";
  const parsed = ArchiveSeqResult.parse(JSON.parse(last));
  if (
    res.code !== 0 ||
    parsed.ok !== true ||
    parsed.hasComputerCalls === undefined ||
    parsed.maxSeq === undefined
  ) {
    throw new Error(
      `voice-server archive-seq failed: ${parsed.error ?? `exit ${res.code}`}`
    );
  }
  return {
    hasComputerCalls: parsed.hasComputerCalls,
    maxSeq: parsed.maxSeq,
  };
}

// The v4 projection is the last place we can recover deleted computer turns’ Pendant copies.
const COMPUTER_RANGE = (source: string) =>
  `(${source} >= 'computer:' and ${source} < 'computer;')`;
const SAME_ASK_S = 2;
const endOf = (turn: string) => `coalesce(${turn}.end_at, ${turn}.start_at)`;
const daysOf = (turn: string) =>
  `(julianday(${endOf(turn)}) - julianday(${turn}.start_at))`;
const SHARED_DAYS = (a: string, b: string) =>
  `(min(julianday(${endOf(a)}), julianday(${endOf(b)})) - max(julianday(${a}.start_at), julianday(${b}.start_at)))`;
const SHARES_HALF = (a: string, b: string, of: "a" | "shorter") =>
  `2 * ${SHARED_DAYS(a, b)} >= ${of === "a" ? daysOf(a) : `min(${daysOf(a)}, ${daysOf(b)})`}`;
const IS_COPY = (t: string, o: string) =>
  `(${SHARES_HALF(t, o, "shorter")} or ${SHARED_DAYS(t, o)} > ${SAME_ASK_S} / 86400.0)`;
const TWINS = `turns t
  join transcription_jobs j on j.id = t.job_id
  join turns o on o.start_at >= strftime('%Y-%m-%dT%H:%M:%fZ', t.start_at, '-1 hour')
    and o.start_at <= strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(t.end_at, t.start_at), '+${SAME_ASK_S} seconds')
    and julianday(coalesce(o.end_at, o.start_at)) >= julianday(t.start_at) - ${SAME_ASK_S} / 86400.0
  join transcription_jobs k on k.id = o.job_id and k.source_id <> j.source_id`;

interface TwinRow {
  at: string;
  conversation: string;
  job: string;
  turn: number;
  twinAt: string;
  twinJob: string;
  twinTurn: number;
}

export function readTwinProjectionState(db: Database) {
  const tables = new Set(
    db
      .query<{ name: string }, []>(
        "select name from sqlite_master where type = 'table'"
      )
      .all()
      .map((r) => r.name)
  );
  const refolding = tables.has("feed_state")
    ? db
        .query<{ refolding: number }, []>(
          "select refolding from feed_state where id = 1"
        )
        .get()?.refolding
    : undefined;
  return { tables, isRefolding: refolding !== undefined && refolding !== 0 };
}

export const hasComputerJobs = (db: Database) =>
  db
    .query(
      `select 1 from transcription_jobs where ${COMPUTER_RANGE("source_id")} limit 1`
    )
    .get() !== null;

export function readComputerJobIds(
  db: Database,
  matches: (id: string, at: string) => boolean
) {
  const units = db
    .query<{ endAt: string; id: string; startAt: string }, []>(
      `select c.id, c.start_at as startAt, c.end_at as endAt from conversations c
              where exists (select 1 from transcription_jobs k where ${COMPUTER_RANGE("k.source_id")}
                and k.capture_start >= strftime('%Y-%m-%dT%H:%M:%fZ', c.start_at, '-1 hour')
                and k.capture_start <= strftime('%Y-%m-%dT%H:%M:%fZ', c.end_at, '+${SAME_ASK_S} seconds'))`
    )
    .all()
    .filter((c) => matches(c.id, c.startAt) || matches(c.id, c.endAt));
  return units.flatMap((c) =>
    db
      .query<{ id: string }, [string]>(
        "select distinct job_id as id from turns where conversation_id = ?"
      )
      .all(c.id)
      .map((r) => r.id)
  );
}

export function readPendantTwins(db: Database, jobIds: string[]) {
  return db
    .query<TwinRow, [string]>(
      `select t.job_id as job, t.turn_index as turn, t.start_at as at, t.conversation_id as conversation,
            o.job_id as twinJob, o.turn_index as twinTurn, o.start_at as twinAt
          from ${TWINS}
          where t.job_id in (select value from json_each(?))
            and ${COMPUTER_RANGE("j.source_id")}
            and not ${COMPUTER_RANGE("coalesce(k.source_id, '')")}
            and (${IS_COPY("t", "o")} or not exists (select 1 from turns x
              join transcription_jobs y on y.id = x.job_id and y.source_id = k.source_id
              where x.start_at >= strftime('%Y-%m-%dT%H:%M:%fZ', t.start_at, '-1 hour')
                and x.start_at <= coalesce(t.end_at, t.start_at) and ${IS_COPY("t", "x")}))`
    )
    .all(JSON.stringify(jobIds));
}
