import { clock, iso, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { notDone } from "../../core/refused";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import {
  Delivered,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "./submitted-request-events";

// The gate's verdict on an agent's card (`delivered` lines), read back by one rule, `deliveryOf`. A hold only ever delays
// the push: the card is in the open requests from the gate's first look.

/** How long an agent's card waits unseen for the gate's first look: past it (the agent service off or failing) it shows, its push still the gate's to decide. */
const UNSEEN_FOR = 10 * MIN;

/** The rule of a Face ID check held while his phone's Ask Life confirms it inline: the one hold that hides its card. */
export const FACE_ID_INLINE = "face id inline";
export const isFaceIdInlineHold = (l: Delivered | undefined) =>
  l?.verdict === "hold" && l.rules?.includes(FACE_ID_INLINE) === true;

/** The rule of a hold for a bad moment (`ownerMomentNow`), as its lines name it. */
export const BAD_MOMENT = "bad moment";

type Gated = Pick<SubmittedRequestForOwner, "agent" | "ask" | "at"> &
  Partial<Pick<SubmittedRequestForOwner, "delivered" | "revises" | "shownAt">>;

/** Whether the gate decides card `d`'s push: an agent's own ask. */
const isGated = (d: Gated) => d.agent !== undefined && d.ask !== undefined;

/** When an agent's card not read by the gate shows all the same. */
const ungatedShowsAt = (d: Gated) => Date.parse(d.at) + UNSEEN_FOR;

/** Clock boundaries that can change this card's delivery without another ledger line. */
export function deliveryTransitionsOf(d: Gated) {
  if (!d.delivered) {
    return isGated(d) ? [ungatedShowsAt(d)] : [];
  }
  return d.delivered.verdict === "hold" && d.delivered.until
    ? [Date.parse(d.delivered.until)]
    : [];
}

/**
 * Where the gate left card `d` at `now` (its latest `delivered` line): `pending`, its push for the gate to decide (not
 * read yet, or its hold ended: however late the gate looks, no push is lost); `held` until `until`; `sent_back` to its
 * agent (the gate's `note`); else `delivered`, `silent` when it must never push. A pending or held card with
 * `visibleInLife` is his like a delivered one, only not pushed yet. A card asked before the gate, his own or Life's
 * counts as delivered.
 */
export function deliveryOf(
  d: Gated,
  now = clock()
):
  | { silent?: true; state: "delivered" }
  | { state: "held"; until: string; visibleInLife?: true }
  | { note?: string; state: "sent_back" }
  | { state: "pending"; visibleInLife?: true } {
  const l = d.delivered;
  if (!l) {
    if (!isGated(d)) {
      return { state: "delivered" };
    }
    return now.getTime() < ungatedShowsAt(d)
      ? { state: "pending" }
      : { state: "pending", visibleInLife: true };
  }
  if (l.verdict === "hold") {
    return l.until && Date.parse(l.until) > now.getTime()
      ? {
          state: "held",
          until: l.until,
          ...(isFaceIdInlineHold(l) ? {} : { visibleInLife: true }),
        }
      : { state: "pending", visibleInLife: true };
  }
  if (l.verdict === "send_back") {
    return { state: "sent_back", ...(l.note ? { note: l.note } : {}) };
  }
  return { state: "delivered", ...(l.silent ? { silent: true } : {}) };
}

/** Whether card `d`'s push is still the gate's to decide: not read yet, its hold ended, or held in the open requests. */
export const isPushToCome = (d: Gated, now: Date) => {
  const delivery = deliveryOf(d, now);
  return (
    delivery.state === "pending" ||
    (delivery.state === "held" && delivery.visibleInLife === true)
  );
};

/** Whether card `d` is visible to him now in the open requests and thread: delivered, or its push still to come. */
export const isVisibleToOwner = (d: Gated, now: Date = clock()): boolean => {
  const delivery = deliveryOf(d, now);
  return (
    delivery.state === "delivered" ||
    ((delivery.state === "held" || delivery.state === "pending") &&
      delivery.visibleInLife === true)
  );
};

/**
 * When card `d` first came into his thread and lists, null while it is not visible: the gate's first look (`shownAt`: a
 * later look, a hold read again or its push, never moves it), sooner when that look
 * came late (never for a revision: it keeps the old card's `at`); when asked for a card the gate never reads.
 */
export function deliveredAtOf(d: Gated, now = clock()) {
  if (!isVisibleToOwner(d, now)) {
    return null;
  }
  if (!isGated(d)) {
    return d.shownAt ?? d.at;
  }
  if (d.revises !== undefined && d.shownAt !== undefined) {
    return d.shownAt;
  }
  const shown = d.shownAt ? Date.parse(d.shownAt) : Number.POSITIVE_INFINITY;
  return iso(Math.min(ungatedShowsAt(d), shown));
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
    schemaVersion: OWNER_REQUESTS_VERSION,
  };
  appendJsonl(OWNER_REQUESTS, Delivered, [line]);
  return line;
}
