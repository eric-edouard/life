import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { parseLenientJsonlLines } from "../../core/jsonl";
import { systemZone } from "../../core/platform";
import { openReadOnly } from "../../core/sqlite";
import { Correction } from "../../records/correction";
import { Zone } from "../../records/zone";
import {
  hasComputerJobs,
  readComputerJobIds,
  readPendantTwins,
  readTwinProjectionState,
} from "../../voice-server/voice-archive-seq";
import { turnRef } from "../../voice-server/voice-turns";
import { deletionsOf, isCut, isGone, refKeyOf } from "../corrections/deletions";
import { CORRECTIONS, ZONES } from "../store/memory-paths";
import { readUserVersion } from "../store/projection";
import { wall } from "../time/zone-store";
import { voiceUnitId } from "./unit-ids";

// Pure read-only resolver used by `startup-admission.ts` and `preserveComputerCallTwinDeletions` before
// `watch/voice.sqlite` refolds to v5 and the voice server purges `computer:*` recordings (28 Dec 2026).
// Preserves the exact `SAME_ASK_S` (2 s) + `IS_COPY` + per-source fallback mapping from pre-v5 `voice-turns.ts`
// so previously deleted computer speech never reappears in its overlapping Pendant recording.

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
  join(dataDir, "memory", basename(CORRECTIONS));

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
  const zonesFile = join(dataDir, "memory", basename(ZONES));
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
    const { tables, isRefolding } = readTwinProjectionState(db);
    if (isRefolding) {
      throw new Error(
        "watch/voice.sqlite is mid-refold; refusing to drop computer-call twin deletion mapping until voice projection is caught up"
      );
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
    if (!hasComputerJobs(db)) {
      return [];
    }
    const localDate = localDateForDataDir(o.dataDir);
    const names = [...d.refs, ...d.cuts.keys()];
    const unitJobIds = names.some((r) => r.startsWith("unit_"))
      ? readComputerJobIds(db, (id, at) =>
          d.refs.has(voiceUnitId(id, localDate(at)))
        )
      : [];
    const jobIds = [
      ...new Set([
        ...names.flatMap((r) => TURN_KEY.exec(r)?.[1] ?? []),
        ...unitJobIds,
      ]),
    ];
    if (jobIds.length === 0) {
      return [];
    }
    const rows = readPendantTwins(db, jobIds);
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
    const { tables, isRefolding } = readTwinProjectionState(db);
    if (isRefolding) {
      return true;
    }
    if (hasArchiveFile) {
      return true;
    }
    return tables.has("transcription_jobs") && hasComputerJobs(db);
  } finally {
    db.close();
  }
}
