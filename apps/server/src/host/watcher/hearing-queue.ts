import { DAY, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { lastSeen } from "../../sources/voice-server/voice-server-feed";
import type { Store } from "../../sources/voice-server/voice-store";

export const WAIT_S = 60;

const SPEECH_WAIT_MS = { complete: 5000, open: MIN };

const RECENT_MS = 7 * DAY;

const REPLAY_S = 600;

export type Pending = Map<string, { at: number; from: string; tries: number }>;

export const TRIES = 5;

export const fold = (
  pending: Pending,
  turns: { at: string; conversation: string }[],
  now: number,
  tries = 0
) => {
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
      at: now,
      from: p && p.from < t.at ? p.from : t.at,
      tries: Math.max(p?.tries ?? 0, tries),
    });
  }
};

export type Speech = (
  conversation: string,
  from: string
) => keyof typeof SPEECH_WAIT_MS;

const dueAt = (
  [conversation, p]: [string, { at: number; from: string }],
  speech: Speech
) => p.at + SPEECH_WAIT_MS[speech(conversation, p.from)];

export const hearings = (
  pending: Pending,
  turns: { at: string; conversation: string }[],
  now: number,
  speech: Speech
) => {
  fold(pending, turns, now);
  const due = [...pending].filter((e) => dueAt(e, speech) <= now);
  for (const [conversation] of due) {
    pending.delete(conversation);
  }
  return due.map(([conversation, { from, tries }]) => ({
    conversation,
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

export const resumed = (store: Store, now: number) => {
  const pending: Pending = new Map();
  fold(pending, lastSeen(store, REPLAY_S), now);
  return pending;
};
