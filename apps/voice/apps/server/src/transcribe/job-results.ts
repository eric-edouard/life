// What comes back for a sent job, and what settles it: the send's answer, an ElevenLabs webhook, and the 5-minute
// reconcile, each storing a transcript through the one `complete`. A job's send changes only through job-sends.ts.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { type transcriptionJobs as jobs, transcripts } from "@voice/db/schema";
import type { z } from "zod";
import { regroupAfterCommit } from "../cut/grouping";
import type { Config } from "../shared/config";
import { logChange } from "../store/change-log";
import { reportError } from "../store/error-reporting";
import { record } from "../store/events";
import {
  completeJobRow,
  findJob,
  type Job,
  LOST_AFTER_MS,
  onSend,
  type ProviderMatch,
  type SubmittedPosition,
  submittedJobs,
} from "../store/jobs";
import { markDirty } from "../store/sources";
import {
  failureReason,
  fetchTranscript,
  isTranscript,
  PARSER_VERSION,
  parseTranscript,
  type SubmitOutcome,
  safeJson,
  WebhookEvent,
  webhookMetadata,
} from "./elevenlabs";
import { back, fail, retry } from "./job-sends";
import { rebuildTurnsIn } from "./turns";

const NO_WORDS = { language_code: "und", language_probability: 0, words: [] };

// What follows a stored transcript beyond its words and grouping (services.ts: the voices read,
// the phone's push, waiting reasons). Not awaited: a failure there is logged and left to the
// 5-minute sweeps.
export type OnCompleted = (job: Job) => Promise<void>;

// Stores a provider transcript once, from whichever path brings it (the send's answer, a webhook, reconcile), with its
// turns in the same transaction, then its source's grouping and `onCompleted`. Replays find the job already completed
// and change nothing. A transcript also completes a failed job: it was bought. `billing`: what it is known to have
// cost, written in the same transaction, so a completed job never shows its admission estimate as billed.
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
  const outcome = db.transaction((tx) => {
    const updated = completeJobRow(tx, job, match, transcriptionId, billing);
    if (!updated) {
      return "duplicate" as const;
    }
    tx.insert(transcripts)
      .values({
        jobId: job.id,
        languageCode: transcript.languageCode,
        parsed: transcript,
        parserVersion: PARSER_VERSION,
        raw,
      })
      .run();
    if (job.sourceId && job.captureStart && job.captureEnd) {
      markDirty(tx, [job.sourceId], [job.captureStart, job.captureEnd]);
    }
    rebuildTurnsIn(tx, job.id);
    logChange(tx, "job", job.id);
    return "applied" as const;
  });
  if (outcome === "applied") {
    // Its words landed: the range marked dirty above is regrouped once committed.
    if (job.sourceId) {
      regroupAfterCommit(db, [job.sourceId]);
    }
    onCompleted(job).catch((error: unknown) =>
      reportError(db, "after a transcript", error)
    );
  }
  return outcome;
}

// A callback without a usable transcript. A reported failure of the job's current send is an
// attempt; one of an earlier send (its POST is not the job's) changes nothing, so a late
// failure never sends again a job already back at ElevenLabs. One from before 20 Nov names no POST:
// it changes nothing; reconcile settles the job. A send that may have been billed is never sent again: its failure fails it.
function noTranscript(db: Db, match: ProviderMatch, failed: string | null) {
  const job = findJob(db, match);
  if (!job) {
    return "unknown_job";
  }
  if (!failed) {
    return "kept";
  }
  const current =
    typeof match.sentAt === "number" &&
    match.sentAt === job.requestSentAt?.getTime();
  if (!current) {
    return "stale";
  }
  return retry(db, job, failed) ?? "duplicate";
}

// A webhook naming no job, recorded by its type and field names only, never its content.
function ignore(db: Db, payload: unknown, type: string | null) {
  const fields = (value: unknown) =>
    value && typeof value === "object"
      ? Object.keys(value).sort().join(",")
      : null;
  record(db, "elevenlabs.webhook", {
    dataFields: fields((payload as { data?: unknown } | null)?.data),
    fields: fields(payload),
    result: "ignored",
    type,
  });
  return { jobId: null, result: "ignored" as const };
}

// What a webhook says went wrong, or null when it doesn't say it failed.
function failureOf(data: NonNullable<z.infer<typeof WebhookEvent>["data"]>) {
  const reason = failureReason(data);
  return data.status === "failed" || reason
    ? `refused by the provider: ${reason ?? "it reported the transcription failed"}`
    : null;
}

// A verified ElevenLabs webhook body, applied to the job it names. A transcript completes it; a
// reported failure sends it again (an attempt); on anything else reconcile fetches the transcript
// by its id.
export function applyWebhook(db: Db, body: string, onCompleted: OnCompleted) {
  const { data, match, payload, type } = readWebhook(body);
  if (!(data && (match.jobId || match.requestId))) {
    return ignore(db, payload, type);
  }
  const failed = failureOf(data);
  const result =
    isTranscript(data.transcription) && !failed
      ? complete(db, match, data.transcription, onCompleted)
      : noTranscript(db, match, failed);
  record(db, "elevenlabs.webhook", {
    job: match.jobId,
    requestId: match.requestId ?? null,
    result,
    status: data.status ?? null,
    type,
  });
  return { jobId: match.jobId, result };
}

