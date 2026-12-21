// The Hey Life Live Activity's rows (`push/hey-life-activity.ts`): each ask's latest state, its activities (one per
// phone, each with its token and the last state sent to it), the wakes that belong to it, and each phone's
// push-to-start token. Kept in the archive so a restart loses no state still owed.
import { clock } from "@life/server/src/core/clock";
import { ASK_JOIN_GAP_MS } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";
import {
  heyLifeActivityToken,
  heyLifeAsk,
  heyLifeWake,
  liveActivityStartToken,
} from "@voice/db/schema";
import {
  and,
  asc,
  between,
  desc,
  eq,
  lt,
  ne,
  notInArray,
  sql,
} from "drizzle-orm";

/** An ask's rows are kept this long after its first wake: past it, nothing of it is pushed any more. */
export const ASK_KEPT_MS = 24 * 60 * 60 * 1000;
/** End of the window during which speech after `wakeEndMs` still joins the ask (`core/quiet.ts`). */
export const heyLifeJoinsUntilOf = (wakeEndMs: number) =>
  wakeEndMs + ASK_JOIN_GAP_MS;
/** Current epoch ms from Life's clock, for `push/hey-life-activity.ts`. */
export const heyLifeNow = () => clock().getTime();
/** How far a wake start Life names may sit from the one the phone posted: its ISO coding drops below a millisecond. */
const WAKE_MATCH_MS = 1000;
/** Phones that start an activity: one per paired iPhone, with room for a rotated token or two. */
const MAX_START_TOKENS = 10;

interface Wake {
  end: number;
  start: number;
}

/** An outcome's words stay this long after it reached every activity: a second phone's token may come late. */
export const OVER_KEPT_MS = 15 * 60 * 1000;

/**
 * Clears the words of every ask over for `OVER_KEPT_MS`, and deletes every ask whose first wake is past a day old,
 * with its activities and wakes.
 */
export function pruneHeyLifeAsks(db: Db) {
  const now = clock().getTime();
  const old = new Date(now - ASK_KEPT_MS);
  db.transaction((tx) => {
    tx.update(heyLifeAsk)
      .set({ latest: null })
      .where(
        and(
          eq(heyLifeAsk.isOver, true),
          lt(heyLifeAsk.updatedAt, new Date(now - OVER_KEPT_MS))
        )
      )
      .run();
    const gone = tx
      .select({ askId: heyLifeAsk.askId })
      .from(heyLifeAsk)
      .where(lt(heyLifeAsk.wakeStart, old));
    tx.delete(heyLifeActivityToken)
      .where(sql`${heyLifeActivityToken.askId} in ${gone}`)
      .run();
    tx.delete(heyLifeAsk).where(lt(heyLifeAsk.wakeStart, old)).run();
    tx.delete(heyLifeWake).where(lt(heyLifeWake.wakeStart, old)).run();
    tx.delete(heyLifeActivityToken)
      .where(lt(heyLifeActivityToken.updatedAt, old))
      .run();
  });
}

/**
 * Records a wake of `sourceId` the phone marked as one of ask `askId`'s: true when it opened the ask (no wake of it was
 * marked before, whatever arrived for it first), which then starts from this wake.
 */
