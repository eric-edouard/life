import type { Database } from "bun:sqlite";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import {
  ENTRY_SOUNDS_CURSOR,
  readEntrySounds,
} from "../../agent-service-reads/entry-sounds";
import {
  readSoundlessEntries,
  SOUNDLESS_ENTRIES_CURSOR,
} from "../../agent-service-reads/soundless-entries";
import { DAY, MIN } from "../../core/clock";
import type { NotificationSound } from "../../core/notification-sound";
import { saveCursor } from "./agent-service-writes";

// The thread's outcome pushes still owed (a stored cursor): each written with the outcome it tells of, so a crash between
// the two loses none, then sent from the tick (`main-session/thread-pushes.ts`) until delivered or a day old.

const UNSENT_THREAD_PUSHES_CURSOR = "spoken-ask-unsent-pushes";
const OWED_REMOVALS_CURSOR = "thread-owed-removals";
/** An outcome push still unsent this long after settling is no longer news: the thread still holds it. */
export const UNSENT_THREAD_PUSH_FOR_MS: number = DAY;
const THREAD_PUSH_RETRY_BASE_MS: number = MIN;
/** Kept so long that no phone still waits to be told of an older one. */
const ENTRY_MARKS_KEPT = 200;
const THREAD_PUSH_RETRY_CAP_MINUTES = 15;
const THREAD_PUSH_RETRY_CAP_MS: number = THREAD_PUSH_RETRY_CAP_MINUTES * MIN;
const BACKOFF_BASE = 2;

/** A notification of what he deleted, still to be taken off his phones: its opaque push id. */
export interface OwedRemoval {
  at: string;
  attempts: number;
  nextAt: string;
  pushId: string;
}

export interface UnsentThreadPush {
  at: string;
  attempts: number;
  entryId: number;
  kind: "thread.answered" | "thread.failed";
  /** Arrives without a sound: in his notifications, never a ring (`report_work_result({ silent: true })`). */
  isSoundless?: true;
  nextAt: string;
  /** Unsolicited worker update (`report_work_result({ update: true })`): obeys `Only what I ask` and `badUntil`. */
  unsolicited?: true;
  /** The instant its news is too late: never sent from then on. */
  until?: string;
}

const isUnsentThreadPush = (value: unknown): value is UnsentThreadPush => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return (
    "at" in value &&
    typeof value.at === "string" &&
    "attempts" in value &&
    typeof value.attempts === "number" &&
    "entryId" in value &&
    typeof value.entryId === "number" &&
    "kind" in value &&
    (value.kind === "thread.answered" || value.kind === "thread.failed") &&
    "nextAt" in value &&
    typeof value.nextAt === "string"
  );
};

const isOwedRemoval = (value: unknown): value is OwedRemoval =>
  typeof value === "object" &&
  value !== null &&
  "at" in value &&
  typeof value.at === "string" &&
  "attempts" in value &&
  typeof value.attempts === "number" &&
  "nextAt" in value &&
  typeof value.nextAt === "string" &&
  "pushId" in value &&
  typeof value.pushId === "string";

export const retryBackoffMs = (attempts: number): number =>
  Math.min(
    THREAD_PUSH_RETRY_BASE_MS * BACKOFF_BASE ** Math.max(0, attempts - 1),
    THREAD_PUSH_RETRY_CAP_MS
  );

const readOwed = <T>(
  db: Database,
  cursor: string,
  isItem: (value: unknown) => value is T
): T[] => {
  const raw: unknown = readCursor(db, cursor);
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isItem) : [];
  } catch {
    return [];
  }
};

/** The outcome pushes still owed, oldest first. */
export const readUnsentThreadPushes = (db: Database): UnsentThreadPush[] =>
  readOwed(db, UNSENT_THREAD_PUSHES_CURSOR, isUnsentThreadPush);

const saveUnsentThreadPushes = (
  db: Database,
  items: readonly UnsentThreadPush[]
): void => {
  saveCursor(
    db,
    UNSENT_THREAD_PUSHES_CURSOR,
    items.length > 0 ? JSON.stringify(items) : ""
  );
};

