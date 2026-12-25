import type { Db } from "@voice/db";
import type { RawCall } from "@voice/db/schema";

import {
  MAC_PROVIDERS,
  modelSpending,
  settledSpendingJobs,
  unsettledModels,
  unsettledSpendingJobs,
  voiceNoteSpending,
} from "../store/index";

const UNSETTLED = ["queued", "submitted"] as const;
/** A settled job's outcome: a completed whole-cloud job was billed; a routed send (`speech` or `speech-mai`), or a failed job, that may have been billed is apart. */
const outcomeOf = (j: { maybeBilled: boolean; transcriber: string }) =>
  j.maybeBilled &&
  (j.transcriber === "speech" || j.transcriber === "speech-mai")
    ? ("maybe_billed" as const)
    : ("billed" as const);
const settledOutcomeOf = (j: {
  maybeBilled: boolean;
  state: string;
  transcriber: string;
}) => (j.state === "failed" ? ("maybe_billed" as const) : outcomeOf(j));

const isMac = (p: string): p is (typeof MAC_PROVIDERS)[number] =>
  (MAC_PROVIDERS as readonly string[]).includes(p);

/**
 * A run's model calls as spending reads them: each answered call by the provider and model it ran on (a run resumed
 * under the other engine keeps its earlier answers' own), at the run's start. A run with no call kept (an older one)
 * by its totals when it has any; a call with no answer has no usage and is left out (spending is a floor).
 */
function modelCallsOf(r: {
  at: Date;
  inputTokens: number;
  latencyMs: number | null;
  model: string;
  outputTokens: number;
  provider: string;
  raw: RawCall[];
}) {
  const calls =
    r.raw.length > 0
      ? r.raw
      : [{ ...r, latencyMs: r.latencyMs ?? 0, stage: "", text: "" }];
  return calls.flatMap((c) => {
    const provider = c.provider ?? r.provider;
    return isMac(provider) && c.inputTokens + c.outputTokens > 0
      ? [
          {
            at: r.at.toISOString(),
            ...("costUsd" in c && c.costUsd !== undefined
              ? { costUsd: c.costUsd }
              : {}),
            inputTokens: c.inputTokens,
            latencyMs: c.latencyMs,
            model: c.model ?? r.model,
            outputTokens: c.outputTokens,
            provider,
          },
        ]
      : [];
  });
}

export function spendingOf(db: Db, from: Date, to: Date) {
  const jobs = settledSpendingJobs(db, from, to, UNSETTLED);
  const notes = voiceNoteSpending(db, from, to);
  const runs = modelSpending(db, from, to);
  const jobsUnsettled = unsettledSpendingJobs(db, from, to, UNSETTLED);
  const runsUnsettled = unsettledModels(db, from, to)?.n ?? 0;
  return {
    jobs: jobs.map((j) => ({
      at: j.admittedAt.toISOString(),
      // A credit wait can predate the MAI rate. Keep its admission day, but price it on the actual send.
      sentAt:
        j.transcriber === "mai" || j.transcriber === "speech-mai"
          ? j.requestSentAt?.toISOString()
          : undefined,
      billableSeconds: j.billableSeconds,
      outcome: settledOutcomeOf(j),
      seconds: j.seconds,
      transcriber: j.transcriber,
    })),
    modelRuns: runs.flatMap(modelCallsOf),
    unsettled: jobsUnsettled + runsUnsettled,
    // A note whose answer was lost has no seconds: it may have been billed.
    voiceNotes: notes.map((n) => ({
      at: n.doneAt?.toISOString() ?? "",
      billableSeconds: n.billableSeconds,
      route: n.route,
      seconds: n.seconds,
    })),
  };
}
