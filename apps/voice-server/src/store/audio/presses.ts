// Button presses (docs/voice/research/hey-life.md): persisted per source, accelerated through
// block closure and settled once Mac ordered proof and any overlapping jobs cover `pressedAt`.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import {
  buttonPresses,
  sources,
  speechFragments,
  transcriptionJobs,
  unfinishedJobStates,
} from "@voice/db/schema";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from "drizzle-orm";

import { logChange } from "../housekeeping/change-log";
import { waitingSpans } from "../jobs/held-recordings";

type ButtonPressRow = typeof buttonPresses.$inferSelect;

/** How far back before a press an overlapping unfinished job can still hold words for it. */
const PRESS_OVERLAP_LOOKBACK_MS = 120_000;
/** Ancient pending presses that never received audio coverage expire rather than holding forever. */
const PRESS_EXPIRE_MS = 3_600_000;

const hasOpenWorkForPress = (
  tx: Db,
  sourceId: string,
  pressedMs: number
): boolean => {
  const pressedDate = new Date(pressedMs);
  const openBefore = tx
    .select({ id: speechFragments.id })
    .from(speechFragments)
    .where(
      and(
        eq(speechFragments.sourceId, sourceId),
        isNotNull(speechFragments.objectKey),
        lte(speechFragments.captureStart, pressedDate)
      )
    )
    .limit(1)
    .get();
  if (
    openBefore ||
    waitingSpans(tx).some(
      (held) => held.sourceId === sourceId && held.start <= pressedMs
    )
  ) {
    return true;
  }
  const lookbackDate = new Date(pressedMs - PRESS_OVERLAP_LOOKBACK_MS);
  const unfinished = tx
    .select({ id: transcriptionJobs.id })
    .from(transcriptionJobs)
    .where(
      and(
        eq(transcriptionJobs.sourceId, sourceId),
        inArray(transcriptionJobs.state, [...unfinishedJobStates]),
        sql`(${transcriptionJobs.captureStart} is null or ${transcriptionJobs.captureStart} <= ${pressedMs})`,
        sql`(${transcriptionJobs.captureEnd} is null or ${transcriptionJobs.captureEnd} >= ${lookbackDate.getTime()})`
      )
    )
    .limit(1)
    .get();
  return Boolean(unfinished);
};

const hasAudioCoverageForPress = (
  tx: Db,
  sourceId: string,
  pressedMs: number
): boolean => {
  const pressedDate = new Date(pressedMs);
  const source = tx
    .select({
      heardThrough: sources.heardThrough,
      sentThrough: sources.sentThrough,
    })
    .from(sources)
    .where(eq(sources.id, sourceId))
    .get();
  if (
    source?.sentThrough &&
    source.heardThrough &&
    source.sentThrough.getTime() >= pressedMs &&
    source.heardThrough.getTime() >= pressedMs
  ) {
    return true;
  }
  const coveredFragment = tx
    .select({ id: speechFragments.id })
    .from(speechFragments)
    .where(
      and(
        eq(speechFragments.sourceId, sourceId),
        isNull(speechFragments.objectKey),
        gte(speechFragments.captureEnd, pressedDate)
      )
    )
    .limit(1)
    .get();
  if (coveredFragment) {
    return true;
  }
  const settledJob = tx
    .select({ id: transcriptionJobs.id })
    .from(transcriptionJobs)
    .where(
      and(
        eq(transcriptionJobs.sourceId, sourceId),
        gte(transcriptionJobs.captureEnd, pressedDate)
      )
    )
    .limit(1)
    .get();
  return Boolean(settledJob);
};

const isPressCoveredAndComplete = (
  tx: Db,
  sourceId: string,
  pressedMs: number
): boolean =>
  !hasOpenWorkForPress(tx, sourceId, pressedMs) &&
  hasAudioCoverageForPress(tx, sourceId, pressedMs);

/** Records a live short press idempotently. A repeat with the same `id` returns the stored row. */
const recordPress = (
  db: Db,
  press: { id: string; pressedAt: Date; sourceId: string }
): ButtonPressRow =>
  db.transaction((tx) => {
    const existing = tx
      .select()
      .from(buttonPresses)
      .where(eq(buttonPresses.id, press.id))
      .get();
    if (existing) {
      return existing;
    }
    const [row] = tx
      .insert(buttonPresses)
      .values({
        id: press.id,
        pressedAt: press.pressedAt,
        receivedAt: clock(),
        sourceId: press.sourceId,
      })
      .returning()
      .all();
    if (row === undefined) {
      throw new Error("button press write lost");
    }
    return row;
  });

/** Pending (unsettled) press capture instants for one source, oldest first. */
const pendingPressesForSource = (db: Db, sourceId: string): number[] =>
  db
    .select({ pressedAt: buttonPresses.pressedAt })
    .from(buttonPresses)
    .where(
      and(eq(buttonPresses.sourceId, sourceId), isNull(buttonPresses.readyAt))
    )
    .orderBy(asc(buttonPresses.pressedAt))
    .all()
    .map((row) => row.pressedAt.getTime());

/** Current rows for feed press refs. */
const pressesByIds = (db: Db, ids: string[]): ButtonPressRow[] => {
  if (ids.length === 0) {
    return [];
  }
  return db
    .select()
    .from(buttonPresses)
    .where(inArray(buttonPresses.id, ids))
    .orderBy(asc(buttonPresses.pressedAt), asc(buttonPresses.id))
    .all();
};

const comparePendingPresses = (
  a: ButtonPressRow,
  b: ButtonPressRow
): number => {
  const delta = a.pressedAt.getTime() - b.pressedAt.getTime();
  if (delta !== 0) {
    return delta;
  }
  if (a.id < b.id) {
    return -1;
  }
  if (a.id > b.id) {
    return 1;
  }
  return 0;
};

/** Marks pending presses ready once the phone's audio covers `pressedAt`, then logs to `change_log`. */
const settlePendingPresses = (db: Db, now = clock()): ButtonPressRow[] => {
  const pending = db
    .select()
    .from(buttonPresses)
    .where(isNull(buttonPresses.readyAt))
    .all()
    .sort(comparePendingPresses);
  if (pending.length === 0) {
    return [];
  }
  const nowMs = now.getTime();
  const settled: ButtonPressRow[] = [];

  db.transaction((tx) => {
    const ready = pending.filter((press) => {
      const pressedMs = press.pressedAt.getTime();
      const isExpired = nowMs - press.receivedAt.getTime() >= PRESS_EXPIRE_MS;
      return (
        isExpired || isPressCoveredAndComplete(tx, press.sourceId, pressedMs)
      );
    });
    for (const press of ready) {
      const [updated] = tx
        .update(buttonPresses)
        .set({ readyAt: now })
        .where(
          and(eq(buttonPresses.id, press.id), isNull(buttonPresses.readyAt))
        )
        .returning()
        .all();
      if (updated !== undefined) {
        settled.push(updated);
      }
    }
    if (settled.length > 0) {
      logChange(
        tx,
        "press",
        settled.map((row) => row.id)
      );
    }
  });

  return settled;
};

export {
  PRESS_OVERLAP_LOOKBACK_MS,
  pendingPressesForSource,
  pressesByIds,
  recordPress,
  settlePendingPresses,
};
