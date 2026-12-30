// The Hey Life Live Activity's rows (`push/hey-life-activity.ts`): each ask's latest state, its activities (one per
// phone, each with its token and the last state sent to it), the wakes that belong to it, and each phone's
// push-to-start token. Kept in the archive so a restart loses no state still owed.
import { clock } from "@life/server/src/core/clock";
import {
  ASK_JOIN_GAP_MS,
  WAKE_TOLERANCE_MS,
} from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";
import {
  heyLifeActivityToken,
  heyLifeAsk,
  heyLifeWake,
  liveActivityStartToken,
  timelineSpans,
  transcriptionJobs,
  unfinishedJobStates,
} from "@voice/db/schema";
import {
  and,
  asc,
  between,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";

/** An ask's rows are kept this long after its first wake: past it, nothing of it is pushed any more. */
export const ASK_KEPT_MS = 24 * 60 * 60 * 1000;
/** Longest an ask listens past its first wake's start, however many wakes join it (matches iOS `SpokenAskState.longestListening`). */
export const HEY_LIFE_LONGEST_LISTENING_MS = 120 * 1000;
/** Bounded upper limit for holding an answered Live Activity nonterminal while follow-up speech may arrive. */
export const HEY_LIFE_MAX_FOLLOW_UP_HOLD_MS =
  HEY_LIFE_LONGEST_LISTENING_MS + 60 * 1000;
/** End of the window during which speech after `wakeEndMs` still joins the ask (`core/quiet.ts`). */
export const heyLifeJoinsUntilOf = (wakeEndMs: number) =>
  wakeEndMs + ASK_JOIN_GAP_MS;
/** Current epoch ms from Life's clock, for `push/hey-life-activity.ts`. */
export const heyLifeNow = () => clock().getTime();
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
      .select({ isOver: heyLifeAsk.isOver, wakeEnd: heyLifeAsk.wakeEnd })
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
      if (existing && !existing.isOver) {
        const nextEnd = new Date(
          Math.max(existing.wakeEnd.getTime(), wake.end)
        );
        tx.update(heyLifeAsk)
          .set({ updatedAt: now, wakeEnd: nextEnd })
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

/** The ask a wake starting at `wakeStart` belongs to: the nearest marked wake within `WAKE_TOLERANCE_MS`, if any. */
export const askIdOfWake = (db: Db, wakeStart: number): string | null =>
  db
    .select({ askId: heyLifeWake.askId })
    .from(heyLifeWake)
    .where(
      between(
        heyLifeWake.wakeStart,
        new Date(wakeStart - WAKE_TOLERANCE_MS),
        new Date(wakeStart + WAKE_TOLERANCE_MS)
      )
    )
    .orderBy(asc(sql`abs(${heyLifeWake.wakeStart} - ${wakeStart})`))
    .get()?.askId ?? null;

/** Marked wake start instants (ms) recorded for `sourceId` within `[fromMs, toMs]`. */
export const readWakeStartsInRange = (
  db: Db,
  sourceId: string,
  fromMs: number,
  toMs: number
): number[] =>
  db
    .select({ wakeStart: heyLifeWake.wakeStart })
    .from(heyLifeWake)
    .where(
      and(
        eq(heyLifeWake.sourceId, sourceId),
        between(heyLifeWake.wakeStart, new Date(fromMs), new Date(toMs))
      )
    )
    .all()
    .map((r) => r.wakeStart.getTime());

/** His request in ask `askId` ended for good at `at` (epoch ms): no follow-up joins it (`followUpPendingOf`). */
export const closeHeyLifeAsk = (db: Db, askId: string, at: number) =>
  db
    .update(heyLifeAsk)
    .set({ closedAt: new Date(at) })
    .where(eq(heyLifeAsk.askId, askId))
    .run();

export const readHeyLifeAsk = (db: Db, askId: string) =>
  db.select().from(heyLifeAsk).where(eq(heyLifeAsk.askId, askId)).get() ?? null;

/** Whether an ask, typed or by voice, was asked after `askedAt`: the newest alone may start an activity. */
export const hasNewerAsk = (db: Db, askedAt: number) =>
  db
    .select({ askId: heyLifeAsk.askId })
    .from(heyLifeAsk)
    .where(gt(heyLifeAsk.wakeStart, new Date(askedAt)))
    .get() !== undefined;

/**
 * Keeps `push` as ask `askId`'s latest state (opening the ask, with `wake`, if no wake of it was marked): the number
 * it was kept under. `isShown`: every activity shows it from its start, so none is owed it.
 */
export function keepHeyLifeState(
  db: Db,
  askId: string,
  push: unknown,
  { isShown = false, wake }: { isShown?: boolean; wake: Wake }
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

/**
 * Whether follow-up speech or an in-flight transcription job can still extend ask `askId`: checks the ask's join window
 * (extended by any recorded speech spans since `wakeStart`, capped at `HEY_LIFE_LONGEST_LISTENING_MS`), any non-terminal
 * transcription job for its source(s) covering `wakeStart` onward, and the bounded `hardEndAt` upper limit. A closed
 * ask (`closeHeyLifeAsk`) waits for neither.
 */
export function followUpPendingOf(
  db: Db,
  askId: string
): { hardEndAt: number; hasPendingJob: boolean; joinsUntil: number } {
  const ask = readHeyLifeAsk(db, askId);
  if (!ask) {
    return { hardEndAt: 0, hasPendingJob: false, joinsUntil: 0 };
  }
  const wakeStartMs = ask.wakeStart.getTime();
  const wakeEndMs = ask.wakeEnd.getTime();
  const maxListenAt = wakeStartMs + HEY_LIFE_LONGEST_LISTENING_MS;
  const hardEndAt = wakeStartMs + HEY_LIFE_MAX_FOLLOW_UP_HOLD_MS;
  if (ask.closedAt) {
    return {
      hardEndAt,
      hasPendingJob: false,
      joinsUntil: ask.closedAt.getTime(),
    };
  }
  let joinsUntil = Math.min(heyLifeJoinsUntilOf(wakeEndMs), maxListenAt);
  const sources = [
    ...new Set(
      db
        .select({ sourceId: heyLifeWake.sourceId })
        .from(heyLifeWake)
        .where(eq(heyLifeWake.askId, askId))
        .all()
        .map((r) => r.sourceId)
    ),
  ];
  if (sources.length === 0) {
    return { hardEndAt, hasPendingJob: false, joinsUntil };
  }
  const hasPendingJob =
    db
      .select({ id: transcriptionJobs.id })
      .from(transcriptionJobs)
      .where(
        and(
          inArray(transcriptionJobs.sourceId, sources),
          inArray(transcriptionJobs.state, [...unfinishedJobStates]),
          or(
            gte(transcriptionJobs.captureEnd, ask.wakeStart),
            and(
              isNull(transcriptionJobs.captureEnd),
              gte(transcriptionJobs.createdAt, ask.wakeStart)
            )
          )
        )
      )
      .get() !== undefined;
  const spans = db
    .select({ facts: timelineSpans.facts })
    .from(timelineSpans)
    .where(
      and(
        inArray(timelineSpans.sourceId, sources),
        gte(timelineSpans.endAt, ask.wakeStart)
      )
    )
    .all();
  for (const span of spans) {
    for (const [, endIso] of span.facts.speech) {
      const endMs = Date.parse(endIso);
      if (Number.isFinite(endMs) && endMs >= wakeStartMs) {
        joinsUntil = Math.min(
          Math.max(joinsUntil, endMs + ASK_JOIN_GAP_MS),
          maxListenAt
        );
      }
    }
  }
  return { hardEndAt, hasPendingJob, joinsUntil };
}

/** Non-over asks that still hold a latest state, for bounded terminal finalization across ticks and restarts. */
export const pendingHeyLifeAskIds = (db: Db): string[] =>
  db
    .select({ askId: heyLifeAsk.askId })
    .from(heyLifeAsk)
    .where(and(eq(heyLifeAsk.isOver, false), isNotNull(heyLifeAsk.latest)))
    .all()
    .map((r) => r.askId);

export interface AttributedToken {
  clientId: string | null;
  token: string;
}

/** Ask `askId`'s activities still owed state `seq`: their tokens and owning OAuth client id. */
export const owedTokensOf = (
  db: Db,
  askId: string,
  seq: number
): AttributedToken[] =>
  db
    .select({
      clientId: heyLifeActivityToken.clientId,
      token: heyLifeActivityToken.token,
    })
    .from(heyLifeActivityToken)
    .where(
      and(
        eq(heyLifeActivityToken.askId, askId),
        lt(heyLifeActivityToken.sentSeq, seq)
      )
    )
    .all();

/** How many activities ask `askId` has. */
export const activityCountOf = (
  db: Db,
  askId: string,
  clientId?: string
): number =>
  db
    .select({ n: sql<number>`count(*)` })
    .from(heyLifeActivityToken)
    .where(
      and(
        eq(heyLifeActivityToken.askId, askId),
        clientId === undefined
          ? undefined
          : eq(heyLifeActivityToken.clientId, clientId)
      )
    )
    .get()?.n ?? 0;

/** State `seq` of ask `askId` reached the activity of `token`: a later one stays owed. */
export const markHeyLifeSent = (
  db: Db,
  askId: string,
  token: string,
  seq: number,
  clientId: string
) =>
  db
    .update(heyLifeActivityToken)
    .set({ sentSeq: sql`max(${heyLifeActivityToken.sentSeq}, ${seq})` })
    .where(
      and(
        eq(heyLifeActivityToken.askId, askId),
        eq(heyLifeActivityToken.token, token),
        eq(heyLifeActivityToken.clientId, clientId)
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
 * An activity of ask `askId` and its token, bound to its paired phone OAuth `clientId`: owed every state past what it
 * shows from its start. A phone's rotated token replaces none of the others; the old one goes when Apple refuses it or
 * when its client is revoked.
 */
export function storeHeyLifeToken(
  db: Db,
  askId: string,
  token: string,
  clientId: string
) {
  const now = clock();
  const shown =
    db
      .select({ sentSeq: heyLifeAsk.sentSeq })
      .from(heyLifeAsk)
      .where(eq(heyLifeAsk.askId, askId))
      .get()?.sentSeq ?? 0;
  db.insert(heyLifeActivityToken)
    .values({ askId, clientId, sentSeq: shown, token, updatedAt: now })
    .onConflictDoUpdate({
      set: { clientId, updatedAt: now },
      target: [heyLifeActivityToken.askId, heyLifeActivityToken.token],
    })
    .run();
}

/**
 * A token Apple refused (no `expectedClientId`) or whose owning client was revoked (`expectedClientId` matched so a
 * stale retry never deletes a token re-registered under a newer pairing).
 */
export const dropHeyLifeToken = (
  db: Db,
  askId: string,
  token: string,
  expectedClientId?: string | null
) =>
  db
    .delete(heyLifeActivityToken)
    .where(
      expectedClientId === undefined
        ? and(
            eq(heyLifeActivityToken.askId, askId),
            eq(heyLifeActivityToken.token, token)
          )
        : expectedClientId === null
          ? and(
              eq(heyLifeActivityToken.askId, askId),
              eq(heyLifeActivityToken.token, token),
              isNull(heyLifeActivityToken.clientId)
            )
          : and(
              eq(heyLifeActivityToken.askId, askId),
              eq(heyLifeActivityToken.token, token),
              eq(heyLifeActivityToken.clientId, expectedClientId)
            )
    )
    .run();

/** A phone's push-to-start token, bound to its paired phone OAuth `clientId`; the newest `MAX_START_TOKENS` are kept. */
export function storeStartToken(db: Db, token: string, clientId: string) {
  const now = clock();
  db.transaction((tx) => {
    tx.insert(liveActivityStartToken)
      .values({ clientId, token, updatedAt: now })
      .onConflictDoUpdate({
        set: { clientId, updatedAt: now },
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

/** Every phone's push-to-start token and owning client id, newest first, up to `MAX_START_TOKENS`. */
export const listStartTokens = (db: Db): AttributedToken[] =>
  db
    .select({
      clientId: liveActivityStartToken.clientId,
      token: liveActivityStartToken.token,
    })
    .from(liveActivityStartToken)
    .where(ne(liveActivityStartToken.token, ""))
    .orderBy(desc(liveActivityStartToken.updatedAt))
    .limit(MAX_START_TOKENS)
    .all();

export const deleteStartToken = (
  db: Db,
  token: string,
  expectedClientId?: string | null
) =>
  db
    .delete(liveActivityStartToken)
    .where(
      expectedClientId === undefined
        ? eq(liveActivityStartToken.token, token)
        : expectedClientId === null
          ? and(
              eq(liveActivityStartToken.token, token),
              isNull(liveActivityStartToken.clientId)
            )
          : and(
              eq(liveActivityStartToken.token, token),
              eq(liveActivityStartToken.clientId, expectedClientId)
            )
    )
    .run();

/**
 * Clears Live Activity push tokens for one revoked OAuth `clientId` (plus any unattributed legacy rows), or all tokens
 * when `clientId` is omitted. Clears held `latest` words on all asks (active and `isOver`) when `clearAsks` is true or
 * `clientId` is omitted; preserves bounded replay when another paired phone still exists.
 */
export function clearHeyLifeTokens(
  db: Db,
  {
    clearAsks = false,
    clientId,
  }: { clearAsks?: boolean; clientId?: string } = {}
): { activityTokens: number; asksCleared: number; startTokens: number } {
  const shouldClearAsks = clearAsks || clientId === undefined;
  return db.transaction((tx) => {
    const activityTokens = (
      clientId === undefined
        ? tx
            .delete(heyLifeActivityToken)
            .returning({ token: heyLifeActivityToken.token })
            .all()
        : tx
            .delete(heyLifeActivityToken)
            .where(
              or(
                eq(heyLifeActivityToken.clientId, clientId),
                isNull(heyLifeActivityToken.clientId)
              )
            )
            .returning({ token: heyLifeActivityToken.token })
            .all()
    ).length;
    const startTokens = (
      clientId === undefined
        ? tx
            .delete(liveActivityStartToken)
            .returning({ token: liveActivityStartToken.token })
            .all()
        : tx
            .delete(liveActivityStartToken)
            .where(
              or(
                eq(liveActivityStartToken.clientId, clientId),
                isNull(liveActivityStartToken.clientId)
              )
            )
            .returning({ token: liveActivityStartToken.token })
            .all()
    ).length;
    const asksCleared = shouldClearAsks
      ? tx
          .update(heyLifeAsk)
          .set({ isOver: true, latest: null, updatedAt: clock() })
          .where(isNotNull(heyLifeAsk.latest))
          .returning({ askId: heyLifeAsk.askId })
          .all().length
      : 0;
    return {
      activityTokens,
      asksCleared,
      startTokens,
    };
  });
}
