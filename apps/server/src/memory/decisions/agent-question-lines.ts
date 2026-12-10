import { z } from "zod";
import { digest } from "../../core/hash";
import { permissionsHelperPath } from "../../core/platform";
import { payments } from "../../payments/backend";
import { InstructionId, isoDateTime } from "../../records/fields";
import { Cursor, StoredDraft } from "../asks/draft";
import {
  accessOf,
  amountOf,
  isQrAskingOtherOf,
  type Need,
} from "../asks/needs";
import { time, wall } from "../time/zone-store";
import { isDay, when } from "../time/zone-time";
import { Ask, type DONE_SEEN_BY } from "./decision-request";

// The decisions' stored lines (`decisions.jsonl`, `agent-questions.ts` reads and writes them) and a decision as read: one
// `asked` line and the lines after it, each kind's shape here.

// biome-ignore lint/performance/noBarrelFile: re-exports canonical path from memory-paths.ts for existing callers
export { DECISIONS } from "../store/memory-paths";

/** The version decision lines are written at; earlier lines (the old decisions page's, the cards before titles) are skipped. */
export const DECISIONS_VERSION = 3;
/** A card's id: `dec_` and the digest of its ask (his app's ref for it). */
export const AgentQuestionId = z.string().regex(/^dec_[0-9a-f]{12}$/);
export const Asked = Ask.extend({
  asker: z.string().min(1),
  /** The desk's assignment that asked it (`askDecision`), which owns it when the desk's own row of it is missing; cards before it have none. */
  assignment: z.string().min(1).optional(),
  at: isoDateTime,
  /** The open card of another asker that held the draft's chat when this one was asked: this one waits on it (`contestOf`). */
  contests: AgentQuestionId.optional(),
  /** The draft as Life stored it when asked (`resolveDraft`): `to` the chat's name, `chat` and the stamps; a card asked before Life could send has none, and sends nothing. */
  draft: StoredDraft.optional(),
  /** Suggested next asks, written by cards before 3 Dec 2026 and never shown: kept so those lines parse, never read. */
  follow: z.array(z.string()).optional(),
  /** His typed card's: the quick suggestion his composer started from, its id and its bubbles' digests (`bubbleDigestsOf`), stamped at ask from Life's own file, so his style never learns its words. */
  fromSuggestion: z
    .object({ digest: z.string().min(1), id: z.string().min(1) })
    .strict()
    .optional(),
  id: AgentQuestionId,
  /** The ids of his instructions in force on it when asked (`instructionsFor`), the desk's; cards before it, or with none, have none. */
  instructions: z.array(InstructionId).optional(),
  kind: z.literal("asked"),
  /** The matter it was asked on, as the ask resolved it: the finder's pick (`prefer`) among the matters its `subject` step rides on; cards before it, or off a matter, have none. */
  matter: z.string().min(1).optional(),
  /** `typed`: his own card from his phone's composer (a typed card), written only from the connector's `typed` flag for his phone's token (`requestDecision`'s `typed`), never from an asker's words. */
  origin: z.literal("typed").optional(),
  /** The asking agent's project, on cards from 4 to 8 Dec 2026 only (no new card carries it): his instructions on it still hold on them at the gate and the push (`decisionInstructionsOf`). */
  project: z.string().min(1).optional(),
  /** A remainder card's: the answered card whose draft bubbles stopped, this one holding the unsent ones (`sendOnAnswer`). */
  remainderOf: AgentQuestionId.optional(),
  schemaVersion: z.literal(DECISIONS_VERSION),
  /** His typed card's: the newest message his phone showed when he started typing, and those shown in its second (`Cursor`): "someone wrote since" counts from it (`sinceOf`). */
  seenUpTo: Cursor.optional(),
  /** An agent ask's seen chat cursor, or a hand-edit copy's or remainder's original cursor: where "someone wrote since" had reached, carried whole (`sinceOf`). */
  since: Cursor.optional(),
  /** The fingerprint of its matter's cited sources when asked (`sourceVersionsOf`), the desk's: a card on the same matter is asked again unanswered only once it changed (`repeatProblemOf`). Cards before 3 Dec 2026, or off a matter, have none. */
  sourceVersions: z.string().min(1).optional(),
}).strict();
export const Answered = z
  .object({
    /** One tap's key, made by his app and kept on every repeat of that tap: a repeat finds this line and sends nothing. Lines before it have none. */
    answerKey: z.string().min(1).max(100).optional(),
    at: isoDateTime,
    id: AgentQuestionId,
    kind: z.literal("answered"),
    note: z.string().min(1).optional(),
    /** The option ids he picked; none when he answered in words. */
    options: z.array(z.string()),
    schemaVersion: z.literal(DECISIONS_VERSION),
    /** His app through the connector, or a session's `bun life` command, which never sends. */
    via: z.enum(["connector", "session"]),
  })
  .strict();
