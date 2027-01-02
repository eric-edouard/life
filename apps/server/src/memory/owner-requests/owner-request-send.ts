import { isDeepStrictEqual } from "node:util";

import type { z } from "zod";

import { abortableWait, clock, MIN } from "../../core/clock";
import { newId } from "../../core/hash";
import { checkHostTakeover } from "../../core/host-lease";
import { appendJsonl } from "../../core/jsonl";
import { oneAtATimePer } from "../../core/lock";
import { cardMoved, notSent, Refused } from "../../core/refused";
import { refuseOutwardInCopy } from "../../core/replay";
import { thrownErrorOf } from "../../core/thrown-error";
import type { Cursor, SentFrom, StoredDraft } from "../asks/draft";
import {
  bubblesOf,
  cursorAt,
  isChatCheckedOf,
  latestCursorOf,
} from "../asks/draft";
import { readBrokenReviewFile } from "../asks/review-files";
import { chatKeyOf, handedIds, ownIdsOf } from "./draft-contest";
import type { sendDraft } from "./draft-send";
import type { Freshen, OnStep } from "./draft-send-parts";
import { sendLimitMs } from "./draft-send-parts";
import { draftVersionOf, STALE_WORDS } from "./owner-request-version";
import {
  inOwnerRequestsTurn,
  OWNER_REQUESTS_BUSY,
} from "./owner-requests-lock";
import { TYPED_DEADLINE_MS } from "./request-submission";
import type { HeldNow } from "./send-outcome";
import { ACT_GRACE, TURN_NEVER_CAME } from "./send-outcome";
import type {
  Answered,
  Sent,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import {
  answerRevisionOf,
  askedCopyOf,
  isOwnerComposedMessage,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SendFailed,
  SendStarted,
  SubmittedRequestEvent,
  sentIdsOf,
} from "./submitted-request-events";
import { readAll, sinceOf } from "./submitted-request-state";

// The send of a request's draft on his answer (`answerSubmittedRequest`, which hands it `sendDraft`, the one send): once, with
// every check of its own, one `sent` or `send-failed` line. Nothing sends twice: only a `not sent:` (nothing went) opens
// the card again (`submitted-request-state.ts`); one that sent anything, or may have, stays answered. One send per chat:
// a send into a chat another send runs into waits its turn (`queued`), then writes `send-started` and goes. Draft bubbles
// stopped after some went leave the card answered and, when the rest surely did not go, ask its remainder card.

type Send = NonNullable<SubmittedRequestForOwner["send"]>;

/** How often a send waiting its turn says so (`queued`): his phone's call never goes quiet. */
const QUEUED_EVERY_MS = 10_000;

/** Each chat's sends in turn, by `chatKeyOf` (in this process: the CLI never sends). */
const inChat = oneAtATimePer();
/** Each chat's running send: when it ends at the latest (its `send-started`, `sendLimitMs`, `ACT_GRACE`). */
const running = new Map<string, number>();

/**
 * How long a send keeps its chat's turn once the network took its last message: a bridge handles a chat's messages one
 * at a time and leaves a slow one to finish on its own after 5 minutes (mautrix's `EventHandlingTimeoutTicks`), so one
 * sent sooner would wait there past its own confirmation and read `may have gone`.
 */
const TURN_AFTER_HANDED_MS = 5.5 * MIN;

interface SendOptions {
  deliver: typeof sendDraft;
  /** Host's catch-up of the archive before each bubble after the first (`Freshen`). */
  freshen?: Freshen;
  /** Asked as its turn comes, just before `send-started`: a reason ends it `not sent:`, the card open for his Send. */
  heldNow?: HeldNow;
  onStep?: OnStep;
  /** Every card, his typed ones too, read when its turn comes: whose sends are his own (`ownIdsOf`). */
  readCards?: () => readonly SubmittedRequestForOwner[];
  /** Approval instant of a firing scheduled send: forces chat-check counted from approval (`isChatCheckedOf`). */
  scheduledAt?: string;
  /** Where his paired phone sent it from; none for any other client (`isChatCheckedOf`). */
  sentFrom?: SentFrom;
}

/** Appends card `d`'s send outcome line and, in the same append, its remainder card when its bubbles stopped after some went and the rest surely did not (`remainderLinesOf`). */
function appendOutcome(
  d: Omit<SubmittedRequestForOwner, "state">,
  outcome:
    | Omit<z.infer<typeof Sent>, "at" | "id" | "schemaVersion">
    | Omit<SendFailed, "at" | "id" | "schemaVersion">
) {
  const sent = {
    at: clock().toISOString(),
    id: d.id,
    schemaVersion: OWNER_REQUESTS_VERSION,
    ...outcome,
  } as Send;
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    sent,
    ...remainderLinesOf(d, sent),
  ]);
  return sent;
}

