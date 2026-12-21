// The Hey Life Live Activity's rows (`push/hey-life-activity.ts`): each ask's activity token and latest state, the wakes
// that belong to it, and each phone's push-to-start token. Kept in the archive so a restart loses no state still owed.
import type { HeyLifeActivityPush } from "@life/push-relay/push";
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import {
  heyLifeAsk,
  heyLifeWake,
  liveActivityStartToken,
} from "@voice/db/schema";
import { asc, between, desc, eq, lt, notInArray, sql } from "drizzle-orm";

/** An ask's rows are kept this long after its first wake: past it, nothing of it is pushed any more. */
const ASK_KEPT_MS = 24 * 60 * 60 * 1000;
/** How far a wake start Life names may sit from the one the phone posted: its ISO coding drops below a millisecond. */
const WAKE_MATCH_MS = 1000;
/** Phones that start an activity: one per paired iPhone, with room for a rotated token or two. */
const MAX_START_TOKENS = 10;

export type HeyLifeAskRow = typeof heyLifeAsk.$inferSelect & {
  latest: HeyLifeActivityPush | null;
};

/**
 * Records a wake the phone marked as one of ask `askId`'s, and the ask itself on its first wake: true when this wake
 * opened the ask. Asks past a day go.
 */
export function markHeyLifeWake(
  db: Db,
  askId: string,
  wake: { end: number; start: number }
): boolean {
  const now = clock();
  return db.transaction((tx) => {
    const old = new Date(now.getTime() - ASK_KEPT_MS);
    tx.delete(heyLifeAsk).where(lt(heyLifeAsk.wakeStart, old)).run();
    tx.delete(heyLifeWake).where(lt(heyLifeWake.wakeStart, old)).run();
    tx.insert(heyLifeWake)
      .values({ askId, wakeStart: new Date(wake.start) })
      .onConflictDoNothing()
      .run();
    const isOpen =
      tx
        .select({ askId: heyLifeAsk.askId })
        .from(heyLifeAsk)
        .where(eq(heyLifeAsk.askId, askId))
        .get() !== undefined;
    tx.insert(heyLifeAsk)
      .values({
        askId,
        updatedAt: now,
        wakeEnd: new Date(wake.end),
        wakeStart: new Date(wake.start),
      })
      .onConflictDoNothing()
      .run();
    return !isOpen;
  });
}

/** The ask a wake starting at `wakeStart` belongs to: the nearest marked wake within `WAKE_MATCH_MS`, if any. */
export const askIdOfWake = (db: Db, wakeStart: number): string | null =>
  db
    .select({ askId: heyLifeWake.askId })
    .from(heyLifeWake)
    .where(
      between(
        heyLifeWake.wakeStart,
        new Date(wakeStart - WAKE_MATCH_MS),
        new Date(wakeStart + WAKE_MATCH_MS)
      )
    )
    .orderBy(asc(sql`abs(${heyLifeWake.wakeStart} - ${wakeStart})`))
    .get()?.askId ?? null;

export const readHeyLifeAsk = (db: Db, askId: string) =>
  (db.select().from(heyLifeAsk).where(eq(heyLifeAsk.askId, askId)).get() ??
    null) as HeyLifeAskRow | null;

/**
 * Keeps `push` as ask `askId`'s latest state (opening the ask, with `wake`, if no wake of it was marked): the number
 * it was kept under. `isShown`: the phone shows it already, so nothing is owed.
 */
export function keepHeyLifeState(
  db: Db,
  askId: string,
  push: HeyLifeActivityPush,
  {
    isShown = false,
    wake,
  }: { isShown?: boolean; wake: { end: number; start: number } }
): number {
  const now = clock();
  return db.transaction((tx) => {
    tx.insert(heyLifeAsk)
      .values({
        askId,
        updatedAt: now,
        wakeEnd: new Date(wake.end),
        wakeStart: new Date(wake.start),
      })
      .onConflictDoNothing()
      .run();
    const seq =
      (tx
        .select({ latestSeq: heyLifeAsk.latestSeq })
        .from(heyLifeAsk)
        .where(eq(heyLifeAsk.askId, askId))
        .get()?.latestSeq ?? 0) + 1;
    tx.update(heyLifeAsk)
      .set({
        latest: push,
        latestSeq: seq,
        updatedAt: now,
        ...(isShown ? { sentSeq: seq } : {}),
      })
      .where(eq(heyLifeAsk.askId, askId))
      .run();
    return seq;
  });
}

/** State `seq` of ask `askId` reached its activity (or needs no sending any more): a later one stays owed. */
export const markHeyLifeSent = (db: Db, askId: string, seq: number) =>
  db
    .update(heyLifeAsk)
    .set({ sentSeq: sql`max(${heyLifeAsk.sentSeq}, ${seq})` })
    .where(eq(heyLifeAsk.askId, askId))
    .run();

/** Ask `askId`'s activity token, as iOS rotates it (opening the ask, from now, if no wake of it was marked). */
export function storeHeyLifeToken(db: Db, askId: string, token: string) {
  const now = clock();
  db.insert(heyLifeAsk)
    .values({ askId, token, updatedAt: now, wakeEnd: now, wakeStart: now })
    .onConflictDoUpdate({
      set: { token, updatedAt: now },
      target: heyLifeAsk.askId,
    })
    .run();
}

/** A token Apple refused: no state goes to it any more. */
export const dropHeyLifeToken = (db: Db, token: string) =>
  db
    .update(heyLifeAsk)
    .set({ token: null })
    .where(eq(heyLifeAsk.token, token))
    .run();

/** A phone's push-to-start token; the newest `MAX_START_TOKENS` are kept. */
export function storeStartToken(db: Db, token: string) {
  const now = clock();
  db.transaction((tx) => {
    tx.insert(liveActivityStartToken)
      .values({ token, updatedAt: now })
      .onConflictDoUpdate({
        set: { updatedAt: now },
        target: liveActivityStartToken.token,
      })
      .run();
    const newest = tx
      .select({ token: liveActivityStartToken.token })
      .from(liveActivityStartToken)
      .orderBy(desc(liveActivityStartToken.updatedAt))
      .limit(MAX_START_TOKENS);
    tx.delete(liveActivityStartToken)
      .where(notInArray(liveActivityStartToken.token, newest))
      .run();
  });
}

/** Every phone's push-to-start token, newest first. */
export const listStartTokens = (db: Db): string[] =>
  db
    .select({ token: liveActivityStartToken.token })
    .from(liveActivityStartToken)
    .orderBy(desc(liveActivityStartToken.updatedAt))
    .all()
    .map((r) => r.token);

export const deleteStartToken = (db: Db, token: string) =>
  db
    .delete(liveActivityStartToken)
    .where(eq(liveActivityStartToken.token, token))
    .run();
