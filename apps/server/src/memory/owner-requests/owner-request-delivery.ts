import { clock, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { notDone } from "../../core/refused";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import {
  DECISIONS,
  DECISIONS_VERSION,
  Delivered,
} from "./submitted-request-events";

// The gate's verdict on an agent's card (`delivered` lines, written by bundle E's gate), read back by one rule,
// `deliveryOf`: what is held or sent back is in none of his lists (`agentQuestionsNow`).

/**
 * Where the gate left card `d` at `now` (its latest `delivered` line): `pending` (an agent's card asked since cards
 * carry `ask`, not gated yet), `held` until `until`, `sent_back` to its agent (the gate's `note`, for its agent tool server), else
 * `delivered`, `silent` when it must never push. A card asked before the gate, his own or Life's counts as delivered. The
 * one rule: a held or sent-back card is in none of his lists or counts (`agentQuestionsNow`); a pending one stays open there
 * until the gate's tick reads it, and no push sends it.
 */
/** How long an agent's card waits for the gate before it counts as delivered all the same: the agent service off or failing, never a slow tick (the gate reads a whole burst at once). */
const PENDING_FOR = 10 * MIN;

/** Clock boundaries that can change this card's delivery without another ledger line. */
export function deliveryTransitionsOf(
  d: Pick<SubmittedRequestForOwner, "agent" | "ask" | "at" | "delivered">
) {
  if (!d.delivered) {
    return d.agent && d.ask ? [Date.parse(d.at) + PENDING_FOR] : [];
  }
  return d.delivered.verdict === "hold" && d.delivered.until
    ? [
        Date.parse(d.delivered.until),
        Date.parse(d.delivered.until) + PENDING_FOR,
      ]
    : [];
}

export function deliveryOf(
  d: Pick<SubmittedRequestForOwner, "agent" | "ask" | "at" | "delivered">,
  now = clock()
):
  | { silent?: true; state: "delivered" }
  | { state: "held"; until: string }
  | { note?: string; state: "sent_back" }
  | { state: "pending" } {
  const l = d.delivered;
  if (!l) {
    // An agent's card ungated past `PENDING_FOR` (the agent service off, its tick failing): delivered with no push, so no card
    // waits forever unseen and none pushes unread. A card the gate never reads (his own, Life's) keeps its push.
    if (!(d.agent && d.ask)) {
      return { state: "delivered" };
    }
    return now.getTime() - Date.parse(d.at) < PENDING_FOR
      ? { state: "pending" }
      : { silent: true, state: "delivered" };
  }
  if (l.verdict === "hold" && l.until && Date.parse(l.until) > now.getTime()) {
    return { state: "held", until: l.until };
  }
  // A hold ended ("not now", `quiet`, `batch`, a reply hour, a bad moment): the gate looks at the moment again (in code,
  // on its readings) before it pushes, never a push while he still sleeps; not read again by `PENDING_FOR` after it
  // ended (the agent service off), delivered with no push, like an ungated card.
  if (l.verdict === "hold") {
    return l.until && now.getTime() - Date.parse(l.until) < PENDING_FOR
      ? { state: "pending" }
      : { silent: true, state: "delivered" };
  }
  if (l.verdict === "send_back") {
    return { state: "sent_back", ...(l.note ? { note: l.note } : {}) };
  }
  return { state: "delivered", ...(l.silent ? { silent: true } : {}) };
}

/**
 * When card `d` came into his thread and lists (`deliveryOf` became `delivered`): the gate's verdict, past `PENDING_FOR`
 * after a hold ended or an agent's card went ungated, else when it was asked; null while it is not delivered.
 */
export function deliveredAtOf(
  d: Pick<SubmittedRequestForOwner, "agent" | "ask" | "at" | "delivered">,
  now = clock()
) {
  if (deliveryOf(d, now).state !== "delivered") {
    return null;
  }
  const after = (at: string) =>
    new Date(Date.parse(at) + PENDING_FOR).toISOString();
  const l = d.delivered;
  if (!l) {
    return d.agent && d.ask ? after(d.at) : d.at;
  }
  return l.verdict === "hold" && l.until ? after(l.until) : l.at;
}

/** Appends the gate's verdict on card `id` (bundle E's writer): a hold names until when. */
export function recordDelivered(
  id: string,
  verdict: Omit<Delivered, "at" | "id" | "kind" | "schemaVersion">,
  now = clock()
) {
  if (verdict.verdict === "hold" && !verdict.until) {
    throw notDone("a hold names until when.");
  }
  const line: Delivered = {
    ...verdict,
    at: now.toISOString(),
    id,
    kind: "delivered",
    schemaVersion: DECISIONS_VERSION,
  };
  appendJsonl(DECISIONS, Delivered, [line]);
  return line;
}
