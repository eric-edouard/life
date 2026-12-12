import type { z } from "zod";
import { clock, MIN } from "../../core/clock";
import { newId } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { oneAtATimePer } from "../../core/lock";
import { refusalOfWords } from "../../core/refused";
import { refuseOutwardInCopy } from "../../core/replay";
import type { Cursor, StoredDraft } from "../asks/draft";
import { bubblesOf, cursorAt, latestCursorOf } from "../asks/draft";
import { chatKeyOf, ownIdsOf } from "./draft-contest";
import type { sendDraft } from "./draft-send";
import type { Freshen, OnStep } from "./draft-send-parts";
import { sendLimitMs } from "./draft-send-parts";
import { TYPED_DEADLINE_MS } from "./request-submission";
import type {
  Answered,
  SendFailed,
  Sent,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import {
  answerRevisionOf,
  askedCopyOf,
  DECISIONS,
  DECISIONS_VERSION,
  isOwnerComposedMessage,
  SendStarted,
  SubmittedRequestEvent,
  sentIdsOf,
} from "./submitted-request-events";

// The send of a decision's draft on his answer (`answerSubmittedRequest`, which hands it `sendDraft`, the one send): once, with
// every check of its own, one `sent` or `send-failed` line. Nothing sends twice: only a `not sent:` (nothing went) opens
// the card again (`submitted-request-state.ts`); one that sent anything, or may have, stays answered. One send per chat:
// a send into a chat another send runs into waits its turn (`queued`), then writes `send-started` and goes. Draft bubbles
// stopped after some went leave the card answered and, when the rest surely did not go, ask its remainder card.

type Send = NonNullable<SubmittedRequestForOwner["send"]>;

/** An act with no outcome this long past its own limit never ended (a crash): the reads before it and the line's write. */
export const ACT_GRACE = MIN;
/** Why a send waiting its turn in its chat went nowhere: the send ahead passed its own limit, or its turn never came. */
export const TURN_NEVER_CAME = "another send into this chat didn't end";
/** How often a send waiting its turn says so (`queued`): his phone's call never goes quiet. */
const QUEUED_EVERY_MS = 10_000;

/** The second a message blocked a send in (`SendFailed.wrote`), with what was read in it: seen. A line before 9 Dec 2026 names none, so every message of that second counts. */
const blockedAtOf = (l?: SendFailed): Cursor[] =>
  l?.wrote
    ? [
        {
          at: l.wrote.at,
          id: l.wrote.id ?? null,
          sameSecond: l.wrote.sameSecond ?? [],
        },
      ]
    : [];

/**
 * Where "someone wrote since" counts from: the latest (`latestCursorOf`) of the card's own cursor (a copy's `since`,
 * his typed card's `seenUpTo`, else its ask) and each second a message blocked its send in. Never a `not sent:` line's
 * own instant: a message archived after the block but written before it still counts.
 */
export const sinceOf = (
  d: Pick<
    SubmittedRequestForOwner,
    "at" | "notSent" | "seenUpTo" | "since" | "voided"
  >
) =>
  latestCursorOf([
    d.since ?? d.seenUpTo ?? cursorAt(d.at),
    ...blockedAtOf(d.notSent),
    ...(d.voided ?? []).flatMap((v) => blockedAtOf(v.notSent)),
  ]);

/** Whether nothing went (`not sent:`): his answer is voided and the card open again; once it went, or may have, it stays answered. */
export const isNothingSentOf = (l: Send): l is SendFailed =>
  l.kind === "send-failed" && refusalOfWords(l.error) === "not_sent";

/** Card `id`'s send line once its send never ended (a crash): it may have gone, so nothing is sent twice. */
export const sendNeverEndedOf = (id: string, at: string): Send => ({
  at,
  error:
    "may have gone: a send started and never ended: read the chat before asking again",
  id,
  kind: "send-failed",
  schemaVersion: DECISIONS_VERSION,
});

/** Each chat's sends in turn, by `chatKeyOf` (in this process: the CLI never sends). */
const inChat = oneAtATimePer();
/** Each chat's running send: when it ends at the latest (its `send-started`, `sendLimitMs`, `ACT_GRACE`). */
const running = new Map<string, number>();

interface SendOptions {
  deliver: typeof sendDraft;
  /** Host's catch-up of the archive before each bubble after the first (`Freshen`). */
  freshen?: Freshen;
  onStep?: OnStep;
  /** Every card, his typed ones too, read when its turn comes: whose sends are his own (`ownIdsOf`). */
  readCards?: () => readonly SubmittedRequestForOwner[];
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
    schemaVersion: DECISIONS_VERSION,
    ...outcome,
  } as Send;
  appendJsonl(DECISIONS, SubmittedRequestEvent, [
    sent,
    ...remainderLinesOf(d, sent),
  ]);
  return sent;
}

/**
 * The remainder card of `d`, whose bubbles stopped (`line.stopped`) when the next surely did not go (its sent ids kept
 * on `line`): a copy of `d` holding only the unsent bubbles (`text` when one is left; files, reply and mentions went
 * with bubble 0), its asker, options and `origin`, `remainderOf` `d`, asked at the stop and counted from its stopping
 * second (`sinceOf` with `line`), its deadline an hour past the stop at least (a typed card's exactly), delivered
 * silent (his own answer stopped it). None otherwise.
 */
