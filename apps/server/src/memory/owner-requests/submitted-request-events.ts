import { z } from "zod";

import { NotificationSound } from "../../core/notification-sound";
import { permissionsHelperPath } from "../../core/platform";
import { payments } from "../../payments/backend";
import { InstructionId, isoDateTime } from "../../records/fields";
import { messageIdOfMail } from "../../sources/shared/normalize";
import { PluginCard } from "../../wire/plugin-card";
import { computerHandoffShownLine } from "../asks/computer-handoff";
import { Cursor, StoredDraft } from "../asks/draft";
import type { RequestNeed } from "../asks/needs";
import {
  accessOf,
  amountOf,
  browserNeedOf,
  isQrAskingOtherOf,
} from "../asks/needs";
import { PurchaseAttempt, PurchaseReport } from "../asks/purchase";
import { StoredReviewFile } from "../asks/review-files";
import { sourceRefOf } from "../corrections/deletions";
import { SubmittedRequestId } from "../refs/ref-kinds";
import { time, wall } from "../time/zone-store";
import { isDay, when } from "../time/zone-time";
import { SOURCES } from "../units/sources";
import type { DONE_SEEN_BY, Option } from "./request-submission";
import { Ask } from "./request-submission";

// The requests’ stored lines (`requests-for-owner.jsonl`, `submitted-requests.ts` reads and writes them) and a request as read: one
// `asked` line and the lines after it, each kind's shape here.

export { OWNER_REQUESTS } from "../store/memory-paths";

/**
 * The messages `card`'s send made, each by the ref a deletion of it records: its receipt read back as its source reads
 * the message (`messageIdOf`; a mail sent from an Apple Mail account is Gmail's copy). `isTraced` is false when one
 * can't be told, so deleting it could not reach what was learned from the card.
 */
export function readSentRefsOf(
  card: Pick<SubmittedRequestForOwner, "draft" | "send">
): { isTraced: boolean; refs: string[] } {
  const channel = card.draft?.channel;
  const source = SOURCES.find((s) => s.name === channel);
  let isTraced = true;
  const refs = (card.send ? eventIdsOf(card.send) : []).map((receipt) => {
    const id =
      source?.send?.messageIdOf?.(card.draft?.chat ?? "", receipt) ?? receipt;
    // A mail Mail.app sent is named by its Message-ID already; Gmail's bare id must be read back.
    if (
      id.startsWith("$") ||
      (source?.kind === "mail" &&
        id === receipt &&
        messageIdOfMail(id)?.includes("@") !== true)
    ) {
      isTraced = false;
    }
    const own = SOURCES.find((s) => id.startsWith(`${s.name}:`))?.name;
    return sourceRefOf(own ?? channel, id);
  });
  return { isTraced, refs };
}

/** The version request records use. */
export const OWNER_REQUESTS_VERSION = 3;
const optionalNonemptyText = z.string().min(1).optional();
/** In-memory folded request option shape (adds read-time Life-owned flags for draft "Discard" and "No reply needed"; never stored on disk). */
export type FoldedOption = z.infer<typeof Option> & {
  /** Life's read-time "No reply needed" option: closes only an open subject step, never sends, stripped from wire options in favor of `closes`. */
  closesReply?: true;
  /** Life's read-time Discard: this draft goes, nothing is sent, the reply stays owed and the matter Life's (`role: "discard"`). */
  discards?: true;
};

/** Optional metadata stamped by Life on T3 runtime approval cards (`agentAccess: "ask"`). */
export const RuntimeApproval = z
  .object({
    assignmentId: z.string().min(1).optional(),
    matterId: z.string().min(1).optional(),
    requestId: z.string().min(1),
    requestKind: z
      .enum([
        "command",
        "file-read",
        "file-change",
        "mcp-elicitation",
        "permission",
      ])
      .optional(),
    source: z.enum(["ask_life", "worker"]),
    threadId: z.string().min(1),
    turnId: z.number().int().positive().optional(),
  })
  .strict();
export type RuntimeApproval = z.infer<typeof RuntimeApproval>;