export const Withdrawn = z
  .object({
    /** When he wrote in the draft's chat himself, Life withdrew it (`withdrawDraftsAnsweredInChat`): his message's instant, never its words. The asker's own withdrawal has none. */
    answeredInChatAt: isoDateTime.optional(),
    at: isoDateTime,
    /** He withdrew another asker's card by his own word (his app, or the main session on his ask): its asker hears it. */
    byOwner: z.literal(true).optional(),
    id: AgentQuestionId,
    kind: z.literal("withdrawn"),
    /** The card that took its place: the newer card his Send sent (Life's withdrawal), or, worked out, the holder's combined card (`merges`). */
    replacedBy: AgentQuestionId.optional(),
    schemaVersion: z.literal(DECISIONS_VERSION),
    why: z.string().min(1),
  })
  .strict();
/** The holder's keep of its card against the waiting card `id` (`keepDraft`): `id` waits until the held card settles. */
export const Kept = Withdrawn.omit({
  answeredInChatAt: true,
  byOwner: true,
  kind: true,
  replacedBy: true,
}).extend({ kind: z.literal("kept") });
/** What his answer sent: the sent message's id (Life's own event id where it knows it) once its network took it. */
export const Sent = z
  .object({
    at: isoDateTime,
    eventId: z.string().min(1),
    id: AgentQuestionId,
    kind: z.literal("sent"),
    /** The ids of the draft's later parts, in order, when it went as several messages (its next files): absent for one. */
    moreEventIds: z.array(z.string().min(1)).min(1).optional(),
    schemaVersion: z.literal(DECISIONS_VERSION),
  })
  .strict();
/** Whether `d` is his typed card (`origin: "typed"`): `agentQuestionsNow` leaves it out unless `withTyped`. */
export const isTypedCard = (d: { origin?: string }) => d.origin === "typed";
/** Which of his answers to card `d` is the current one: 0 for his first, one more for each a `not sent:`, `not_found` or Undo voided. */
export const answerRevisionOf = (d: Pick<AgentQuestion, "voided">) =>
  d.voided?.length ?? 0;

/** A send's ids as a `Sent` line keeps them: the first, then the rest when there are more. */
export const sentIdsOf = (ids: readonly string[]) => ({
  eventId: ids[0] as string,
  ...(ids.length > 1 ? { moreEventIds: ids.slice(1) } : {}),
});
/** Every message a send line's send made, in order: none on a `SendFailed` line that keeps no ids. */
export const eventIdsOf = (s: { eventId?: string; moreEventIds?: string[] }) =>
  s.eventId ? [s.eventId, ...(s.moreEventIds ?? [])] : [];
