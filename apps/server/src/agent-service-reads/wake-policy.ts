import { z } from "zod";

import {
  CONVERSATION_RECORDED,
  OWNER_DAY_STARTED,
  PAYMENT_BOOKED,
  STAY_ARRIVED,
} from "../events/event-channels";
import {
  ASK_TOLD,
  CALL_ENDED,
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  MAIN_QUESTION,
  MATTER_HANDED_BACK,
  MESSAGE_RECEIVED,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_DRAFT_EDITED,
  OWNER_REQUEST_LAPSED,
  OWNER_REQUEST_REVISION_ASKED,
  OWNER_REQUEST_WITHDRAWN,
  REPLY_REACTED,
  SENT_BACK,
  WORK_REPORTED,
} from "../events/events";
import type { EventRow } from "./agent-service-read";

// The wake policy: what each event an agent can wake on means to the wake rules, one row an event. The rules read it
// (`requested-work.ts`, `agent-service/wakes/wake-rule.ts`); `queue` takes no event without a row, so a new one does not
// compile until its row says how it wakes. Its answers are pinned in `agent-service/wakes/wake-policy.test.ts`.

/** One deliberate resume or re-point, atomically recorded with the accepted change. */
export const ASSIGNMENT_RESUMED = "assignment.resumed";
/** Event name for facts-only matter wakes (`host/matters/matter-waits.ts`). */
export const MATTER_WOKE_EVENT = "matter.woke";
/** Event name for an inbound peer ask routed to the reserved `"peers"` agent (`agent-service/peer-inbox.ts`). */
export const PEER_ASK_EVENT = "peer.ask";
/** Event name for an inbound peer reply waking the open assignment that asked (`agent-service/peer-inbox.ts`). */
export const PEER_REPLY_EVENT = "peer.reply";

interface WakePolicy {
  /**
   * When he acted, for the modes that count only what he asked since a moment: `received`, as the row went in (his call
   * inserted it, no poll); `answer` or `revision`, that part of the payload; `subject` or `subjectRef`, the payload's `at`
   * when it names the subject the assignment has now. None: no act of his.
   */
  actedAt?: "answer" | "received" | "revision" | "subject" | "subjectRef";
  /** The turn's cause when it wakes at once, or on someone he said to handle directly. */
  cause: "answer" | "event" | typeof MAIN_QUESTION;
  /** Wakes the agent at once; any other waits until its chat settles. */
  isAtOnce: boolean;
  /** Can carry his act. A card also needs evidence in its payload. */
  isHisOwn: boolean;
  /** His words to an agent: told, asked or reacted to. An assignment is never closed over them unread. */
  isHisWords: boolean;
  /** Under fresh initiative it counts from the payload's `at`, when its card settled, not from the row's arrival. */
  isSettledAt?: true;
}

/** Something that happened: a message, a payment, a call, a matter's news. */
const HAPPENED: WakePolicy = {
  cause: "event",
  isAtOnce: false,
  isHisOwn: false,
  isHisWords: false,
};
/** Follow-through on a card or an assignment, told at once. */
const FOLLOW_THROUGH: WakePolicy = {
  cause: "answer",
  isAtOnce: true,
  isHisOwn: false,
  isHisWords: false,
};
/** His answer to a card, or the change he asked of it. */
const HIS_ANSWER: WakePolicy = { ...FOLLOW_THROUGH, isHisOwn: true };
const HIS_WORDS_TOLD: WakePolicy = { ...HIS_ANSWER, isHisWords: true };

export const RUNTIME_APPROVAL_CONTINUED = "runtime_approval.continued";