export const SubmittedRequestDetails = Ask.extend({
  /** Persisted return time for when Life should ask again (strictly before any known future deadline). */
  askAgainAt: isoDateTime.optional(),
  asker: z.string().min(1),
  /** The agent service's assignment that asked it (`submitAgentRequest`), which owns it when the agent service's own row of it is missing; cards before it have none. */
  assignment: optionalNonemptyText,
  at: isoDateTime,
  /** The open card of another asker that held the draft's chat when this one was asked: this one waits on it (`contestOf`). */
  contests: SubmittedRequestId.optional(),
  /** The draft as Life stored it when asked (`resolveDraft`): `to` the chat's name, `chat` and the stamps; a card asked before Life could send has none, and sends nothing. */
  draft: StoredDraft.optional(),
  /** Suggested next asks, written by cards before 3 Dec 2026 and never shown: kept so those lines parse, never read. */
  follow: z.array(z.string()).optional(),
  id: SubmittedRequestId,
  /** The ids of his instructions in force on it when asked (`instructionsFor`), the agent service's; cards before it, or with none, have none. */
  instructions: z.array(InstructionId).optional(),
  kind: z.literal("asked"),
  /** The matter it was asked on, as the ask resolved it: the finder's pick (`prefer`) among the matters its `subject` step rides on; cards before it, or off a matter, have none. */
  matter: optionalNonemptyText,
  /** `typed`: his own card from his phone's composer (a typed card), written only from the connector's `typed` flag for his phone's token (`submitOwnerRequest`'s `typed`), never from an asker's words. */
  origin: z.literal("typed").optional(),
  /** A plugin's approval card alone: what it shows of the plugin, stamped by Life when asked (`Held.plugin`), never an asker's field. */
  plugin: PluginCard.optional(),
  /** The asking agent's project, on cards from 4 to 8 Dec 2026 only (no new card carries it): his instructions on it still hold on them at the gate and the push (`requestInstructionsOf`). */
  project: optionalNonemptyText,
  /** A remainder card's: the answered card whose draft bubbles stopped, this one holding the unsent ones (`sendOnAnswer`). */
  remainderOf: SubmittedRequestId.optional(),
  /** Private review/proof files (images or PDFs) bound to this request revision at submission; separate from outbound `draft.files`. */
  reviewFiles: z.array(StoredReviewFile).min(1).max(12).optional(),
  /** Stamped by Life on T3 runtime approval cards (`agentAccess: "ask"`), never by an agent tool. */
  runtimeApproval: RuntimeApproval.optional(),
  schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  /** His typed card's: the newest message his phone showed when he started typing, and those shown in its second (`Cursor`): "someone wrote since" counts from it (`sinceOf`). */
  seenUpTo: Cursor.optional(),
  /** What its notification plays, as Life keeps it (`keepSound`). */
  sound: NotificationSound.optional(),
  /** An agent ask's seen chat cursor, or a hand-edit copy's or remainder's original cursor: where "someone wrote since" had reached, carried whole (`sinceOf`). */
  since: Cursor.optional(),
  /** The fingerprint of its matter's cited sources when asked (`sourceVersionsOf`), the agent service's: a card on the same matter after his Drop or Discard is asked again only once it changed (`repeatProblemOf`). Cards before 3 Dec 2026, or off a matter, have none. */
  sourceVersions: optionalNonemptyText,
}).strict();
export const Handed = z.strictObject({
  at: isoDateTime,
  id: z.string(),
  kind: z.literal("purchase-handed"),
  attempt: PurchaseAttempt.options[0],
  schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
});
export const PurchaseResult = z.strictObject({
  at: isoDateTime,
  id: SubmittedRequestId,
  kind: z.literal("purchase-result"),
  outcome: z.enum(["paid", "bankCheck", "unknown"]),
  schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
});
export type PurchaseResult = z.infer<typeof PurchaseResult>;
export const Answered = z
  .object({
    /** One tap's key, made by his app and kept on every repeat of that tap: a repeat finds this line and sends nothing. Lines before it have none. */
    answerKey: z.string().min(1).max(100).optional(),
    at: isoDateTime,
    /** The card's version his answer named (`cardVersion`): a repeat of his tap matches on it. Lines before 18 Dec 2026, and answers naming none (Later), have none. */
    cardVersion: z
      .string()
      .regex(/^[0-9a-f]{16}$/)
      .optional(),
    /** The draft's send-relevant digest when he answered (`draftVersionOf`): his send goes only while the stored draft still has it. Lines before 18 Dec 2026 and cards with no draft have none. */
    draftVersion: z
      .string()
      .regex(/^[0-9a-f]{16}$/)
      .optional(),
    /** The `send-on-schedule` instruction id (`ins_…`) that authorized a `via: "standing"` answer. */
    grant: InstructionId.optional(),
    id: SubmittedRequestId,
    kind: z.literal("answered"),
    purchase: PurchaseAttempt.optional(),
    purchaseReport: PurchaseReport.optional(),
    note: optionalNonemptyText,
    /** The option ids he picked; none when he answered in words. */
    options: z.array(z.string()),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
    /** His app through the connector; the main session sending its own card at once on his explicit ask (`ask`, `sendOnHisAsk`, his ruling of 21 Dec 2026); Life signing in automatically from his connected 1Password vault (`auto`, `signInAutomatically`); a worker sending on a scheduled wake under his `send-on-schedule` grant (`standing`, with `grant`); or a session's `bun life` command, which never sends. */
    via: z.enum(["ask", "auto", "connector", "session", "standing"]),
  })
  .strict()
  .refine(
    (a) => (a.via === "standing") === (a.grant !== undefined),
    '`grant` is required when `via` is `"standing"` and forbidden otherwise'
  );