/** `draft` with its bubbles past the first `sent` alone: files, reply and mentions went with bubble 0. */
function unsentOf(draft: StoredDraft, sent: number): StoredDraft {
  const rest = bubblesOf(draft).slice(sent);
  const translations = draft.translations?.slice(sent);
  const {
    bubbles: _b,
    files: _f,
    mentions: _m,
    onMessage: _o,
    quoted: _q,
    text: _t,
    translation: _tr,
    translations: _trs,
    ...kept
  } = draft;
  return rest.length > 1
    ? { ...kept, bubbles: rest, ...(translations ? { translations } : {}) }
    : {
        ...kept,
        text: rest[0],
        ...(translations ? { translation: translations[0] } : {}),
      };
}

/**
 * The remainder card of `d`, whose bubbles stopped (`line.stopped`) when the next surely did not go (its sent ids kept
 * on `line`): a copy of `d` holding only the unsent bubbles (`text` when one is left; files, reply and mentions went
 * with bubble 0), its asker, options and `origin`, `remainderOf` `d`, asked at the stop and counted from its stopping
 * second (`sinceOf` with `line`), its deadline an hour past the stop at least (a typed card's exactly), delivered
 * silent (his own answer stopped it). Bubbles he wrote stay his: its draft is Life's words, then his edit of it, at the
 * time he made it. None otherwise.
 */
function remainderLinesOf(
  d: Omit<SubmittedRequestForOwner, "state">,
  line: Send
) {
  const { agentDraft, bubblesByOwner, draft, handEditedAt } = d;
  if (
    !(
      line.kind === "send-failed" &&
      line.stopped &&
      typeof line.eventId === "string" &&
      line.eventId !== "" &&
      draft
    )
  ) {
    return [];
  }
  const { sent } = line.stopped;
  const rest = unsentOf(draft, sent);
  const his = (bubblesByOwner ?? []).flatMap((i) =>
    i < sent ? [] : [i - sent]
  );
  const isHis =
    his.length > 0 && agentDraft !== undefined && handEditedAt !== undefined;
  const id = newId("dec");
  const earliest = Date.parse(line.at) + TYPED_DEADLINE_MS;
  const deadline = isOwnerComposedMessage(d)
    ? earliest
    : Math.max(Date.parse(d.deadline), earliest);
  return [
    SubmittedRequestEvent.parse({
      ...askedCopyOf(d),
      at: line.at,
      deadline: new Date(deadline).toISOString(),
      draft: isHis ? unsentOf(agentDraft, sent) : rest,
      id,
      kind: "asked",
      remainderOf: d.id,
      schemaVersion: OWNER_REQUESTS_VERSION,
      since: sinceOf({ ...d, notSent: line }),
    }),
    ...(isHis
      ? [
          SubmittedRequestEvent.parse({
            at: handEditedAt,
            bubblesByOwner: his,
            draft: rest,
            id,
            kind: "draft-edited",
            schemaVersion: OWNER_REQUESTS_VERSION,
          }),
        ]
      : []),
    SubmittedRequestEvent.parse({
      at: line.at,
      id,
      kind: "delivered",
      rules: ["remainder"],
      schemaVersion: OWNER_REQUESTS_VERSION,
      silent: true,
      verdict: "deliver",
    }),
  ];
}