const WAKE_POLICY = {
  [MESSAGE_RECEIVED]: HAPPENED,
  [PAYMENT_BOOKED]: HAPPENED,
  [STAY_ARRIVED]: HAPPENED,
  [CONVERSATION_RECORDED]: HAPPENED,
  [CALL_ENDED]: HAPPENED,
  [MATTER_WOKE_EVENT]: HAPPENED,
  [SENT_BACK]: HAPPENED,
  [OWNER_REQUEST_LAPSED]: { ...FOLLOW_THROUGH, isSettledAt: true },
  [OWNER_REQUEST_WITHDRAWN]: { ...FOLLOW_THROUGH, isSettledAt: true },
  [OWNER_REQUEST_DRAFT_EDITED]: FOLLOW_THROUGH,
  [DRAFT_CONTESTED]: FOLLOW_THROUGH,
  [DRAFT_KEPT]: FOLLOW_THROUGH,
  [ASSIGNMENT_RESUMED]: { ...FOLLOW_THROUGH, actedAt: "subject" },
  [MATTER_HANDED_BACK]: { ...FOLLOW_THROUGH, actedAt: "subject" },
  // At once, but no word of his.
  [OWNER_DAY_STARTED]: { ...FOLLOW_THROUGH, cause: "event" },
  [PEER_ASK_EVENT]: { ...FOLLOW_THROUGH, cause: "event" },
  [PEER_REPLY_EVENT]: { ...FOLLOW_THROUGH, cause: "event" },
  [WORK_REPORTED]: { ...FOLLOW_THROUGH, cause: "event" },
  [OWNER_REQUEST_ANSWERED]: { ...HIS_ANSWER, actedAt: "answer" },
  [RUNTIME_APPROVAL_CONTINUED]: { ...HIS_ANSWER },
  [OWNER_REQUEST_REVISION_ASKED]: { ...HIS_ANSWER, actedAt: "revision" },
  [ASK_TOLD]: { ...HIS_WORDS_TOLD, actedAt: "subjectRef" },
  [MAIN_QUESTION]: {
    ...HIS_WORDS_TOLD,
    actedAt: "received",
    cause: MAIN_QUESTION,
  },
  [REPLY_REACTED]: { ...HIS_WORDS_TOLD, actedAt: "received" },
} satisfies Record<string, WakePolicy>;

/** Every event an agent can wake on. */
export type WakeEventName = keyof typeof WAKE_POLICY;

export const WAKE_EVENT_NAMES = Object.keys(WAKE_POLICY);

const POLICY_BY_NAME = new Map<string, WakePolicy>(Object.entries(WAKE_POLICY));

/** Whether `name` has its row, so `queue` takes it. */
export const isWakeEventName = (name: string): name is WakeEventName =>
  POLICY_BY_NAME.has(name);

/** What the wake rules make of a stored event `name`; one no longer queued counts as something that happened. */
export const wakePolicyOf = (name: string): WakePolicy =>
  POLICY_BY_NAME.get(name) ?? HAPPENED;

/** The events that are his words to an agent. */
export const HIS_WORDS = WAKE_EVENT_NAMES.filter(
  (name) => wakePolicyOf(name).isHisWords
);

const Action = z.object({
  at: z.iso.datetime(),
  via: z.string().optional(),
});
const CardEvidence = z.object({
  answer: Action.optional(),
  revision: Action.optional(),
  doneSeen: z.object({ state: z.literal("seen") }).optional(),
  at: z.iso.datetime().optional(),
});

type CardTime =
  | { ownerAt: string; seenAt?: never }
  | { seenAt: string; ownerAt?: never };

/** A settled card can carry an observation instead of an answer. Only a dated answer or revision is an act of his. */
export function cardTimeOf(name: string, data: unknown): CardTime | undefined {
  const { actedAt } = wakePolicyOf(name);
  if (actedAt !== "answer" && actedAt !== "revision") return undefined;
  let payload: unknown;
  try {
    payload = typeof data === "string" ? JSON.parse(data) : data;
  } catch {
    return undefined;
  }
  const card = CardEvidence.safeParse(payload).data;
  const action = card?.[actedAt];
  if (
    actedAt === "answer" &&
    (action?.via === "auto" || action?.via === "standing")
  ) {
    return undefined;
  }
  const ownerAt = action?.at;
  if (ownerAt !== undefined) return { ownerAt };
  return actedAt === "answer" && card?.doneSeen && card.at !== undefined
    ? { seenAt: card.at }
    : undefined;
}

type WakeEvent = Pick<EventRow, "name" | "payload">;

/** Whether event `e` is his own: his words or his dated answer to a card. Pure. */
export const isHisOwn = (e: WakeEvent): boolean => {
  const policy = wakePolicyOf(e.name);
  return (
    policy.isHisWords ||
    (policy.isHisOwn && cardTimeOf(e.name, e.payload)?.ownerAt !== undefined)
  );
};

/** Whether event `e` is his answer to a card or the change he asked of it: his own, but not his words. */
export const isHisCardAnswer = (e: WakeEvent): boolean =>
  isHisOwn(e) && !wakePolicyOf(e.name).isHisWords;