// A webhook body: what it says, and the job and send it names.
function readWebhook(body: string) {
  const payload = safeJson(body);
  const event = WebhookEvent.safeParse(payload).data;
  const data = event?.data ?? null;
  return {
    data,
    match: {
      ...webhookMetadata(data?.webhook_metadata),
      requestId: data?.request_id ?? undefined,
    },
    payload,
    type: event?.type ?? null,
  };
}

// A send ElevenLabs may have taken without giving an id to ask by waits this long for its webhook.
const UNANSWERED_MS = 24 * 3600 * 1000;
// A block at the speech service is done well within this from its claim (its audio read, its
// answer, a wait for a Scribe slot), and its routed turns within this from their POST; still
// submitted after it, a restart cut it off.
export const SPEECH_CUT_OFF_MS = 10 * 60 * 1000;

// What the 5-minute tick settles about one submitted job, without buying anything: "applied" when its transcript
// came, "retried" or "failed" when it left submitted, null while it waits.
// - With a transcription id, it is fetched. One ElevenLabs doesn't know LOST_AFTER_MS after it was sent was lost
//   there (it bills only the transcripts it makes: Oct 13, 3 lost jobs, 44 min, absent from its usage) and goes
//   again. A send that may have been billed waits the day below instead.
// - Without one (a send cut off by a restart, a 5xx, a timeout, a 202 without ids), ElevenLabs may have it, and only
//   its webhook can say: it is never sent again. A day without a webhook fails it, marked maybe billed; a webhook
//   after that still completes it. A host without a webhook waits the same day, though nothing will answer.
// - At the speech service, one cut off goes again unless Scribe may have billed its routed turns.
async function settle(
  db: Db,
  config: Config,
  job: Job,
  onCompleted: OnCompleted
) {
  const age = clock().getTime() - (job.requestSentAt?.getTime() ?? 0);
  if (job.transcriber === "speech") {
    return settleSpeech(db, job, age);
  }
  const unanswered = () =>
    age > UNANSWERED_MS &&
    onSend(db, job, {
      error:
        "no answer from ElevenLabs in a day: it may have billed it, so it is not sent again",
      maybeBilled: true,
      state: "failed",
    })
      ? ("failed" as const)
      : null;
  if (!job.providerTranscriptionId) {
    return unanswered();
  }
  const raw = await fetchTranscript(config, job.providerTranscriptionId);
  if (raw === "not_found") {
    if (job.maybeBilled) {
      return unanswered();
    }
    return age > LOST_AFTER_MS
      ? retry(db, job, "lost by the provider: no transcript and no callback")
      : null;
  }
  return raw ? complete(db, { jobId: job.id }, raw, onCompleted) : null;
}

function settleSpeech(db: Db, job: Job, age: number) {
  if (age <= SPEECH_CUT_OFF_MS) {
    return null;
  }
  return back(
    db,
    job,
    "cut off at the speech service",
    "cut off while Scribe heard its Thai turns: it may have billed them, so it is not sent again"
  );
}

// `settled` runs after each job it settles, so a slot it frees is granted at once.
export async function reconcile(
  db: Db,
  config: Config,
  onCompleted: OnCompleted,
  settled: () => void,
  cursor: { after: SubmittedPosition | null }
) {
  let pending = submittedJobs(db, RECONCILE_BATCH_SIZE, cursor.after);
  if (pending.length === 0 && cursor.after) {
    pending = submittedJobs(db, RECONCILE_BATCH_SIZE);
  }
  cursor.after = pending.at(-1) ?? null;
  // Bounded per pass; remaining sends stay eligible for the next reconcile.
  const outcomes = await Promise.all(
    pending.map((job) =>
      settle(db, config, job, onCompleted)
        .then((outcome) => {
          if (outcome) {
            settled();
          }
          return outcome;
        })
        .catch((error: unknown) => {
          reportError(db, "reconcile", error);
          return null;
        })
    )
  );
  const result = {
    checked: pending.length,
    completed: outcomes.filter((o) => o === "applied").length,
    failed: outcomes.filter((o) => o === "failed").length,
    retried: outcomes.filter((o) => o === "retried").length,
  };
  if (result.completed + result.failed + result.retried > 0) {
    record(db, "elevenlabs.reconcile", result);
  }
  return result;
}

// What ElevenLabs answered a send.
export function answered(
  db: Db,
  send: Job,
  outcome: SubmitOutcome,
  onCompleted: OnCompleted
) {
  const jobId = send.id;
  switch (outcome.kind) {
    case "accepted":
      // The ids reconcile and the webhook find it by.
      onSend(db, send, {
        providerRequestId: outcome.requestId,
        providerTranscriptionId: outcome.transcriptionId,
      });
      return;
    case "completed":
      complete(db, { jobId }, outcome.raw, onCompleted);
      return;
    case "later":
      // Not taken, so not billed.
      back(db, send, outcome.error);
      return;
    case "refused":
      // Audio the provider can't read never becomes readable. It is kept as a gap, a transcript
      // with no words and nothing billed.
      if (outcome.error.includes("invalid_audio")) {
        complete(db, { jobId }, NO_WORDS, onCompleted, {
          billableSeconds: 0,
          error: `kept as a gap: ${outcome.error}`,
        });
        return;
      }
      fail(db, send, outcome.error);
      return;
    default:
      // ElevenLabs may have it: it stays submitted, for its webhook (`settle`).
      onSend(db, send, { error: outcome.error, maybeBilled: true });
  }
}

export const RECONCILE_BATCH_SIZE = 50;