export function markHeyLifeWake(
  db: Db,
  askId: string,
  sourceId: string,
  wake: Wake
): boolean {
  const now = clock();
  return db.transaction((tx) => {
    const existing = tx
      .select({ wakeEnd: heyLifeAsk.wakeEnd })
      .from(heyLifeAsk)
      .where(eq(heyLifeAsk.askId, askId))
      .get();
    const isOpen =
      tx
        .select({ askId: heyLifeWake.askId })
        .from(heyLifeWake)
        .where(eq(heyLifeWake.askId, askId))
        .get() !== undefined;
    tx.insert(heyLifeWake)
      .values({ askId, sourceId, wakeStart: new Date(wake.start) })
      .onConflictDoNothing()
      .run();
    if (isOpen) {
      if (existing) {
        const nextEnd = new Date(
          Math.max(existing.wakeEnd.getTime(), wake.end)
        );
        tx.update(heyLifeAsk)
          .set({ isOver: false, updatedAt: now, wakeEnd: nextEnd })
          .where(eq(heyLifeAsk.askId, askId))
          .run();
      }
      return false;
    }
    const first = {
      updatedAt: now,
      wakeEnd: new Date(wake.end),
      wakeStart: new Date(wake.start),
    };
    tx.insert(heyLifeAsk)
      .values({ askId, ...first })
      .onConflictDoUpdate({ set: first, target: heyLifeAsk.askId })
      .run();
    return true;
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
  db.select().from(heyLifeAsk).where(eq(heyLifeAsk.askId, askId)).get() ?? null;

/**
 * Keeps `push` as ask `askId`'s latest state (opening the ask, with `wake`, if no wake of it was marked): the number
 * it was kept under. `isShown`: every activity shows it from its start, so none is owed it.
 */
export function keepHeyLifeState(
  db: Db,
  askId: string,
  push: unknown,
  {
    isShown = false,
    reopen = false,
    wake,
  }: { isShown?: boolean; reopen?: boolean; wake: Wake }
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
        ...(reopen ? { isOver: false } : {}),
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

/** Ask `askId`'s activities still owed state `seq`: their tokens. */
export const owedTokensOf = (db: Db, askId: string, seq: number): string[] =>
  db
    .select({ token: heyLifeActivityToken.token })
    .from(heyLifeActivityToken)
    .where(
      and(
        eq(heyLifeActivityToken.askId, askId),
        lt(heyLifeActivityToken.sentSeq, seq)
      )
    )
    .all()
    .map((r) => r.token);

/** How many activities ask `askId` has. */
export const activityCountOf = (db: Db, askId: string): number =>
  db
    .select({ n: sql<number>`count(*)` })
    .from(heyLifeActivityToken)
    .where(eq(heyLifeActivityToken.askId, askId))
    .get()?.n ?? 0;

/** State `seq` of ask `askId` reached the activity of `token`: a later one stays owed. */
export const markHeyLifeSent = (
  db: Db,
  askId: string,
  token: string,
  seq: number
) =>
  db
    .update(heyLifeActivityToken)
    .set({ sentSeq: sql`max(${heyLifeActivityToken.sentSeq}, ${seq})` })
    .where(
      and(
        eq(heyLifeActivityToken.askId, askId),
        eq(heyLifeActivityToken.token, token)
      )
    )
    .run();

/**
 * Ask `askId`'s outcome reached every activity of it: nothing of it is pushed any more but that outcome, to a phone
 * whose activity token comes late, until `pruneHeyLifeAsks` clears its words `OVER_KEPT_MS` later.
 */
export const markHeyLifeOver = (db: Db, askId: string) =>
  db
    .update(heyLifeAsk)
    .set({ isOver: true, updatedAt: clock() })
    .where(eq(heyLifeAsk.askId, askId))
    .run();

/**
 * An activity of ask `askId` and its token, as iOS hands it over or rotates it: owed every state past what it shows
 * from its start. A phone's rotated token replaces none of the others; the old one goes when Apple refuses it.
 */
export function storeHeyLifeToken(db: Db, askId: string, token: string) {
  const now = clock();
  const shown =
    db
      .select({ sentSeq: heyLifeAsk.sentSeq })
      .from(heyLifeAsk)
      .where(eq(heyLifeAsk.askId, askId))
      .get()?.sentSeq ?? 0;
  db.insert(heyLifeActivityToken)
    .values({ askId, sentSeq: shown, token, updatedAt: now })
    .onConflictDoUpdate({
      set: { updatedAt: now },
      target: [heyLifeActivityToken.askId, heyLifeActivityToken.token],
    })
    .run();
}

/** A token Apple refused: no state goes to it any more. */
export const dropHeyLifeToken = (db: Db, askId: string, token: string) =>
  db
    .delete(heyLifeActivityToken)
    .where(
      and(
        eq(heyLifeActivityToken.askId, askId),
        eq(heyLifeActivityToken.token, token)
      )
    )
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

/** Every phone's push-to-start token, newest first, up to `MAX_START_TOKENS`. */
export const listStartTokens = (db: Db): string[] =>
  db
    .select({ token: liveActivityStartToken.token })
    .from(liveActivityStartToken)
    .where(ne(liveActivityStartToken.token, ""))
    .orderBy(desc(liveActivityStartToken.updatedAt))
    .limit(MAX_START_TOKENS)
    .all()
    .map((r) => r.token);

export const deleteStartToken = (db: Db, token: string) =>
  db
    .delete(liveActivityStartToken)
    .where(eq(liveActivityStartToken.token, token))
    .run();
