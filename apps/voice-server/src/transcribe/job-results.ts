// What comes back for a sent job, and what settles it: synchronous MAI answers and the 5-minute
// reconcile, each storing a transcript through the one `complete`. A job's send changes only through job-sends.ts.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { transcriptionJobs as jobs } from "@voice/db/schema";

import { regroupAfterCommit } from "../cut/index";
import type { Job, ProviderMatch, SubmittedPosition } from "../store/index";
import {
  completeJobRow,
  findJob,
  insertJobTranscript,
  inTransaction,
  logChange,
  markDirty,
  onSend,
  record,
  reportError,
  submittedJobs,
} from "../store/index";
import { back } from "./job-sends";
import type { SubmitOutcome } from "./mai";
import { PARSER_VERSION, parseTranscript } from "./provider-transcript";
import { rebuildTurnsIn } from "./turns";

const NO_WORDS = { language_code: "und", language_probability: 0, words: [] };
const hasRow = (row: unknown): boolean => row !== undefined && row !== null;

// What follows a stored transcript beyond its words and grouping (services.ts: the voices read,
// the phone's push, waiting reasons). Not awaited: a failure there is logged and left to the
// 5-minute sweeps.
export type OnCompleted = (job: Job) => Promise<void>;

// Stores a provider transcript once, from whichever path brings it, with its turns in the same
// transaction, then its source's grouping and `onCompleted`. Replays find the job already completed
// and change nothing. `billing`: what it is known to have cost, written in the same transaction, so
// a completed job never shows its admission estimate as billed.
export function complete(
  db: Db,
  match: ProviderMatch,
  raw: unknown,
  onCompleted: OnCompleted,
  billing: Partial<
    Pick<typeof jobs.$inferInsert, "billableSeconds" | "error" | "maybeBilled">
  > = {}
): "applied" | "duplicate" | "unknown_job" {
  const { transcript, transcriptionId } = parseTranscript(raw);
  const job = findJob(db, match);
  if (!job) {
    return "unknown_job";
  }
  const outcome = inTransaction(db, (tx) => {
    const updated = completeJobRow(tx, job, match, transcriptionId, billing);
    if (!hasRow(updated)) {
      return "duplicate" as const;
    }
    insertJobTranscript(tx, job.id, transcript, PARSER_VERSION, raw);
    if (
      job.sourceId !== null &&
      job.sourceId !== "" &&
      job.captureStart &&
      job.captureEnd
    ) {
      markDirty(tx, [job.sourceId], [job.captureStart, job.captureEnd]);
    }
    rebuildTurnsIn(tx, job.id);
    logChange(tx, "job", job.id);
    return "applied" as const;
  });
  if (outcome === "applied") {
    // Its words landed: the range marked dirty above is regrouped once committed.
    if (job.sourceId !== null && job.sourceId !== "") {
      regroupAfterCommit(db, [job.sourceId]);
    }
    onCompleted(job).catch((error: unknown) =>
      reportError(db, "after a transcript", error)
    );
  }
  return outcome;
}

// A block at the speech service or a synchronous MAI call is done well within this from its claim
// or POST; still submitted after it, a restart or lost connection cut it off.
export const SPEECH_CUT_OFF_MS = 10 * 60 * 1000;

// What the 5-minute tick settles about one submitted job, without buying anything: "retried" or
// "failed" when it left submitted, null while it is still within its in-flight window.
// - A historical `scribe` send has no active provider or webhook: it is failed as possibly billed,
//   never sent again.
// - A `mai` or `speech-mai` send past `SPEECH_CUT_OFF_MS` was cut off: failed as possibly billed,
//   never sent again.
// - A `speech` send past `SPEECH_CUT_OFF_MS` goes again unless a paid send may have billed its turns.
function settle(db: Db, job: Job) {
  if (job.transcriber === "scribe") {
    return onSend(db, job, {
      error:
        "previous provider send left unresolved: it may have been billed, so it is not sent again",
      maybeBilled: true,
      state: "failed",
    })
      ? ("failed" as const)
      : null;
  }
  const age = clock().getTime() - (job.requestSentAt?.getTime() ?? 0);
  if (age <= SPEECH_CUT_OFF_MS) {
    return null;
  }
  if (job.transcriber === "speech") {
    return back(
      db,
      job,
      "cut off at the speech service",
      "cut off while MAI heard its routed turns: it may have been billed, so it is not sent again"
    );
  }
  return onSend(db, job, {
    error:
      "cut off during MAI transcription: it may have been billed, so it is not sent again",
    maybeBilled: true,
    state: "failed",
  })
    ? ("failed" as const)
    : null;
}

// `settled` runs after each job it settles, so a slot it frees is granted at once.
export function reconcile(
  db: Db,
  settled: () => void,
  cursor: { after: SubmittedPosition | null }
) {
  let pending = submittedJobs(db, RECONCILE_BATCH_SIZE, cursor.after);
  if (pending.length === 0 && cursor.after) {
    pending = submittedJobs(db, RECONCILE_BATCH_SIZE);
  }
  cursor.after = pending.at(-1) ?? null;
  // Bounded per pass; remaining sends stay eligible for the next reconcile.
  const outcomes = pending.map((job) => {
    try {
      const outcome = settle(db, job);
      if (outcome) {
        settled();
      }
      return outcome;
    } catch (error: unknown) {
      reportError(db, "reconcile", error);
      return null;
    }
  });
  const result = {
    checked: pending.length,
    completed: 0,
    failed: outcomes.filter((o) => o === "failed").length,
    retried: outcomes.filter((o) => o === "retried").length,
  };
  if (result.failed + result.retried > 0) {
    record(db, "mai.reconcile", result);
  }
  return result;
}

// What synchronous MAI answered a whole-recording send.
export function answered(
  db: Db,
  send: Job,
  outcome: SubmitOutcome,
  onCompleted: OnCompleted
) {
  const jobId = send.id;
  switch (outcome.kind) {
    case "completed":
      complete(db, { jobId }, outcome.raw, onCompleted, {
        billableSeconds: outcome.billableSeconds,
        maybeBilled: false,
      });
      return;
    case "later":
      // Confirmed not taken, so not billed.
      onSend(db, send, { maybeBilled: false });
      back(db, send, outcome.error);
      return;
    case "refused":
      // Confirmed preflight refusal: not billed, never sent again.
      if (outcome.error.includes("invalid_audio")) {
        complete(db, { jobId }, NO_WORDS, onCompleted, {
          billableSeconds: 0,
          error: `kept as a gap: ${outcome.error}`,
          maybeBilled: false,
        });
        return;
      }
      onSend(db, send, {
        billableSeconds: 0,
        error: outcome.error,
        maybeBilled: false,
        state: "failed",
      });
      return;
    case "unknown":
      // Synchronous call may have been billed: fail immediately and never send again.
      onSend(db, send, {
        error: outcome.error,
        maybeBilled: true,
        state: "failed",
      });
  }
}

export const RECONCILE_BATCH_SIZE = 50;
