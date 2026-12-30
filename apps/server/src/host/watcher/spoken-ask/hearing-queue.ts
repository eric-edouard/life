import { DAY, MIN, SECOND } from "../../../core/clock";
import { readJson, writeJson } from "../../../core/files";
import { log } from "../../../core/log";
import { lastSeen } from "../../../voice-server/voice-server-feed";
import type { Store } from "../../../voice-server/voice-store";

export const NAMING_MS = 40_000;
export const WAIT_S = 60;

const SPEECH_WAIT_MS = { accelerated: 0, complete: 5000, open: MIN };

const RECENT_MS = 7 * DAY;

const REPLAY_S = 600;

/** How long after Life first got his words a change of whose they are can still ask them: as far back as a restart hears. */
export const LATE_NAMING_MS = REPLAY_S * SECOND;

interface Hearing {
  retryAt?: number;
  /** When the feed queued it, kept through its waits and retries. A restart's replay: when its newest words arrived. */
  queuedAt?: number;
  at: number;
  failedSince?: number;
  from: string;
  tries: number;
}
export type Pending = Map<string, Hearing>;

export const TRIES = 5;

export const fold = (
  pending: Pending,
  turns: { at: string; conversation: string; unnamed?: boolean }[],
  now: number,
  queuedAt?: number
) => {
  // Do not replay old imports.
  const recent = turns.filter((t) => now - Date.parse(t.at) < RECENT_MS);
  if (recent.length < turns.length) {
    log("run.end", {
      ignored: turns.length - recent.length,
      reason: "older-than-week",
      step: "watch.hear",
    });
  }
  for (const t of recent) {
    const p = pending.get(t.conversation);
    pending.set(t.conversation, {
      ...p,
      ...(!p && queuedAt !== undefined && { queuedAt }),
      ...(t.unnamed === true && {
        retryAt: Math.min(p?.retryAt ?? Infinity, now + NAMING_MS),
      }),
      ...(p?.retryAt !== undefined && t.unnamed === false && { retryAt: now }),
      at: now,
      from: p && p.from < t.at ? p.from : t.at,
      tries: p?.tries ?? 0,
    });
  }
};

export type Speech = (
  conversation: string,
  from: string
) => keyof typeof SPEECH_WAIT_MS;

const dueAt = ([conversation, p]: [string, Hearing], speech: Speech) =>
  Math.min(
    p.retryAt ?? Infinity,
    p.at + SPEECH_WAIT_MS[speech(conversation, p.from)]
  );

export const hearings = (
  pending: Pending,
  turns: { at: string; conversation: string; unnamed?: boolean }[],
  now: number,
  speech: Speech
) => {
  fold(pending, turns, now);
  const due = [...pending].filter((e) => dueAt(e, speech) <= now);
  for (const [conversation] of due) {
    pending.delete(conversation);
  }
  return due.map(([conversation, { from, queuedAt, tries, failedSince }]) => ({
    conversation,
    ...(failedSince !== undefined && { failedSince }),
    ...(queuedAt !== undefined && { queuedAt }),
    from,
    tries,
  }));
};

export const holdFor = (pending: Pending, now: number, speech: Speech) =>
  Math.min(
    WAIT_S,
    ...[...pending].map((e) =>
      Math.max(1, Math.ceil((dueAt(e, speech) - now) / SECOND))
    )
  );

// Keep unresolved conversations through helper restarts, including outages beyond lastSeen's replay window.
const checkpoint = (store: Pick<Store, "cursor">) => `${store.cursor}.hearings`;
export function saveHearings(store: Store, pending: Pending) {
  writeJson(checkpoint(store), [...pending]);
}

export function retryHearing(
  pending: Pending,
  h: {
    conversation: string;
    failedSince?: number;
    from: string;
    queuedAt?: number;
    tries: number;
  },
  now: number
) {
  // Back off without abandoning the recording or treating unavailable words as silence.
  const tries = h.tries + 1;
  pending.set(h.conversation, {
    at: now + Math.min(5 * MIN, (2 ** Math.min(tries - 1, 9) - 1) * SECOND),
    failedSince: h.failedSince ?? now,
    ...(h.queuedAt !== undefined && { queuedAt: h.queuedAt }),
    from: h.from,
    tries,
  });
}

export const readHearingOutage = (store: Pick<Store, "cursor">) =>
  Math.min(
    ...(readJson<[string, Hearing][]>(checkpoint(store)) ?? []).map(
      ([, h]) => h.failedSince ?? Number.POSITIVE_INFINITY
    )
  );

export const resumed = (store: Store, now: number) => {
  const pending: Pending = new Map(
    readJson<[string, Hearing][]>(checkpoint(store))
  );
  const replayed = lastSeen(store, REPLAY_S);
  // Never `now`: after an outage, words that arrived just before it would count as held for its whole length.
  const newest = Math.max(...replayed.map((t) => Date.parse(t.seen)));
  fold(pending, replayed, now, newest);
  return pending;
};