/** A card his answer sends: its `answered` line written, its stored draft the one his answer's version named. */
export type AnsweredSend = Omit<SubmittedRequestForOwner, "state"> & {
  answer: Answered;
  draft: StoredDraft;
};

/** Why a send went nowhere: his draft changed after his answer named it (`Answered.draftVersion`). */
export const DRAFT_CHANGED = "the draft changed";
/** Card `d` as stored now when the very answer its send carries still stands (the same line, after as many voided answers), its send not begun; undefined otherwise. */
const standingOf = (d: AnsweredSend) => {
  const stored = readAll().get(d.id);
  return stored?.answer &&
    isDeepStrictEqual(stored.answer, d.answer) &&
    answerRevisionOf(stored) === answerRevisionOf(d) &&
    !stored.sendStarted
    ? stored
    : undefined;
};

/** The answer a send carried no longer stands (his Undo, a newer answer): refused, nothing written, nothing sent. */
const answerGone = () => cardMoved(STALE_WORDS);

/** A pre-send failure's `not sent:` outcome, written only while the answer it carried still stands (in the owner-requests turn); else refused and nothing written. */
const notSentOutcomeIfStanding = (
  d: AnsweredSend,
  outcome: Omit<SendFailed, "at" | "id" | "schemaVersion">
) =>
  inOwnerRequestsTurn(() => {
    if (!standingOf(d)) {
      throw answerGone();
    }
    return appendOutcome(d, outcome);
  });

const notSentIfStanding = (d: AnsweredSend, why: string) =>
  notSentOutcomeIfStanding(d, {
    error: `not sent: ${why}`,
    kind: "send-failed",
  });

/**
 * Card `d`'s send, its turn come: in the owner-requests turn, the stored card read again: its standing answer must be
 * the one this send carries and its stored draft the one that answer named (`draftVersion`), else `not sent: the draft
 * changed` (its answer standing) or refused `card_moved` with nothing written (its answer gone); then `send-started`,
 * and the stored draft goes, never the copy read at the answer. `onAllHanded` is called once the
 * network took its last message: only the confirmation is left to wait for.
 */
