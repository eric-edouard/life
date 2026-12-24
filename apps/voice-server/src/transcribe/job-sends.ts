// How a job's send changes once it was read: queued again, failed, sent again or settled, only while it
// is still that send (jobs.ts and job-results.ts read it, then change it here).

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import type { Send } from "../store/index";
import { changeUnbilledSend, onSend } from "../store/index";

const BUSY_RETRY_MS = 60_000;
// A job holding his wake is his ask waiting: its first requeue goes again after seconds, a later one
// after the minute, so a provider that stays busy is never asked every few seconds (`retryMsOf`).
export const WAKE_RETRY_MS = 5000;
export const retryMsOf = (job: { error: string | null }, isWake: boolean) =>
  isWake && job.error === null ? WAKE_RETRY_MS : BUSY_RETRY_MS;

// Not sent after all (provider busy, the audio store unreachable): queued again, not an attempt.
export const back = (
  db: Db,
  send: Send,
  error: string | null,
  billedError = error,
  retryMs = BUSY_RETRY_MS
) =>
  changeUnbilledSend(
    db,
    send,
    {
      error,
      lastAttemptAt: clock(),
      nextAttemptAt: new Date(clock().getTime() + retryMs),
      requestSentAt: null,
      state: "queued",
    },
    billedError
  );

// Never sent again: the provider refused this audio, the audio store lost it, a send that may have been
// billed failed or was interrupted, or every attempt failed. Its pages stay with the
// job (`holderOf`), so nothing buys them again.
export const fail = (db: Db, send: Send, error: string) =>
  onSend(db, send, { error, state: "failed" });

// A send that surely bought nothing goes again, from the audio store, after 1 then 2 minutes;
// the third such failure fails it, so a failure that repeats never loops.
export const MAX_ATTEMPTS = 3;
export function retry(db: Db, send: Send, error: string) {
  const attempts = send.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    return changeUnbilledSend(
      db,
      send,
      {
        attempts,
        error: `${error} (${attempts} attempts: not sent again)`,
        state: "failed",
      },
      error
    );
  }
  return changeUnbilledSend(
    db,
    send,
    {
      attempts,
      error,
      lastAttemptAt: clock(),
      nextAttemptAt: new Date(clock().getTime() + 2 ** send.attempts * 60_000),
      providerRequestId: null,
      providerTranscriptionId: null,
      requestSentAt: null,
      state: "queued",
    },
    error
  );
}

/**
 * Handles a failed speech-service call for `send`: queues again on busy or when nothing listens (it
 * is down or still installing: no attempt, however long), fails on invalid audio, and retries any
 * other failure up to `MAX_ATTEMPTS` before failing locally. Never falls back to paid cloud.
 */
export function onSpeechError(
  db: Db,
  send: Send,
  said:
    | { error: "identity_busy" }
    | {
        error: "identity_unavailable" | "invalid_audio";
        message: string;
        unreached?: true;
      },
  retryMs?: number
): "failed" | "queued" {
  if (said.error === "identity_busy" || said.unreached) {
    const error =
      said.error === "identity_busy"
        ? "the speech service is busy"
        : "the speech service is not reachable";
    return back(db, send, error, error, retryMs) === "failed"
      ? "failed"
      : "queued";
  }
  const reason = `the speech service: ${said.message.slice(0, 200)}`;
  const failed =
    said.error === "invalid_audio"
      ? fail(db, send, reason)
      : retry(db, send, reason) === "failed";
  return failed ? "failed" : "queued";
}
