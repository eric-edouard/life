import { z } from "zod";
import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/files";
import { refuseOutwardInCopy } from "../../core/replay";
import type { StoredDraft } from "../draft";
import type { sendDraft } from "../draft-send";
import {
  type AgentQuestion,
  answerRevisionOf,
  DECISIONS,
  DECISIONS_VERSION,
  SendFailed,
  Sent,
  sentIdsOf,
} from "./agent-question-lines";

// The send of a decision's draft on his answer (`answerAgentQuestion`, which hands it `sendDraft`, the one send): once, with
// every check of its own, one `sent` or `send-failed` line. Nothing sends twice: only a `not sent:` (nothing went) opens
// the card again (`agent-question-state.ts`); one that sent anything, or may have, stays answered.

type Send = NonNullable<AgentQuestion["send"]>;
type OnStep = (step: string, detail?: Record<string, unknown>) => void;

/** "Someone wrote since" counts from his last attempt that went nowhere, else from the card. */
export const sinceOf = (d: Pick<AgentQuestion, "at" | "notSent">) =>
  new Date(d.notSent?.at ?? d.at);

/** Whether nothing went (`not sent:`): his answer is voided and the card open again; once it went, or may have, it stays answered. */
export const isNothingSentOf = (l: Send): l is SendFailed =>
  l.kind === "send-failed" && l.error.startsWith("not sent:");

/** Card `id`'s send line once its send never ended (a crash): it may have gone, so nothing is sent twice. */
export const sendNeverEndedOf = (id: string, at: string): Send => ({
  at,
  error:
    "may have gone: a send started and never ended: read the chat before asking again",
  id,
  kind: "send-failed",
  schemaVersion: DECISIONS_VERSION,
});

/**
 * Sends the answered card `d`'s draft once (`deliver`: `sendDraft`) and appends its outcome line. Its send id is the
 * card's id, `<id>.v<n>` for his n-th answer after one was voided (a network dedupes a repeated id: Matrix gives back
 * the event his Undo deleted, #2282).
 */
export async function sendOnAnswer(
  d: Omit<AgentQuestion, "state"> & { draft: StoredDraft },
  { deliver, onStep }: { deliver: typeof sendDraft; onStep?: OnStep }
) {
  refuseOutwardInCopy("a card's send");
  const rev = answerRevisionOf(d);
  const outcome = await deliver(d.draft, rev > 0 ? `${d.id}.v${rev}` : d.id, {
    onStep,
    since: sinceOf(d),
  }).then(
    (ids) => ({ ...sentIdsOf(ids), kind: "sent" as const }),
    (
      e: Error & {
        canRetry?: false;
        sentIds?: string[];
        wrote?: SendFailed["wrote"];
      }
    ) => ({
      error: e.message,
      kind: "send-failed" as const,
      ...(e.canRetry === false ? { canRetry: false as const } : {}),
      ...(e.sentIds?.length ? sentIdsOf(e.sentIds) : {}),
      ...(e.wrote ? { wrote: e.wrote } : {}),
    })
  );
  const sent: Send = {
    at: clock().toISOString(),
    id: d.id,
    schemaVersion: DECISIONS_VERSION,
    ...outcome,
  };
  appendJsonl(DECISIONS, z.union([Sent, SendFailed]), [sent]);
  return sent;
}