/** `eventId`, `moreEventIds`: the parts of a half-sent draft that went, when the next was surely not sent (`laterPartFailed`): his Undo deletes them. */
export const SendFailed = Sent.omit({ kind: true })
  .partial({ eventId: true })
  .extend({
    /** False when the same draft can never go (the file is gone or changed, no chat, the channel is off): his next tap would fail alike. */
    canRetry: z.literal(false).optional(),
    error: z.string().min(1),
    kind: z.literal("send-failed"),
    /** A bubble run's stop (`sendBubbles`): `sent` of its `of` bubbles went, then `why` stopped the rest. Lines before 9 Dec 2026 have none. */
    stopped: z
      .object({
        of: z.int().min(2),
        sent: z.int().min(1),
        why: z.string().min(1),
      })
      .strict()
      .optional(),
    /** The message that refused the send ("someone wrote since"): when, by whom, its words on one line. */
    wrote: z
      .object({
        at: isoDateTime,
        by: z.string(),
        /** Its read id, and every other id read stamped in its second: seen, so none blocks again (`sinceOf`). Lines before 9 Dec 2026 have none. */
        id: z.string().optional(),
        sameSecond: z.array(z.string()).optional(),
        text: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
/** His answered send's turn in its chat came (`sendOnAnswer`, one send per chat): its limit counts from here, never from his answer. Written just before the send path runs. */
export const SendStarted = z
  .object({
    at: isoDateTime,
    id: AgentQuestionId,
    kind: z.literal("send-started"),
    schemaVersion: z.literal(DECISIONS_VERSION),
  })
  .strict();
/** What his answer's `adds` option did (`addEventByHisWord`): the calendar event written (`eventId`, in `calendar` of `account`, where his Undo removes it), or `error` when it failed or never finished. Written once, never retried. */
export const Added = z
  .object({
    account: z.string().min(1).optional(),
    at: isoDateTime,
    calendar: z.string().min(1).optional(),
    error: z.string().min(1).optional(),
    eventId: z.string().min(1).optional(),
    id: AgentQuestionId,
    kind: z.literal("added"),
    schemaVersion: z.literal(DECISIONS_VERSION),
  })
  .strict();
/** What his answer's `runs` option started (`runApifyByHisWord`): the Apify run (`runId`), or `error` when it failed or never finished. Written once, never retried. */
export const Ran = z
  .object({
    at: isoDateTime,
    error: z.string().min(1).optional(),
    id: AgentQuestionId,
    kind: z.literal("ran"),
    runId: z.string().min(1).optional(),
    schemaVersion: z.literal(DECISIONS_VERSION),
  })
  .strict();
/** What his answer's `ends` option closed (`endByHisWord`): `error` when it failed, or never finished. */
export const Ended = z
  .object({
    at: isoDateTime,
    error: z.string().min(1).optional(),
    id: AgentQuestionId,
    kind: z.literal("ended"),
    schemaVersion: z.literal(DECISIONS_VERSION),
  })
  .strict();
/**
 * Life's outcome when it looked for the card's step done (`recordDoneSeen`): `seen` (the event, `eventId`), `not_found`
 * (with `error` when the look failed or never finished), or `maybe`: one payment of the card's amount whose payee's name
 * Life can't read as the card's (`eventId`, its `payee` as the bank names it, `paidAt` its instant or day), put to him
 * on the card; his "I've paid" on it is his yes. Never his answer.
 */
export const DoneSeen = z
  .object({
    at: isoDateTime,
    error: z.string().min(1).optional(),
    eventId: z.string().min(1).optional(),
    id: AgentQuestionId,
    kind: z.literal("done-seen"),
    paidAt: z.string().min(1).optional(),
    payee: z.string().min(1).optional(),
    schemaVersion: z.literal(DECISIONS_VERSION),
    state: z.enum(["seen", "not_found", "maybe"]),
  })
  .strict();
/** The longest note a `delivered` line keeps (the gate's send-back note to the agent). */
export const DELIVERED_NOTE_MAX = 500;
/**
 * The gate's verdict on an agent's card (bundle E writes it): `deliver`, `hold` until `until`, or `send_back` to its
 * agent; `silent`, a delivered card never pushed (a sensitive subject). Only those are read back (`deliveryOf`); the
 * gate's `note`, `readings` and `rules` are a record for later learning and decide nothing. The latest line stands.
 */
export const Delivered = z
  .object({
    at: isoDateTime,
    id: AgentQuestionId,
    kind: z.literal("delivered"),
    note: z.string().min(1).max(DELIVERED_NOTE_MAX).optional(),
    readings: z.looseObject({}).optional(),
    rules: z.array(z.string().min(1)).optional(),
    schemaVersion: z.literal(DECISIONS_VERSION),
    silent: z.literal(true).optional(),
    until: isoDateTime.optional(),
    verdict: z.enum(["deliver", "hold", "send_back"]),
  })
  .strict();
/** His Undo of his answer (`undoAnswer`, host): the answer is void and the card open again; `unsent`, the sent message Life deleted for everyone first; `removed`, the calendar event it removed first. */
export const AnswerWithdrawn = z
  .object({
    at: isoDateTime,
    id: AgentQuestionId,
    kind: z.literal("answer-withdrawn"),
    removed: z.string().min(1).optional(),
    schemaVersion: z.literal(DECISIONS_VERSION),
    unsent: z.string().min(1).optional(),
  })
  .strict();
/**
 * His ask to change a card's draft (`askRevision`, his "Change something…"): his words to its asker, who answers with a
 * card that `revises` it, in its place. The latest stands; the card stays open meanwhile.
 */
export const RevisionAsked = z
  .object({
    at: isoDateTime,
    id: AgentQuestionId,
    kind: z.literal("revision-asked"),
    schemaVersion: z.literal(DECISIONS_VERSION),
    words: z.string().trim().min(1).max(2000),
  })
  .strict();
/** His mark on how Life did on a card ("How am I doing?"): the latest stands, null his mark taken back; silence and the cross write nothing. */
export const MARKS = ["bad", "okay", "good"] as const;
export const Rated = z
  .object({
    at: isoDateTime,
    id: AgentQuestionId,
    kind: z.literal("rated"),
    mark: z.enum(MARKS).nullable(),
    schemaVersion: z.literal(DECISIONS_VERSION),
  })
  .strict();
export const Line = z.discriminatedUnion("kind", [
  Asked,
  Answered,
  Withdrawn,
  Kept,
  Sent,
  SendFailed,
  SendStarted,
  Ended,
  Added,
  Ran,
  DoneSeen,
  Delivered,
  AnswerWithdrawn,
  Rated,
  RevisionAsked,
]);
/** Every kind of line a card's `done` holds on the wire. */
export const LINE_KINDS = Line.options.map((o) => o.shape.kind.value);
/** A line of an earlier version: skipped. */
const Historical = z.object({ schemaVersion: z.literal([1, 2]) }).loose();
export const Stored = z.union([Line, Historical]);

export type Asked = z.infer<typeof Asked>;

/** Bubbles as `fromSuggestion.digest` holds them: each bubble's sha256 (16 hex), space-separated, so a bubble sent unchanged is told per bubble. */
export const bubbleDigestsOf = (bubbles: readonly string[]) =>
  bubbles.map((b) => digest("sha256", b, 16)).join(" ");

/** The fields a card's copy (a hand edit's, a remainder's) never takes from it: its contest, merge, old drafts, its draft, cursors and suggestion, which the copy sets. */
const NOT_COPIED = new Set([
  "contests",
  "draft",
  "drafts",
  "fromSuggestion",
  "merges",
  "revises",
  "seenUpTo",
  "since",
]);
/** Card `d`'s own `asked` fields a copy of it keeps (never its contest, merge, old drafts, cursors or suggestion): the copy sets the rest. */
export const askedCopyOf = (d: object) =>
  Object.fromEntries(
    Object.entries(d).filter(([k]) => k in Asked.shape && !NOT_COPIED.has(k))
  );
export type Answered = z.infer<typeof Answered>;
export type Withdrawn = z.infer<typeof Withdrawn>;
/** A withdrawal of card `id` at `now`, and why (`more`: who answered in its chat, the card that replaced it). */
export const withdrawnOf = (
  id: string,
  now: Date,
  why: string,
  more: Pick<Withdrawn, "answeredInChatAt" | "byOwner" | "replacedBy"> = {}
): Withdrawn => ({
  ...more,
  at: now.toISOString(),
  id,
  kind: "withdrawn",
  schemaVersion: DECISIONS_VERSION,
  why,
});
export type SendFailed = z.infer<typeof SendFailed>;
type Send = z.infer<typeof Sent> | SendFailed;
export type Ended = z.infer<typeof Ended>;
export type Added = z.infer<typeof Added>;
export type Ran = z.infer<typeof Ran>;
export type DoneSeen = z.infer<typeof DoneSeen>;
export type Delivered = z.infer<typeof Delivered>;
export type AnswerWithdrawn = z.infer<typeof AnswerWithdrawn>;

export type AgentQuestionState =
  | "answered"
  | "held"
  | "lapsed"
  | "sent_back"
  | "open"
  | "seen"
  | "waiting"
  | "withdrawn";
export type AgentQuestion = Asked & {
  /** A lapsed card's newer card by its asker on its matter, step or chat, worked out when read: his answer goes there. */
  supersededBy?: string;
  /** His answer's `adds` outcome (`added`). */
  added?: Added;
  answer?: Answered;
  /** The gate's latest verdict (`deliveryOf` reads it); none before the gate, or for a card it never read. */
  delivered?: Delivered;
  /** Life's newest look: the one his answer's look made, a `seen` that settled the card, or a `not_found` that voided his answer (the card is open again). */
  doneSeen?: DoneSeen;
  end?: Ended;
  /** The holder's keep, while this card waits on its card. */
  kept?: z.infer<typeof Kept>;
  /** His answer's `runs` outcome (`ran`). */
  ran?: Ran;
  /** His latest mark on it. */
  rated?: z.infer<typeof Rated>;
  /** His latest ask to change its draft (`revision-asked`). */
  revision?: z.infer<typeof RevisionAsked>;
  /** The newest `not sent:` outcome, which voided the answer in `voided` (the card is open again). */
  notSent?: SendFailed;
  /** The older card this one replaces, once asked after `CONTEST_WAIT` while that one is still open: his Send withdraws it. */
  replaces?: string;
  /** Its draft's send outcome, once the send ended. */
  send?: Send;
  /** His standing answer's send began: its turn in its chat came (`send-started`). */
  sendStarted?: z.infer<typeof SendStarted>;
  state: AgentQuestionState;
  /** Every answer a `not sent:` or `not_found` outcome voided, with that outcome, oldest first: a repeat of any of those taps (its `answerKey`) finds its own here. */
  voided?: {
    answer: Answered;
    doneSeen?: DoneSeen;
    notSent?: SendFailed;
    /** His Undo that voided it. */
    undone?: AnswerWithdrawn;
  }[];
  withdrawn?: Withdrawn;
};

/** An act's outcome line as the proof and a closed card show it: when, and its error or what it made, without its line's bookkeeping. */
export const shownOutcomeOf = <L extends { at: string; error?: string }>(
  line: L | undefined,
  made: "eventId" | "runId" | null
) =>
  line && {
    at: line.at,
    ...(line.error ? { error: line.error } : {}),
    ...(made && made in line ? { [made]: line[made as keyof L] } : {}),
  };

/** Life's outcome as his card and app show it: its state and Life's words for it; when seen, `paid` (the card's amount, which the look matched exactly, and `seenAt`, when Life saw it); null when Life looked for nothing. */
export function doneSeenShownOf(l?: DoneSeen, needs?: readonly Need[]) {
  if (!l) {
    return null;
  }
  if (accessOf(needs)) {
    const asked = l.error
      ? `Life could not ask on your Mac: ${l.error}`
      : "Asked on your Mac";
    return {
      line:
        l.state === "seen" ? "Done: Life sees every step on your Mac" : asked,
      state: l.state,
    };
  }
  if (l.state === "maybe") {
    return { line: maybeLineOf(l), state: l.state };
  }
  const notFound = l.error
    ? `Life could not look in your accounts: ${l.error}`
    : "Not in your accounts yet";
  const amount = l.state === "seen" ? amountOf(needs) : undefined;
  return {
    line: l.state === "seen" ? "Paid: Life saw it in your accounts" : notFound,
    ...(amount && {
      paid: { currency: amount.currency, seenAt: l.at, value: amount.value },
    }),
    state: l.state,
  };
}

/** A `maybe` put to him: "Is it your transfer to MS. SARANYA M. on 3 Dec, 11:34? Tap I've paid". */
function maybeLineOf(l: DoneSeen) {
  const paid = l.paidAt;
  const day = paid && when(isDay(paid) ? paid : wall(paid).day).date;
  const at = paid && !isDay(paid) ? `, ${time(paid)}` : "";
  return `Is it your transfer${l.payee ? ` to ${l.payee}` : ""}${day ? ` on ${day}${at}` : ""}? Tap I've paid`;
}

/** How Life sees `d`'s step done now: `payment` while payments are on and its code asks no other amount than its own (amendment 1: a card with no channel to look in is `tap`), `access` while the permissions helper is there to check the Mac, else `tap`. */
export const doneSeenByOf = (
  d: Pick<AgentQuestion, "doneSeenBy" | "needs">
): (typeof DONE_SEEN_BY)[number] =>
  (d.doneSeenBy === "payment" &&
    payments() &&
    amountOf(d.needs) &&
    !isQrAskingOtherOf(d.needs) &&
    "payment") ||
  (d.doneSeenBy === "access" &&
    permissionsHelperPath() &&
    accessOf(d.needs) &&
    "access") ||
  "tap";