async function sendInTurn(
  d: AnsweredSend,
  key: string,
  {
    deliver,
    freshen,
    heldNow,
    onStep,
    readCards = () => [],
    scheduledAt,
    sentFrom,
  }: SendOptions,
  onAllHanded: () => void
) {
  // Read before `send-started`: a throw here (a busy chat database, an unreadable secret) hands nothing off, so `not sent:`.
  let since: Cursor;
  let ownIds: ReturnType<typeof ownIdsOf>;
  try {
    since =
      scheduledAt === undefined
        ? sinceOf(d)
        : latestCursorOf([sinceOf(d), cursorAt(scheduledAt)]);
    ownIds = ownIdsOf(readCards(), d, since);
  } catch (e) {
    return await notSentIfStanding(d, thrownErrorOf(e).message);
  }
  if (d.reviewFiles !== undefined && d.reviewFiles.length > 0) {
    const required = d.reviewFiles.filter(
      (f) => f.optionId === undefined || d.answer.options.includes(f.optionId)
    );
    const broken = await readBrokenReviewFile(required);
    if (broken !== undefined) {
      return await notSentIfStanding(
        d,
        `required proof "${broken.name}" is unavailable or changed since this request was prepared`
      );
    }
  }
  const checked = await inOwnerRequestsTurn(() => {
    const stored = standingOf(d);
    if (!stored) {
      throw answerGone();
    }
    const named = d.answer.draftVersion ?? draftVersionOf(d.draft);
    const hold =
      !stored.draft || draftVersionOf(stored.draft) !== named
        ? DRAFT_CHANGED
        : checkHostTakeover().stopped
          ? "Another computer took over Life."
          : heldNow?.();
    if (!stored.draft || hold !== undefined) {
      return {
        ended: appendOutcome(d, {
          error: `not sent: ${hold}`,
          kind: "send-failed",
        }),
      };
    }
    return { draft: stored.draft, stored };
  }).catch((e: unknown) => {
    if (e instanceof Error && e.message.endsWith(OWNER_REQUESTS_BUSY)) {
      return { why: OWNER_REQUESTS_BUSY };
    }
    throw e;
  });
  if ("why" in checked) {
    return await notSentIfStanding(d, checked.why);
  }
  if ("ended" in checked) {
    return checked.ended;
  }
  let { draft, stored } = checked;
  const startedState = { value: false };
  running.set(key, clock().getTime() + sendLimitMs(draft) + ACT_GRACE);
  try {
    const rev = answerRevisionOf(d);
    const storedBubbles = bubblesOf(draft);
    const emittedBodies: (string | null | undefined)[] = [];
    const sentBodiesField = () => {
      const differs = emittedBodies.some(
        (b, i) => typeof b === "string" && b !== storedBubbles[i]
      );
      return differs
        ? {
            sentBodies: Array.from(
              { length: emittedBodies.length },
              (_, i) => emittedBodies[i] ?? null
            ),
          }
        : {};
    };
    const beforeHandOff = async () => {
      const begun = await inOwnerRequestsTurn(() => {
        const latest = standingOf(d);
        if (!latest) {
          throw answerGone();
        }
        const named = d.answer.draftVersion ?? draftVersionOf(d.draft);
        const hold =
          !latest.draft || draftVersionOf(latest.draft) !== named
            ? DRAFT_CHANGED
            : checkHostTakeover().stopped
              ? "Another computer took over Life."
              : heldNow?.();
        if (!latest.draft || hold !== undefined) {
          throw notSent(hold ?? DRAFT_CHANGED);
        }
        const started: z.infer<typeof SendStarted> = {
          at: clock().toISOString(),
          id: d.id,
          kind: "send-started",
          schemaVersion: OWNER_REQUESTS_VERSION,
        };
        appendJsonl(OWNER_REQUESTS, SendStarted, [started]);
        return { draft: latest.draft, started, stored: latest };
      }).catch((e: unknown) => {
        if (e instanceof Error && e.message.endsWith(OWNER_REQUESTS_BUSY)) {
          throw notSent(OWNER_REQUESTS_BUSY);
        }
        throw e;
      });
      startedState.value = true;
      draft = begun.draft;
      stored = begun.stored;
      running.set(
        key,
        Date.parse(begun.started.at) + sendLimitMs(begun.draft) + ACT_GRACE
      );
    };
    const outcome = await deliver(draft, rev > 0 ? `${d.id}.v${rev}` : d.id, {
      beforeHandOff,
      ...((stored.bubblesByOwner?.length ?? 0) > 0
        ? { bubblesByOwner: stored.bubblesByOwner }
        : {}),
      freshen,
      isChatChecked: isChatCheckedOf(
        { ...stored, draft },
        {
          isScheduled: scheduledAt !== undefined,
          isTyped: isOwnerComposedMessage(d),
          sentFrom,
        }
      ),
      ...(isOwnerComposedMessage(d) ? { isTyped: true } : {}),
      onAllHanded: (ids) => {
        handedIds.set(d.id, ids);
        onAllHanded();
      },
      onBody: (i, body) => {
        emittedBodies[i] = body;
      },
      onStep,
      ownIds,
      since,
    }).then(
      (ids) => ({
        ...sentIdsOf(ids),
        ...sentBodiesField(),
        kind: "sent" as const,
      }),
      (e: unknown) => {
        if (
          !startedState.value &&
          (!(e instanceof Refused) || e.kind === "card_moved")
        ) {
          throw e;
        }
        const fields = typeof e === "object" && e !== null ? e : {};
        const sentIds =
          "sentIds" in fields && Array.isArray(fields.sentIds)
            ? fields.sentIds.filter(
                (id): id is string => typeof id === "string"
              )
            : [];
        const stopped =
          "stopped" in fields
            ? SendFailed.shape.stopped.safeParse(fields.stopped).data
            : undefined;
        const wrote =
          "wrote" in fields
            ? SendFailed.shape.wrote.safeParse(fields.wrote).data
            : undefined;
        const reason =
          e instanceof Refused &&
          e.kind === "not_sent" &&
          e.canRetry !== false &&
          !stopped &&
          sentIds.length === 0
            ? e.reason
            : undefined;
        return {
          error: e instanceof Error ? e.message : String(e),
          kind: "send-failed" as const,
          ...("canRetry" in fields && fields.canRetry === false
            ? { canRetry: false as const }
            : {}),
          ...(reason === "messages_automation" && draft.channel === "imessage"
            ? { automationTarget: "messages" as const }
            : {}),
          ...(reason === "mail_automation" && draft.channel === "mail"
            ? { automationTarget: "mail" as const }
            : {}),
          ...(reason === "google_sign_in" &&
          draft.from !== undefined &&
          draft.from !== ""
            ? { googleAddress: draft.from }
            : {}),
          ...(sentIds.length > 0 ? sentIdsOf(sentIds) : {}),
          ...(sentIds.length > 0 ? sentBodiesField() : {}),
          ...(stopped ? { stopped } : {}),
          ...(wrote ? { wrote } : {}),
        };
      }
    );
    if (!startedState.value && outcome.kind === "send-failed") {
      return await notSentOutcomeIfStanding(d, outcome);
    }
    // The card as stored at its turn, with the draft that went: a remainder copies those words, never the answer's read.
    return appendOutcome({ ...stored, draft }, outcome);
  } finally {
    handedIds.delete(d.id);
  }
}