function remainderLinesOf(
  d: Omit<SubmittedRequestForOwner, "state">,
  line: Send
) {
  const { draft } = d;
  if (!(line.kind === "send-failed" && line.stopped && line.eventId && draft)) {
    return [];
  }
  const { sent } = line.stopped;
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
      draft:
        rest.length > 1
          ? {
              ...kept,
              bubbles: rest,
              ...(translations ? { translations } : {}),
            }
          : {
              ...kept,
              text: rest[0],
              ...(translations ? { translation: translations[0] } : {}),
            },
      id,
      kind: "asked",
      remainderOf: d.id,
      schemaVersion: DECISIONS_VERSION,
      since: sinceOf({ ...d, notSent: line }),
    }),
    {
      at: line.at,
      id,
      kind: "delivered",
      rules: ["remainder"],
      schemaVersion: DECISIONS_VERSION,
      silent: true,
      verdict: "deliver",
    } as const,
  ];
}

/** A card his answer sends: its `answered` line written, its stored draft the one his answer's version named. */
export type AnsweredSend = Omit<SubmittedRequestForOwner, "state"> & {
  answer: Answered;
  draft: StoredDraft;
};

/** Card `d`'s send, its turn come: `send-started`, then the send and its outcome line. */
async function sendInTurn(
  d: AnsweredSend,
  key: string,
  { deliver, freshen, onStep, readCards = () => [] }: SendOptions
) {
  // Read before `send-started`: a throw here (a busy chat database, an unreadable secret) hands nothing off, so `not sent:`.
  let since: Cursor;
  let ownIds: ReturnType<typeof ownIdsOf>;
  try {
    since = sinceOf(d);
    ownIds = ownIdsOf(readCards(), d, since);
  } catch (e) {
    return appendOutcome(d, {
      error: `not sent: ${(e as Error).message}`,
      kind: "send-failed",
    });
  }
  const started: z.infer<typeof SendStarted> = {
    at: clock().toISOString(),
    id: d.id,
    kind: "send-started",
    schemaVersion: DECISIONS_VERSION,
  };
  appendJsonl(DECISIONS, SendStarted, [started]);
  running.set(key, Date.parse(started.at) + sendLimitMs(d.draft) + ACT_GRACE);
  try {
    const rev = answerRevisionOf(d);
    const outcome = await deliver(d.draft, rev > 0 ? `${d.id}.v${rev}` : d.id, {
      freshen,
      ...(isOwnerComposedMessage(d) ? { isTyped: true } : {}),
      onStep,
      ownIds,
      since,
    }).then(
      (ids) => ({ ...sentIdsOf(ids), kind: "sent" as const }),
      (
        e: Error & {
          canRetry?: false;
          sentIds?: string[];
          stopped?: SendFailed["stopped"];
          wrote?: SendFailed["wrote"];
        }
      ) => ({
        error: e.message,
        kind: "send-failed" as const,
        ...(e.canRetry === false ? { canRetry: false as const } : {}),
        ...(e.sentIds?.length ? sentIdsOf(e.sentIds) : {}),
        ...(e.stopped ? { stopped: e.stopped } : {}),
        ...(e.wrote ? { wrote: e.wrote } : {}),
      })
    );
    return appendOutcome(d, outcome);
  } finally {
    running.delete(key);
  }
}

/** Resolves true once `p` settles, false after `ms`. */
const settledWithin = (p: Promise<unknown>, ms: number) => {
  let timer: Timer | undefined;
  return Promise.race([
    p.then(
      () => true,
      () => true
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * Sends the answered card `d`'s draft once (`deliver`: `sendDraft`) and appends its outcome line. Its send id is the
 * card's id, `<id>.v<n>` for his n-th answer after one was voided (a network dedupes a repeated id: Matrix gives back
 * the event his Undo deleted, #2282). One send per chat: behind another send into its chat it waits its turn, saying
 * `queued` every 10 s, so its checks read that send's outcome; once that send passes its own limit, it writes
 * `not sent:` and sends nothing.
 */
export async function sendOnAnswer(d: AnsweredSend, options: SendOptions) {
  refuseOutwardInCopy("a card's send");
  const key = chatKeyOf(d) ?? d.id;
  let hasStarted = false;
  let isLate = false;
  const turn = inChat(key, () => {
    if (isLate) {
      return Promise.resolve(undefined);
    }
    hasStarted = true;
    return sendInTurn(d, key, options);
  });
  if (!hasStarted && running.has(key)) {
    options.onStep?.("queued");
    // biome-ignore lint/performance/noAwaitInLoops: one wait of 10 s at a time, until its turn or the send ahead's limit
    while (!((await settledWithin(turn, QUEUED_EVERY_MS)) || hasStarted)) {
      const end = running.get(key);
      if (end !== undefined && clock().getTime() > end) {
        isLate = true;
        return appendOutcome(d, {
          error: `not sent: ${TURN_NEVER_CAME}`,
          kind: "send-failed",
        });
      }
      options.onStep?.("queued");
    }
  }
  return (await turn) as Send;
}