/** Puts `next` in place of unsent push `item`, or drops it: the list read again here, so one owed meanwhile, on this entry too, is kept. */
export const replaceUnsentThreadPush = (
  db: Database,
  { at, entryId }: UnsentThreadPush,
  next?: UnsentThreadPush
): void =>
  saveUnsentThreadPushes(
    db,
    readUnsentThreadPushes(db).flatMap((item) => {
      if (item.entryId !== entryId || item.at !== at) {
        return [item];
      }
      return next ? [next] : [];
    })
  );

/**
 * Keeps what the notification of answer `entryId` plays, for the phone that reads the entry; none: his choice for
 * answers. Called in the transaction that writes the answer.
 */
export const keepEntrySound = (
  db: Database,
  entryId: number,
  sound: NotificationSound | undefined
): void => {
  if (sound !== undefined) {
    saveCursor(
      db,
      ENTRY_SOUNDS_CURSOR,
      JSON.stringify(
        [
          ...[...readEntrySounds(db)].filter(([id]) => id !== entryId),
          [entryId, sound],
        ].slice(-ENTRY_MARKS_KEPT)
      )
    );
  }
};

/** Owes entry `entryId`'s outcome a push, due now: called in the transaction that writes the outcome. */
export const oweThreadPush = (
  db: Database,
  kind: UnsentThreadPush["kind"],
  entryId: number,
  now: Date,
  until?: string,
  {
    isSoundless,
    unsolicited,
  }: Pick<UnsentThreadPush, "isSoundless" | "unsolicited"> = {}
): void => {
  const at = now.toISOString();
  if (isSoundless === true) {
    // A phone that finds the entry before its push keeps it soundless too.
    saveCursor(
      db,
      SOUNDLESS_ENTRIES_CURSOR,
      JSON.stringify(
        [...readSoundlessEntries(db), entryId].slice(-ENTRY_MARKS_KEPT)
      )
    );
  }
  saveUnsentThreadPushes(db, [
    ...readUnsentThreadPushes(db).filter((item) => item.entryId !== entryId),
    {
      at,
      attempts: 0,
      entryId,
      ...(isSoundless === true ? { isSoundless } : {}),
      kind,
      nextAt: at,
      ...(unsolicited === true ? { unsolicited } : {}),
      until,
    },
  ]);
};

/** The notifications of what he deleted still to be taken off his phones, oldest first. */
export const readOwedRemovals = (db: Database): OwedRemoval[] =>
  readOwed(db, OWED_REMOVALS_CURSOR, isOwedRemoval);

const saveOwedRemovals = (
  db: Database,
  items: readonly OwedRemoval[]
): void => {
  saveCursor(
    db,
    OWED_REMOVALS_CURSOR,
    items.length > 0 ? JSON.stringify(items) : ""
  );
};

/** Owes these notifications their removal, due now: called in the transaction that blanks what they show. */
export const oweRemovals = (
  db: Database,
  pushIds: readonly string[],
  at: string
): void => {
  if (pushIds.length > 0) {
    const ids = new Set(pushIds);
    saveOwedRemovals(db, [
      ...readOwedRemovals(db).filter((r) => !ids.has(r.pushId)),
      ...[...ids].map((pushId) => ({ at, attempts: 0, nextAt: at, pushId })),
    ]);
  }
};

/** Forgets the removal owed for notification `pushId`: a newer one shows under that id, in place of the deleted one. */
export const dropOwedRemoval = (db: Database, pushId: string): void => {
  const owed = readOwedRemovals(db);
  const kept = owed.filter((r) => r.pushId !== pushId);
  if (kept.length < owed.length) {
    saveOwedRemovals(db, kept);
  }
};

/** What came of sending `sent`: the `failed` ones wait for their next try, for a day. One owed again meanwhile is kept. */
export const settleOwedRemovals = (
  db: Database,
  sent: readonly OwedRemoval[],
  failed: readonly string[],
  now: Date
): void =>
  saveOwedRemovals(
    db,
    readOwedRemovals(db).flatMap((r) => {
      if (!sent.some((s) => s.pushId === r.pushId && s.at === r.at)) {
        return [r];
      }
      const attempts = r.attempts + 1;
      const isOver =
        now.getTime() - Date.parse(r.at) >= UNSENT_THREAD_PUSH_FOR_MS;
      return failed.includes(r.pushId) && !isOver
        ? [
            {
              ...r,
              attempts,
              nextAt: new Date(
                now.getTime() + retryBackoffMs(attempts)
              ).toISOString(),
            },
          ]
        : [];
    })
  );