/** Resolves true once `p` settles, false after `ms`. */
const settledWithin = (p: Promise<unknown>, ms: number) => {
  const ac = new AbortController();
  return Promise.race([
    p.then(
      () => true,
      () => true
    ),
    abortableWait(ms, ac.signal).then(() => false),
  ]).finally(() => ac.abort());
};

/**
 * Sends the answered card `d`'s draft once (`deliver`: `sendDraft`) and appends its outcome line. Its send id is the
 * card's id, `<id>.v<n>` for his n-th answer after one was voided (a network dedupes a repeated id: Matrix gives back
 * the event his Undo deleted, #2282). One send per chat: behind another send into its chat it waits its turn, saying
 * `queued` every 10 s, so its checks read that send's outcome, or, behind one the network took but hasn't confirmed
 * (`TURN_AFTER_HANDED_MS`), its messages' ids; once that send passes its own limit, it writes
 * `not sent:` and sends nothing.
 */
export async function sendOnAnswer(d: AnsweredSend, options: SendOptions) {
  refuseOutwardInCopy("a card's send");
  const key = chatKeyOf(d) ?? d.id;
  const state = { hasStarted: false, isLate: false };
  let sending: ReturnType<typeof sendInTurn> | undefined;
  const turn = inChat(key, async () => {
    if (state.isLate) {
      return;
    }
    state.hasStarted = true;
    const { promise: allHanded, resolve } = Promise.withResolvers<void>();
    const send = sendInTurn(d, key, options, resolve);
    sending = send;
    try {
      await Promise.race([
        send,
        allHanded.then(() => settledWithin(send, TURN_AFTER_HANDED_MS)),
      ]);
    } finally {
      running.delete(key);
    }
  });
  const isStarted = () => state.hasStarted;
  if (!isStarted() && running.has(key)) {
    options.onStep?.("queued");
    while (!((await settledWithin(turn, QUEUED_EVERY_MS)) || isStarted())) {
      const end = running.get(key);
      if (end !== undefined && clock().getTime() > end) {
        state.isLate = true;
        return await notSentIfStanding(d, TURN_NEVER_CAME);
      }
      options.onStep?.("queued");
    }
  }
  await turn;
  const result = await sending;
  if (!result) {
    throw new Error("send did not produce an outcome");
  }
  return result;
}
