import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseLenientJsonlLines } from "../../core/jsonl";
import { systemZone } from "../../core/platform";
import { openReadOnly } from "../../core/sqlite";
import { Correction } from "../../records/correction";
import { Zone } from "../../records/zone";
import { turnRef } from "../../voice-server/voice-turns";
import { deletionsOf, isCut, isGone, refKeyOf } from "../corrections/deletions";
import { readUserVersion } from "../store/projection";
import { wall } from "../time/zone-store";
import { voiceUnitId } from "./unit-ids";

// Pure read-only resolver used by `startup-admission.ts` and `preserveComputerCallTwinDeletions` before
// `watch/voice.sqlite` refolds to v5 and the voice server purges `computer:*` recordings (28 Dec 2026).
// Preserves the exact `SAME_ASK_S` (2 s) + `IS_COPY` + per-source fallback mapping from pre-v5 `voice-turns.ts`
// so previously deleted computer speech never reappears in its overlapping Pendant recording.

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

const TURN_KEY = /^([^:]+):\d+$/u;
// Exact feed cursor grammar (`apps/voice-server/src/reads/feed.ts`: `SEQ = /^\d+(\.\d+)?$/`):
// `<seq>` or `<seq>.<began>` where `<seq>` is the last applied `change_log.seq`.
const FEED_CURSOR = /^(\d+)(?:\.(\d+))?$/;
const VOICE_STORE_V5 = 5;

const linesOf = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf-8").split("\n").slice(0, -1) : [];

const voiceDbOf = (stateDir: string) => join(stateDir, "watch", "voice.sqlite");
const voiceCursorOf = (stateDir: string) =>
  join(stateDir, "watch", "cursor.json");

const resolvedArchivePathOf = (o: {
  archivePath?: string;
  machineDir?: string;
}): string | undefined =>
  o.archivePath ??
  (o.machineDir === undefined
    ? undefined
    : join(o.machineDir, "voice", "archive.sqlite"));

export interface VoiceArchiveSeqState {
  hasComputerCalls: boolean;
  maxSeq: number;
}

/**
 * Verifies that `watch/cursor.json` proves a complete, settled projection (not mid-replay and not mid-incremental
 * pagination) whose sequence component matches `archiveState.maxSeq` when the archive holds `computer:*` recordings.
 * Rejects both lagging cursors (`cursorSeq < maxSeq`) and ahead-of-archive cursors (`cursorSeq > maxSeq`, which the
 * feed treats as a restore requiring replay from 0).
 */
function assertCursorCoversArchive(
  stateDir: string,
  archiveState?: VoiceArchiveSeqState
): void {
  const cursorPath = voiceCursorOf(stateDir);
  if (!existsSync(cursorPath)) {
    throw new Error(
      "watch/cursor.json is missing; refusing to drop computer-call twin deletion mapping without sync coverage proof"
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(cursorPath, "utf-8"));
  } catch (error) {
    throw new Error(
      "watch/cursor.json is unreadable; finish voice sync first",
      {
        cause: error,
      }
    );
  }
  const rawCursor: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "cursor")
      : undefined;
  const rawMore: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "more")
      : undefined;
  if (rawMore === true) {
    throw new Error(
      "watch/voice.sqlite stopped mid-incremental-sync (more=true); finish syncing voice feed before upgrading"
    );
  }
  const cursorStr = typeof rawCursor === "string" ? rawCursor : null;
  const match = cursorStr === null ? null : FEED_CURSOR.exec(cursorStr);
  const seqText = match?.[1];
  if (cursorStr === null || seqText === undefined || seqText.length === 0) {
    throw new Error(
      `watch/voice.sqlite cursor (${String(rawCursor)}) is incomplete; finish syncing voice feed before upgrading`
    );
  }
  const cursorSeq = Number(seqText);
  if (archiveState !== undefined) {
    if (cursorSeq < archiveState.maxSeq) {
      throw new Error(
        `watch/voice.sqlite cursor (${cursorStr}) lags behind voice archive (${archiveState.maxSeq}); finish syncing before upgrading`
      );
    }
    if (cursorSeq > archiveState.maxSeq) {
      throw new Error(
        `watch/voice.sqlite cursor (${cursorStr}) is ahead of voice archive (${archiveState.maxSeq}); replay voice feed before upgrading`
      );
    }
  }
}

