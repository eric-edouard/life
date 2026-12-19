import type { Database } from "bun:sqlite";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import { DAY, MIN } from "../../core/clock";
import { saveCursor } from "./agent-service-writes";

// The thread's outcome pushes still owed (a stored cursor): each written with the outcome it tells of, so a crash between
// the two loses none, then sent from the tick (`main-session/thread-pushes.ts`) until delivered or a day old.

const UNSENT_THREAD_PUSHES_CURSOR = "spoken-ask-unsent-pushes";
/** An outcome push still unsent this long after settling is no longer news: the thread still holds it. */
export const UNSENT_THREAD_PUSH_FOR_MS: number = DAY;
const THREAD_PUSH_RETRY_BASE_MS: number = MIN;
const THREAD_PUSH_RETRY_CAP_MINUTES = 15;
const THREAD_PUSH_RETRY_CAP_MS: number = THREAD_PUSH_RETRY_CAP_MINUTES * MIN;
const BACKOFF_BASE = 2;

export interface UnsentThreadPush {
  at: string;
  attempts: number;
  entryId: number;
  kind: "thread.answered" | "thread.failed";
  nextAt: string;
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

export const retryBackoffMs = (attempts: number): number =>
  Math.min(
    THREAD_PUSH_RETRY_BASE_MS * BACKOFF_BASE ** Math.max(0, attempts - 1),
    THREAD_PUSH_RETRY_CAP_MS
  );

/** The outcome pushes still owed, oldest first. */
export const readUnsentThreadPushes = (db: Database): UnsentThreadPush[] => {
  const raw: unknown = readCursor(db, UNSENT_THREAD_PUSHES_CURSOR);
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isUnsentThreadPush) : [];
  } catch {
    return [];
  }
};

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

/** Records how entry `entryId`'s outcome push went: off the list once sent, else due again after its backoff. */
export const noteOutcomePushResult = (
  db: Database,
  kind: "thread.answered" | "thread.failed",
  entryId: number,
  isSent: boolean,
  now: Date
): void => {
  const before: UnsentThreadPush[] = readUnsentThreadPushes(db);
  const without: UnsentThreadPush[] = before.filter(
    (item: UnsentThreadPush): boolean => item.entryId !== entryId
  );
  if (isSent) {
    if (without.length !== before.length) {
      saveUnsentThreadPushes(db, without);
    }
    return;
  }
  const nowMs: number = now.getTime();
  const next: UnsentThreadPush = {
    at: now.toISOString(),
    attempts: 1,
    entryId,
    kind,
    nextAt: new Date(nowMs + retryBackoffMs(1)).toISOString(),
  };
  saveUnsentThreadPushes(db, [...without, next]);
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

/** Owes entry `entryId`'s outcome a push, due now: called in the transaction that writes the outcome. */
export const oweThreadPush = (
  db: Database,
  kind: UnsentThreadPush["kind"],
  entryId: number,
  now: Date
): void => {
  const at = now.toISOString();
  saveUnsentThreadPushes(db, [
    ...readUnsentThreadPushes(db).filter((item) => item.entryId !== entryId),
    { at, attempts: 0, entryId, kind, nextAt: at },
  ]);
};
