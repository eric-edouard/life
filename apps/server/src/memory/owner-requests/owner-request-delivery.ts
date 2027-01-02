import { clock, iso, MIN } from "../../core/clock";
import type {
  Delivered,
  SubmittedRequestForOwner,
} from "./submitted-request-events";

// The gate's verdict on an agent's card (`delivered` lines), read back by one rule, `deliveryOf`. A hold only ever delays
// the push: the card is in the open requests from the gate's first look.

/** How long an agent's card waits unseen for the gate's first look: past it (the agent service off or failing) it shows, its push still the gate's to decide. */
const UNSEEN_FOR = 10 * MIN;

/** The rule of a Face ID check held while his phone's Ask Life confirms it inline: the one hold that hides its card. */
export const FACE_ID_INLINE = "face id inline";
export const isFaceIdInlineHold = (l: Delivered | undefined) =>
  l?.verdict === "hold" && l.rules?.includes(FACE_ID_INLINE) === true;

/** The rule of a worker's card Life sends by itself under his standing permission: its push is held while it goes. */
export const STANDING_SEND = "standing_send";
export const isStandingSendHold = (l: Delivered | undefined) =>
  l?.verdict === "hold" && l.rules?.includes(STANDING_SEND) === true;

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
  return d.delivered.verdict === "hold" &&
    d.delivered.until !== undefined &&
    d.delivered.until.length > 0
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
    return typeof l.until === "string" &&
      l.until !== "" &&
      Date.parse(l.until) > now.getTime()
      ? {
          state: "held",
          until: l.until,
          ...(isFaceIdInlineHold(l) ? {} : { visibleInLife: true }),
        }
      : { state: "pending", visibleInLife: true };
  }
  if (l.verdict === "send_back") {
    return {
      state: "sent_back",
      ...(typeof l.note === "string" && l.note !== "" ? { note: l.note } : {}),
    };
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

const deliveredAtCache = new WeakMap<
  object,
  { after: number; value: string | null }
>();

/**
 * When card `d` first came into his thread and lists, null while it is not visible: the gate's first look (`shownAt`: a
 * later look, a hold read again or its push, never moves it), sooner when that look
 * came late (never for a revision: it keeps the old card's `at`); when asked for a card the gate never reads.
 */
export function deliveredAtOf(d: Gated, now = clock()) {
  const time = now.getTime();
  const cached = deliveredAtCache.get(d);
  if (cached !== undefined && time >= cached.after) {
    return cached.value;
  }
  if (!isVisibleToOwner(d, now)) {
    if (d.delivered?.verdict === "send_back") {
      deliveredAtCache.set(d, { after: Number.NEGATIVE_INFINITY, value: null });
    }
    return null;
  }
  let value: string;
  if (!isGated(d)) {
    value = d.shownAt ?? d.at;
  } else if (d.revises !== undefined && d.shownAt !== undefined) {
    value = d.shownAt;
  } else {
    const shown =
      typeof d.shownAt === "string" && d.shownAt !== ""
        ? Date.parse(d.shownAt)
        : Number.POSITIVE_INFINITY;
    value = iso(Math.min(ungatedShowsAt(d), shown));
  }
  const after =
    !isGated(d) || d.delivered?.verdict === "deliver"
      ? Number.NEGATIVE_INFINITY
      : d.delivered?.verdict === "hold"
        ? typeof d.delivered.until === "string" && d.delivered.until !== ""
          ? Date.parse(d.delivered.until)
          : Number.NEGATIVE_INFINITY
        : ungatedShowsAt(d);
  if (time >= after) {
    deliveredAtCache.set(d, { after, value });
  }
  return value;
}

export type { CardStep } from "./draft-send-parts";
export { FRESHEN_MS, STEP, isAsStamped } from "./draft-send-parts";
export type { HeldNow } from "./send-outcome";
export {
  ASSISTANT_ASK_HELD,
  DELETED_HELD,
  LIVE_VOICE_HELD,
  MISSED_SCHEDULED_SEND,
  PARTLY_UNCONFIRMED,
  SCHEDULED_SEND_WINDOW_MS,
  TURNED_AWAY,
} from "./send-outcome";