export const correctionsFileOf = (dataDir: string) =>
  join(dataDir, "memory", "corrections.jsonl");

export function readVoiceDeletionsIn(dataDir: string) {
  const file = correctionsFileOf(dataDir);
  if (!existsSync(file)) {
    return null;
  }
  const parsed = parseLenientJsonlLines(linesOf(file), Correction);
  const d = deletionsOf(parsed);
  const names = [...d.refs, ...d.cuts.keys()];
  if (!names.some((r) => r.startsWith("unit_") || TURN_KEY.test(r))) {
    return null;
  }
  return d;
}

function localDateForDataDir(dataDir: string): (iso: string) => string {
  const zonesFile = join(dataDir, "memory", "zones.jsonl");
  const zones = parseLenientJsonlLines(linesOf(zonesFile), Zone)
    .map((z) => ({ from: Date.parse(z.from), tz: z.tz }))
    .toSorted((x, y) => x.from - y.from);
  const fallback = systemZone();
  return (iso: string) => {
    const at = Date.parse(iso);
    const tz =
      (zones.findLast((z) => z.from <= at) ?? zones[0])?.tz ?? fallback;
    return wall(iso, tz).day;
  };
}

interface TwinRow {
  at: string;
  conversation: string;
  job: string;
  turn: number;
  twinAt: string;
  twinJob: string;
  twinTurn: number;
}