export const Withdrawn = z
  .object({
    /** When he wrote in the draft's chat himself, Life withdrew it (`withdrawDraftsAnsweredInChat`): his message's instant, never its words. The asker's own withdrawal has none. */
    answeredInChatAt: isoDateTime.optional(),
    at: isoDateTime,
    /** He withdrew another asker's card by his own word (his app, or the main session on his ask): its asker hears it. */
    byOwner: z.literal(true).optional(),
    id: SubmittedRequestId,
    kind: z.literal("withdrawn"),
    checkoutChanged: z.literal(true).optional(),
    /** The card that took its place: the newer card his Send sent (Life's withdrawal), or, worked out, the holder's combined card (`merges`). */
    replacedBy: SubmittedRequestId.optional(),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
    why: z.string().min(1),
  })
  .strict();
/** The holder's keep of its card against the waiting card `id` (`keepDraft`): `id` waits until the held card settles. */
export const Kept = Withdrawn.omit({
  checkoutChanged: true,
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
    id: SubmittedRequestId,
    kind: z.literal("sent"),
    /** The ids of the draft's later parts, in order, when it went as several messages (its next files): absent for one. */
    moreEventIds: z.array(z.string().min(1)).min(1).optional(),
    /** Actual wire bodies emitted per bubble index when any bubble's wire body differed from the stored draft text (for exact style-sample exclusion after capability narrowing). */
    sentBodies: z.array(z.string().nullable()).min(1).optional(),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/** Whether `d` is his typed card (`origin: "typed"`): `agentQuestionsNow` leaves it out unless `includeOwnerComposedMessages`. */
export const isOwnerComposedMessage = (d: { origin?: string }) =>
  d.origin === "typed";
/** Which of his answers to card `d` is the current one: 0 for his first, one more for each a `not sent:`, `not_found` or Undo voided. */
export const answerRevisionOf = (d: Pick<SubmittedRequestForOwner, "voided">) =>
  d.voided?.length ?? 0;

/** A send's ids as a `Sent` line keeps them: the first, then the rest when there are more. */
export const sentIdsOf = (ids: readonly string[]) => ({
  eventId: ids[0] ?? "",
  ...(ids.length > 1 ? { moreEventIds: ids.slice(1) } : {}),
});
/** Every message a send line's send made, in order: none on a `SendFailed` line that keeps no ids. */
export const eventIdsOf = (s: { eventId?: string; moreEventIds?: string[] }) =>
  typeof s.eventId === "string" && s.eventId !== ""
    ? [s.eventId, ...(s.moreEventIds ?? [])]
    : [];
/** `eventId`, `moreEventIds`: the parts of a half-sent draft that went, when the next was surely not sent (`laterPartFailed`): his Undo deletes them. */
export const SendFailed = Sent.omit({ kind: true })
  .partial({ eventId: true })
  .extend({
    /** A Mac app whose Apple events were refused before any part could go. */
    automationTarget: z.enum(["messages", "mail"]).optional(),
    /** False when the same draft can never go (the file is gone or changed, no chat, the channel is off): his next tap would fail alike. */
    canRetry: z.literal(false).optional(),
    error: z.string().min(1),
    /** The draft's own sender, only when Google rejected access and nothing went. */
    googleAddress: z.string().min(1).optional(),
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
        /** Its read id (null: unknown, every message of its second counts), and every other id read stamped in its second: seen, so none blocks again (`sinceOf`). */
        id: z.string().nullable(),
        sameSecond: z.array(z.string()),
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
    id: SubmittedRequestId,
    kind: z.literal("send-started"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/** His approval of a draft with a future `sendAt` (`answerSubmittedRequest`): held as `scheduled` until code fires it at `sendAt`, never answered early. */
export const SendScheduled = z
  .object({
    answerKey: z.string().min(1).max(100).optional(),
    at: isoDateTime,
    draftVersion: z.string().regex(/^[0-9a-f]{16}$/),
    id: SubmittedRequestId,
    kind: z.literal("send-scheduled"),
    option: z.string().min(1).max(40),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
    sendAt: isoDateTime,
    via: z.enum(["ask", "connector"]),
  })
  .strict();
/** His Cancel of a scheduled send (`unscheduleSubmittedRequest`): clears `schedule`, reopening the draft. */
export const SendUnscheduled = z
  .object({
    at: isoDateTime,
    id: SubmittedRequestId,
    kind: z.literal("send-unscheduled"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/** What his answer's `adds` option did (`addEventByHisWord`): the calendar event written (`eventId`, in `calendar` of `account`, where his Undo removes it), or `error` when it failed or never finished. Written once, never retried. */
export const Added = z
  .object({
    account: optionalNonemptyText,
    at: isoDateTime,
    calendar: optionalNonemptyText,
    error: optionalNonemptyText,
    eventId: optionalNonemptyText,
    popupsConfirmed: z.boolean().optional(),
    id: SubmittedRequestId,
    kind: z.literal("added"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/** How an admin card's command ended, written once when its process does, however late. */
export const Ran = z
  .object({
    at: isoDateTime,
    /** Why nothing ran. */
    error: z.string().optional(),
    exitCode: z.number().int().optional(),
    id: SubmittedRequestId,
    kind: z.literal("ran"),
    /** Its last line of output. */
    lastLine: z.string().optional(),
    /** The last 4 KB it wrote, the password scrubbed. */
    output: z.string().optional(),
    /** `done`: exit 0. `failed`: another end. `nothing`: it never started. `unknown`: never stored, only read: no end yet. */
    result: z.enum(["done", "failed", "nothing", "unknown"]),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/** What his answer's `ends` option closed (`endByHisWord`): `error` when it failed, or never finished. */
export const Ended = z
  .object({
    at: isoDateTime,
    error: optionalNonemptyText,
    id: SubmittedRequestId,
    kind: z.literal("ended"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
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
    error: optionalNonemptyText,
    eventId: optionalNonemptyText,
    id: SubmittedRequestId,
    kind: z.literal("done-seen"),
    paidAt: optionalNonemptyText,
    payee: optionalNonemptyText,
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
    state: z.enum(["seen", "not_found", "maybe"]),
  })
  .strict();
/** The longest note a `delivered` line keeps (the gate's send-back note to the agent). */
export const DELIVERED_NOTE_MAX = 500;
/**
 * The gate's verdict on an agent's card (bundle E writes it): `deliver`, `hold` until `until`, or `send_back` to its
 * agent; `silent`, a delivered card never pushed (a sensitive subject). Only those are read back (`deliveryOf`); the
 * gate's `note` is a record. `rules` say what decided: only the inline Face ID hold and a bad moment's are read back.
 * `readings` are on older lines alone. The latest line stands.
 */
export const Delivered = z
  .object({
    at: isoDateTime,
    /** His instructions that decided it, since 22 Dec 2026: a record for Settings' "Yesterday" alone; none when none did, or on an older line. */
    decidedBy: z.array(InstructionId).min(1).optional(),
    id: SubmittedRequestId,
    /** Whether the card answered an ask of his when the gate looked (`answeredAskProblemOf`), since 23 Dec 2026: a record for Settings' "Yesterday" alone; absent on an older line, where it isn't known. */
    isHisAsk: z.boolean().optional(),
    kind: z.literal("delivered"),
    note: z.string().min(1).max(DELIVERED_NOTE_MAX).optional(),
    readings: z.looseObject({}).optional(),
    rules: z.array(z.string().min(1)).optional(),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
    silent: z.literal(true).optional(),
    until: isoDateTime.optional(),
    verdict: z.enum(["deliver", "hold", "send_back"]),
  })
  .strict();
/** His Undo of his answer (`undoAnswer`, host): the answer is void and the card open again; `unsent`, the sent message Life deleted for everyone first; `removed`, the calendar event it removed first. */
export const AnswerWithdrawn = z
  .object({
    at: isoDateTime,
    id: SubmittedRequestId,
    kind: z.literal("answer-withdrawn"),
    removed: optionalNonemptyText,
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
    unsent: optionalNonemptyText,
  })
  .strict();
/** His Undo of a send of several messages that stopped partway (`undoAnswer`, host): every message Life deleted for everyone so far, so a retry deletes only the rest. The latest stands. */
export const PartsDeleted = z
  .object({
    at: isoDateTime,
    deleted: z.array(z.string().min(1)).min(1),
    id: SubmittedRequestId,
    kind: z.literal("parts-deleted"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/**
 * His ask to change a card's draft (`askRevision`, his "Change something…"): his words to its asker, who answers with a
 * card that `revises` it, in its place. The latest stands; the card stays open meanwhile.
 */
export const RevisionAsked = z
  .object({
    at: isoDateTime,
    id: SubmittedRequestId,
    kind: z.literal("revision-asked"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
    words: z.string().trim().min(1).max(2000),
  })
  .strict();
/** His Stop of that ask (`stopRevision`): his Send is back, and a late `revises` is refused, so the words he kept stand. */
export const RevisionStopped = z
  .object({
    at: isoDateTime,
    id: SubmittedRequestId,
    kind: z.literal("revision-stopped"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/** His mark on how Life did on a card ("How am I doing?"): the latest stands, null his mark taken back; silence and the cross write nothing. */
export const MARKS = ["bad", "okay", "good"] as const;
export const Rated = z
  .object({
    at: isoDateTime,
    id: SubmittedRequestId,
    kind: z.literal("rated"),
    mark: z.enum(MARKS).nullable(),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/**
 * His own words in an open card's draft (`editDraftByHand`), on the same card: the latest stands, Life's last words kept
 * apart (`agentDraft`). `bubblesByOwner`: the bubbles in his words now, measured against Life's (one he set back to
 * Life's words counts as Life's). Destination, files and reply target never change.
 */
export const DraftEdited = z
  .object({
    at: isoDateTime,
    bubblesByOwner: z.array(z.int().min(0)),
    draft: StoredDraft,
    id: SubmittedRequestId,
    kind: z.literal("draft-edited"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();
/** Recorded once when the owner taps Continue task on an expired or restart-cut runtime approval card. */
export const RuntimeApprovalContinued = z
  .object({
    at: isoDateTime,
    id: SubmittedRequestId,
    kind: z.literal("runtime-approval-continued"),
    schemaVersion: z.literal(OWNER_REQUESTS_VERSION),
  })
  .strict();

export const SubmittedRequestEvent = z.discriminatedUnion("kind", [
  SubmittedRequestDetails,
  Handed,
  PurchaseResult,
  Answered,
  Withdrawn,
  Kept,
  Sent,
  SendFailed,
  SendStarted,
  SendScheduled,
  SendUnscheduled,
  Ended,
  Added,
  Ran,
  DoneSeen,
  Delivered,
  AnswerWithdrawn,
  PartsDeleted,
  Rated,
  RevisionAsked,
  RevisionStopped,
  DraftEdited,
  RuntimeApprovalContinued,
]);
/** Every kind of line a card's `done` holds on the wire. */
export const LINE_KINDS = SubmittedRequestEvent.options.map(
  (o) => o.shape.kind.value
);
export type SubmittedRequestDetails = z.infer<typeof SubmittedRequestDetails>;

/** The fields a card's copy (a hand edit's, a remainder's) never takes from it: its contest, merge, old drafts, its draft and cursors, which the copy sets. */
const NOT_COPIED = new Set([
  "contests",
  "draft",
  "drafts",
  "merges",
  "revises",
  "seenUpTo",
  "sendAt",
  "since",
]);
/** Card `d`'s own `asked` fields a copy of it keeps (never its contest, merge, old drafts, cursors, or read-time synthesized options): the copy sets the rest. */
export const askedCopyOf = (
  d: { askedOptions?: SubmittedRequestDetails["options"] } & object
) => {
  const copy = Object.fromEntries(
    Object.entries(d).filter(
      ([k]) => k in SubmittedRequestDetails.shape && !NOT_COPIED.has(k)
    )
  );
  if (d.askedOptions !== undefined) {
    copy.options = d.askedOptions;
  }
  return copy;
};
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
  schemaVersion: OWNER_REQUESTS_VERSION,
  why,
});
export type SendFailed = z.infer<typeof SendFailed>;
export type SendScheduled = z.infer<typeof SendScheduled>;
export type SendUnscheduled = z.infer<typeof SendUnscheduled>;
type Send = z.infer<typeof Sent> | SendFailed;
export type Ran = z.infer<typeof Ran>;
export type Ended = z.infer<typeof Ended>;
export type Added = z.infer<typeof Added>;
export type DoneSeen = z.infer<typeof DoneSeen>;
export type Delivered = z.infer<typeof Delivered>;
export type AnswerWithdrawn = z.infer<typeof AnswerWithdrawn>;
export type DraftEdited = z.infer<typeof DraftEdited>;

export type SubmittedRequestState =
  | "answered"
  | "held"
  | "lapsed"
  | "scheduled"
  | "sent_back"
  | "open"
  | "seen"
  | "waiting"
  | "withdrawn";
export type SubmittedRequestForOwner = Omit<
  SubmittedRequestDetails,
  "options"
> & {
  /** Original stored `options` before read-time options (`discard`, `no-reply`, `drop`) were appended, restored by `askedCopyOf` on hand-edit and remainder copies. */
  askedOptions?: SubmittedRequestDetails["options"];
  options: FoldedOption[];
  /** A lapsed card's newer card by its asker on its matter, step or chat, worked out when read: his answer goes there. */
  supersededBy?: string;
  /** His answer's `adds` outcome (`added`). */
  added?: Added;
  answer?: Answered;
  /** Set once the owner taps Continue task on a lapsed or withdrawn runtime approval card. */
  continuedAt?: string;
  /** The gate's latest verdict (`deliveryOf` reads it); none before the gate, or for a card it never read. */
  delivered?: Delivered;
  /** When the gate first made it visible (a delivery, or a hold that doesn't hide it), from its `delivered` lines. */
  shownAt?: string;
  /** When the bad moment its latest `delivered` lines hold it for began: his longest hold counts from it. */
  badMomentSince?: string;
  /** Life's newest look: the one his answer's look made, a `seen` that settled the card, or a `not_found` that voided his answer (the card is open again). */
  doneSeen?: DoneSeen;
  end?: Ended;
  /** His "Run once"'s outcome, or, read past the act's limit, that there is none yet. */
  ran?: Ran;
  purchaseResult?: PurchaseResult;
  /** The holder's keep, while this card waits on its card. */
  kept?: z.infer<typeof Kept>;
  /** His latest mark on it. */
  rated?: z.infer<typeof Rated>;
  /** Life's last words, once he edited the draft by hand (`draft-edited`): `draft` is then his. */
  agentDraft?: StoredDraft;
  /** The bubbles of `draft` in his own words (`draft-edited`), by index. */
  bubblesByOwner?: number[];
  /** When he last edited its draft by hand (`draft-edited`). */
  handEditedAt?: string;
  /** His latest ask to change its draft (`revision-asked`), until he stops it (`revision-stopped`). */
  revision?: z.infer<typeof RevisionAsked>;
  /** The newest `not sent:` outcome, which voided the answer in `voided` (the card is open again). */
  notSent?: SendFailed;
  /** The older card this one replaces, once asked after `CONTEST_WAIT` while that one is still open: his Send withdraws it. */
  replaces?: string;
  /** His approved scheduled send (`send-scheduled`), cleared by `answered`, `withdrawn`, `send-unscheduled`, or a `not sent:`. */
  schedule?: SendScheduled;
  /** The schedule its last answer fired, or whose time passed: with `notSent`, he is owed word that it did not go. */
  firedSchedule?: SendScheduled;
  /** Its draft's send outcome, once the send ended. */
  send?: Send;
  /** The messages of its send his Undo deleted before it stopped (`parts-deleted`). */
  partsDeleted?: z.infer<typeof PartsDeleted>;
  /** His standing answer's send began: its turn in its chat came (`send-started`). */
  sendStarted?: z.infer<typeof SendStarted>;
  state: SubmittedRequestState;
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
    ...(typeof line.error === "string" && line.error !== ""
      ? { error: line.error }
      : {}),
    ...(made === "eventId" && "popupsConfirmed" in line
      ? { popupsConfirmed: line.popupsConfirmed }
      : {}),
    ...(made === "eventId" && "eventId" in line
      ? { eventId: line.eventId }
      : made === "runId" && "runId" in line
        ? { runId: line.runId }
        : {}),
  };

/** Life's outcome as his card and app show it: its state and Life's words for it; when seen, `paid` (the card's amount, which the look matched exactly, and `seenAt`, when Life saw it); null when Life looked for nothing. */
export function doneSeenShownOf(l?: DoneSeen, needs?: readonly RequestNeed[]) {
  if (!l) {
    return null;
  }
  if (accessOf(needs)) {
    const asked =
      typeof l.error === "string" && l.error !== ""
        ? `Life could not show this on your computer: ${l.error}`
        : computerHandoffShownLine();
    return {
      line:
        l.state === "seen"
          ? "Done: Life sees every step on your computer"
          : asked,
      state: l.state,
    };
  }
  if (browserNeedOf(needs)?.mode === "captcha") {
    return { line: "CAPTCHA solved", state: l.state };
  }
  if (l.state === "maybe") {
    return { line: maybeLineOf(l), state: l.state };
  }
  const notFound =
    typeof l.error === "string" && l.error !== ""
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
  const day =
    typeof paid === "string" && paid !== ""
      ? when(isDay(paid) ? paid : wall(paid).day).date
      : undefined;
  const at =
    typeof paid === "string" && paid !== "" && !isDay(paid)
      ? `, ${time(paid)}`
      : "";
  return `Is it your transfer${typeof l.payee === "string" && l.payee !== "" ? ` to ${l.payee}` : ""}${typeof day === "string" && day !== "" ? ` on ${day}${at}` : ""}? Tap I've paid`;
}

/** How Life sees `d`'s step done now: `payment` while payments are on and its code asks no other amount than its own (amendment 1: a card with no channel to look in is `tap`), `access` while the permissions helper is there to check the Mac, else `tap`. */
export const doneSeenByOf = (
  d: Pick<SubmittedRequestForOwner, "doneSeenBy" | "needs">
): (typeof DONE_SEEN_BY)[number] => {
  if (
    d.doneSeenBy === "payment" &&
    payments() &&
    amountOf(d.needs) !== undefined &&
    !isQrAskingOtherOf(d.needs)
  ) {
    return "payment";
  }
  if (
    d.doneSeenBy === "access" &&
    permissionsHelperPath() !== undefined &&
    accessOf(d.needs) !== undefined
  ) {
    return "access";
  }
  return "tap";
};