/** Finds non-computer (Pendant) twin turns hidden by deleted computer turns, cuts, or conversation-days. */
export function findMissingPendantTwinRefs(o: {
  archivePath?: string;
  archiveState?: VoiceArchiveSeqState;
  dataDir: string;
  machineDir?: string;
  stateDir: string;
}): string[] {
  const d = readVoiceDeletionsIn(o.dataDir);
  if (!d) {
    return [];
  }
  if (o.archiveState && !o.archiveState.hasComputerCalls) {
    return [];
  }
  const archivePath = resolvedArchivePathOf(o);
  const hasArchiveFile = archivePath !== undefined && existsSync(archivePath);
  if (hasArchiveFile && o.archiveState === undefined) {
    throw new Error(
      "Could not verify voice archive sequence before dropping computer-call twin deletion mapping"
    );
  }
  const dbPath = voiceDbOf(o.stateDir);
  if (!existsSync(dbPath)) {
    if (hasArchiveFile) {
      throw new Error(
        "watch/voice.sqlite is missing while a voice archive exists and memory has voice deletions; rebuild the voice store before upgrading"
      );
    }
    return [];
  }
  const db = openReadOnly(dbPath);
  try {
    const version = readUserVersion(db);
    if (version >= VOICE_STORE_V5) {
      return [];
    }
    const tables = new Set(
      db
        .query<{ name: string }, []>(
          "select name from sqlite_master where type = 'table'"
        )
        .all()
        .map((r) => r.name)
    );
    if (tables.has("feed_state")) {
      const refolding = db
        .query<{ refolding: number }, []>(
          "select refolding from feed_state where id = 1"
        )
        .get()?.refolding;
      if (refolding !== undefined && refolding !== 0) {
        throw new Error(
          "watch/voice.sqlite is mid-refold; refusing to drop computer-call twin deletion mapping until voice projection is caught up"
        );
      }
    }
    assertCursorCoversArchive(o.stateDir, o.archiveState);
    if (
      !(
        tables.has("transcription_jobs") &&
        tables.has("turns") &&
        tables.has("conversations")
      )
    ) {
      return [];
    }
    const hasComputer =
      db
        .query(
          `select 1 from transcription_jobs where ${COMPUTER_RANGE("source_id")} limit 1`
        )
        .get() !== null;
    if (!hasComputer) {
      return [];
    }
    const localDate = localDateForDataDir(o.dataDir);
    const names = [...d.refs, ...d.cuts.keys()];
    const units = names.some((r) => r.startsWith("unit_"))
      ? db
          .query<{ endAt: string; id: string; startAt: string }, []>(
            `select c.id, c.start_at as startAt, c.end_at as endAt from conversations c
              where exists (select 1 from transcription_jobs k where ${COMPUTER_RANGE("k.source_id")}
                and k.capture_start >= strftime('%Y-%m-%dT%H:%M:%fZ', c.start_at, '-1 hour')
                and k.capture_start <= strftime('%Y-%m-%dT%H:%M:%fZ', c.end_at, '+${SAME_ASK_S} seconds'))`
          )
          .all()
          .filter((c) =>
            [c.startAt, c.endAt].some((at) =>
              d.refs.has(voiceUnitId(c.id, localDate(at)))
            )
          )
      : [];
    const unitJobIds = units.flatMap((c) =>
      db
        .query<{ id: string }, [string]>(
          "select distinct job_id as id from turns where conversation_id = ?"
        )
        .all(c.id)
        .map((r) => r.id)
    );
    const jobIds = [
      ...new Set([
        ...names.flatMap((r) => TURN_KEY.exec(r)?.[1] ?? []),
        ...unitJobIds,
      ]),
    ];
    if (jobIds.length === 0) {
      return [];
    }
    const rows = db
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

    const preserved = new Map<string, string>();
    for (const row of rows) {
      const hit = [
        `${row.job}:${row.turn}`,
        voiceUnitId(row.conversation, localDate(row.at)),
      ].some((named) => isGone(named, d) || isCut(named, d));
      if (!hit) {
        continue;
      }
      const ref = turnRef(row.twinJob, row.twinTurn, row.twinAt);
      const key = refKeyOf(ref);
      if (!(d.refs.has(key) || preserved.has(key))) {
        preserved.set(key, ref);
      }
    }
    return [...preserved.values()].toSorted();
  } finally {
    db.close();
  }
}

/** Fast check for startup admission: whether twin deletion preservation must run (or block on an incomplete store). */
export function needsComputerTwinDeletionPreservation(o: {
  archivePath?: string;
  dataDir: string;
  machineDir?: string;
  stateDir: string;
}): boolean {
  const d = readVoiceDeletionsIn(o.dataDir);
  if (!d) {
    return false;
  }
  const archivePath = resolvedArchivePathOf(o);
  const hasArchiveFile = archivePath !== undefined && existsSync(archivePath);
  const dbPath = voiceDbOf(o.stateDir);
  if (!existsSync(dbPath)) {
    return hasArchiveFile;
  }
  const db = openReadOnly(dbPath);
  try {
    const version = readUserVersion(db);
    if (version >= VOICE_STORE_V5) {
      return false;
    }
    const tables = new Set(
      db
        .query<{ name: string }, []>(
          "select name from sqlite_master where type = 'table'"
        )
        .all()
        .map((r) => r.name)
    );
    if (tables.has("feed_state")) {
      const refolding = db
        .query<{ refolding: number }, []>(
          "select refolding from feed_state where id = 1"
        )
        .get()?.refolding;
      if (refolding !== undefined && refolding !== 0) {
        return true;
      }
    }
    if (hasArchiveFile) {
      return true;
    }
    return (
      tables.has("transcription_jobs") &&
      db
        .query(
          `select 1 from transcription_jobs where ${COMPUTER_RANGE("source_id")} limit 1`
        )
        .get() !== null
    );
  } finally {
    db.close();
  }
}
