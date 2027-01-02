import { z } from "zod";

import { clock } from "../core/clock";
import { ownerRequestsHearingOf } from "../memory/owner-requests/draft-contest";
import {
  lapsedAtOf,
  lapsedBetween,
  settledAtOf,
  settledBetween,
  slipRefOf,
} from "../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../memory/owner-requests/submitted-request-events";
import {
  Answered,
  answerRevisionOf,
  eventIdsOf,
  sentIdsOf,
} from "../memory/owner-requests/submitted-request-events";
import { isPaidRequestOf } from "../memory/owner-requests/submitted-request-state";
import { decode, encode } from "../memory/store/page-cursor";
import { briefText } from "../models/prompt-parts";

/** How often an agent should poll when nothing is waiting. */
export const NEXT_POLL_MS = 30_000;
export type EventPollErrorKind = "invalid_params" | "not_found";

/** Domain refusal from event polling, mapped to MCP `ProtocolError` at the HTTP/MCP boundary. */
export class EventPollError extends Error {
  readonly kind: EventPollErrorKind;
  readonly data?: Record<string, unknown>;

  constructor(
    kind: EventPollErrorKind,
    message: string,
    data?: Record<string, unknown>
  ) {
    super(message);
    this.name = "EventPollError";
    this.kind = kind;
    this.data = data;
  }
}

/** A request the caller submitted got his answer, lapsed unanswered at its deadline, or was withdrawn because he answered in its draft's chat himself: the follow-through to its asker. */
export const OWNER_REQUEST_ANSWERED = "requestForOwner.answered";
export const OWNER_REQUEST_LAPSED = "requestForOwner.lapsed";
export const OWNER_REQUEST_WITHDRAWN = "requestForOwner.withdrawn";
/** His "Change something…" on a draft card the caller asked: his words, to redo it as a card that `revises` it. */
export const OWNER_REQUEST_REVISION_ASKED = "requestForOwner.revision_asked";
/** The owner's own words on a draft card the caller asked (`draft-edited`), on the same card: the caller's card, never another's. */
export const OWNER_REQUEST_DRAFT_EDITED = "requestForOwner.draft_edited";
/** The request events heard by the card's own asker alone: a merged card's asker never hears them. */
export const OWN_ASKER_EVENTS: readonly string[] = [
  OWNER_REQUEST_REVISION_ASKED,
  OWNER_REQUEST_DRAFT_EDITED,
];

/**
 * The cards of request event `name` in [`from`, `to`), each with its instant: his change asked (a revision), his own
 * words on its draft (his newest hand edit), a lapse
 * (`lapsedBetween`: past its deadline it is still his, its lapse its asker's alone, heard even once he answered, so told
 * with no answer of his), or a settling (`settledBetween`).
 */
function requestsOfEventIn(
  name: string,
  all: SubmittedRequestForOwner[],
  from: Date,
  to: Date
): { at: string; d: SubmittedRequestForOwner }[] {
  if (
    name === OWNER_REQUEST_REVISION_ASKED ||
    name === OWNER_REQUEST_DRAFT_EDITED
  ) {
    return all.flatMap((d) => {
      const at =
        name === OWNER_REQUEST_DRAFT_EDITED ? d.handEditedAt : d.revision?.at;
      return typeof at === "string" &&
        at !== "" &&
        Date.parse(at) >= +from &&
        Date.parse(at) < +to
        ? [{ at, d }]
        : [];
    });
  }
  if (name === OWNER_REQUEST_LAPSED) {
    return lapsedBetween(all, from, to).map((d) => {
      // Told as it stood at its deadline: none of what his later answer did.
      const lapsed = {
        ...d,
        added: undefined,
        answer: undefined,
        doneSeen: undefined,
        end: undefined,
        ran: undefined,
        send: undefined,
        state: "lapsed" as const,
        withdrawn: undefined,
      };
      return { at: lapsedAtOf(d) ?? d.deadline, d: lapsed };
    });
  }
  return settledBetween(all, from, to).map((d) => ({
    at: d.answer?.at ?? settledAtOf(d) ?? d.deadline,
    d,
  }));
}

/** Each request event: the state it reports and what it tells its asker. */
export const OWNER_REQUEST_EVENT_OF: Record<
  string,
  { about: string; states: readonly SubmittedRequestForOwner["state"][] }
> = {
  [OWNER_REQUEST_ANSWERED]: {
    about:
      "A request you asked (`submit_request_for_owner`) settled. An answer includes the options, any words and how it was given. With `doneSeen` alone, Life saw the step completed.",
    // A card Life saw done with no answer of his is told as answered: `doneSeen`, no `answer`.
    states: ["answered", "seen"],
  },
  [OWNER_REQUEST_LAPSED]: {
    about:
      "A request you asked lapsed unanswered at its deadline: take your `onSilence` option now. It stays his to answer until its asker's newer card that reached him, on its matter, step or chat, takes its place: his later answer comes as `requestForOwner.answered`.",
    states: ["lapsed"],
  },
  [OWNER_REQUEST_REVISION_ASKED]: {
    about: briefText("event-revision-asked.v3", [], { owner: "{{owner}}" }),
    // Still open: the card waits for its revision in its place.
    states: ["open"],
  },
  [OWNER_REQUEST_DRAFT_EDITED]: {
    about:
      "The owner put words of their own in the draft of a request you asked, by hand, on the same card (`id`): it stays open and stays theirs. Read the card again before anything else on its chat; never redraft over those words, and never withdraw it for them.",
    // Still open: his words stand on it until he answers.
    states: ["open"],
  },
  [OWNER_REQUEST_WITHDRAWN]: {
    about:
      "A request you asked with a draft was withdrawn for you (`why`): he answered in its chat himself, or another card took its place (`replacedBy`: the newer card he sent, or the holder's card that merged yours, whose answer you hear too): read the chat again, then finish or ask something new.",
    states: ["withdrawn"],
  },
};

/** The request events in the order a poll queues them: a lapse first, so a catch-up poll hands an agent its silence before his late answer. */
export const OWNER_REQUEST_EVENTS = [
  OWNER_REQUEST_LAPSED,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_REVISION_ASKED,
  OWNER_REQUEST_DRAFT_EDITED,
  OWNER_REQUEST_WITHDRAWN,
];

/** One draft's send, as its asker hears it. */
const SentShown = z.object({
  error: z.string().optional(),
  eventId: z.string().optional(),
  moreEventIds: z
    .array(z.string())
    .optional()
    .describe(
      "Its later parts' ids, in order, when its files went as several messages"
    ),
});

export const OwnerRequestEventPayload = z.object({
  added: z
    .object({ error: z.string().optional(), eventId: z.string().optional() })
    .optional()
    .describe(
      "Its event, written into his calendar on his pick of an `adds` option: the calendar event's id, or why not"
    ),
  answer: z
    .object({
      at: z.iso.datetime(),
      note: z.string().optional().describe("His words"),
      options: z.array(z.string()).describe("The selected option ids"),
      via: Answered.shape.via.describe(
        "auto means Life signed in automatically. standing means a scheduled send under a standing grant. Neither is a new answer from him."
      ),
    })
    .optional(),
  at: z.iso
    .datetime()
    .describe(
      "When he answered, the deadline it lapsed at, when he edited its draft, or when Life withdrew it or saw its step done"
    ),
  doneSeen: z
    .object({ eventId: z.string().optional(), state: z.literal("seen") })
    .optional()
    .describe(
      "Life saw its step done itself (`doneSeenBy`): a payment's with its event (`eventId`, `read_payments`), an access card's when every step is done on his Mac, a CAPTCHA card's once the page shows none (no `eventId`); with no `answer` when Life saw it before he said"
    ),
  end: z
    .object({ error: z.string().optional() })
    .optional()
    .describe(
      "Its step or matter, closed in Life on his pick of an `ends` option: why not, if it failed"
    ),
  id: z
    .string()
    .describe("The request's id, as `submit_request_for_owner` gave it"),
  onSilence: z
    .string()
    .nullable()
    .describe("The option you said you take if he doesn't answer"),
  question: z
    .string()
    .optional()
    .describe("The card's question: absent on the card that merged yours"),
  replacedBy: z
    .string()
    .optional()
    .describe(
      "Withdrawn because another request took its place: the newer one he sent, or the holder's that merged yours"
    ),
  revision: z
    .object({ at: z.iso.datetime(), words: z.string() })
    .optional()
    .describe("His words asking to change its draft, as data"),
  handOver: z.object({ attempt: z.string(), seller: z.string() }).optional(),
  purchase: z
    .object({
      seller: z.string(),
      item: z.string(),
      amount: z.number(),
      currency: z.string(),
      outcome: z.enum(["paid", "unknown", "bankCheck"]),
    })
    .optional(),
  ran: z
    .object({
      error: z.string().optional(),
      exitCode: z.number().int().optional(),
      lastLine: z.string().optional(),
      output: z.string().optional(),
      result: z.enum(["done", "failed", "nothing", "unknown"]),
    })
    .optional()
    .describe(
      "Its admin command, run on his approval: `done` (exit 0), `failed` (`lastLine`, `output`), `nothing` (it never started, `error` why) or `unknown`: no result yet, it may still be running or Life stopped"
    ),
  send: SentShown.optional().describe(
    "Its draft, sent on his answer: the event, or why not"
  ),
  slip: z
    .string()
    .optional()
    .describe(
      "A paid payment card's slip: the ref `fetch` opens for the images in his Photos that may be its bank's slip (`payment-slip:<id>`), to put on a draft to whoever asked for proof (`fetch(\"ask/payment\")`)"
    ),
  why: z
    .string()
    .optional()
    .describe("Why Life withdrew it: he answered in the chat himself"),
});

/** A draft's send as its asker hears it: the event, or why not. */
const sentShownOf = (s: NonNullable<SubmittedRequestForOwner["send"]>) =>
  s.kind === "sent" ? sentIdsOf(eventIdsOf(s)) : { error: s.error };

/** An admin command's end as its asker hears it: the stored line without its bookkeeping. */
const ranShownOf = ({
  error,
  exitCode,
  lastLine,
  output,
  result,
}: NonNullable<SubmittedRequestForOwner["ran"]>) => ({
  ...(error === undefined ? {} : { error }),
  ...(exitCode === undefined ? {} : { exitCode }),
  ...(lastLine === undefined ? {} : { lastLine }),
  ...(output === undefined ? {} : { output }),
  result,
});

/** What came of a settled request besides his answer: Life saw its step done (`doneSeen`), its end, its send. */
const outcomesOf = (
  d: SubmittedRequestForOwner
): Pick<
  z.infer<typeof OwnerRequestEventPayload>,
  | "added"
  | "doneSeen"
  | "end"
  | "ran"
  | "send"
  | "slip"
  | "purchase"
  | "handOver"
> => ({
  ...(isPaidRequestOf(d) ? { slip: slipRefOf(d.id) } : {}),
  ...(d.added
    ? {
        added:
          typeof d.added.error === "string" && d.added.error !== ""
            ? { error: d.added.error }
            : { eventId: d.added.eventId },
      }
    : {}),
  ...(d.doneSeen?.state === "seen"
    ? {
        doneSeen: {
          ...(typeof d.doneSeen.eventId === "string" &&
          d.doneSeen.eventId !== ""
            ? { eventId: d.doneSeen.eventId }
            : {}),
          state: "seen",
        },
      }
    : {}),
  ...(d.end
    ? {
        end:
          typeof d.end.error === "string" && d.end.error !== ""
            ? { error: d.end.error }
            : {},
      }
    : {}),
  ...(d.send ? { send: sentShownOf(d.send) } : {}),
  ...(d.answer?.purchase?.kind === "hand"
    ? {
        handOver: {
          attempt: d.answer.purchase.browser,
          seller: d.answer.purchase.seller,
        },
      }
    : {}),
  ...(d.answer?.purchase?.kind === "automatic"
    ? {
        purchase: {
          seller: d.answer.purchase.seller,
          item: d.answer.purchase.item,
          amount: d.answer.purchase.amount,
          currency: d.answer.purchase.currency,
          outcome: d.purchaseResult?.outcome ?? "unknown",
        },
      }
    : {}),
  ...(d.ran ? { ran: ranShownOf(d.ran) } : {}),
});

/** A request events cursor: the instant the next window starts at (`submit_request_for_owner` returns one at the asking instant). */
export const ownerRequestCursorOf = (at: Date) => encode({ at: at.getTime() });

/**
 * The agent service's internal event id for card `d`'s current answer (versioned behind the public `${d.id}.answered` event id
 * so undoing and re-answering before the next agent service tick delivers the new answer instead of colliding with an earlier
 * row). Revision 0 keeps `${d.id}.answered` for compatibility with existing rows.
 */
export const requestAnswerEventIdOf = (
  d: Pick<SubmittedRequestForOwner, "id" | "voided">
) => {
  const rev = answerRevisionOf(d);
  return rev === 0 ? `${d.id}.answered` : `${d.id}.answered#v${rev}`;
};

/**
 * The base (`${id}.answered`) and SQLite `GLOB` pattern (`${id}.answered#v*`) matching all answer delivery rows for
 * card `id` (`GLOB`, not `LIKE`, since `dec_` has `_`). Single source for all `.answered` event matching.
 */
export const requestAnswerEventMatchOf = (id: string) => ({
  base: `${id}.answered`,
  glob: `${id}.answered#v*`,
});

/**
 * The requests `agent` made, or that merged one it asked (`ownerRequestsHearingOf`), that got his answer (`requestForOwner.answered`), lapsed (`requestForOwner.lapsed`) or were withdrawn
 * because he answered in the chat (`requestForOwner.withdrawn`) since `cursor`
 * (none: from now), all of them: an agent has few, so one page. The new cursor is now, the window half-open, so an
 * answer recorded in the same instant comes on the next poll.
 */
export function pollOwnerRequestsFrom(
  name: string,
  cursor: string | null,
  agent: string | undefined,
  all: SubmittedRequestForOwner[],
  now = clock()
) {
  if (typeof agent !== "string" || agent === "") {
    throw new EventPollError(
      "invalid_params",
      "Only a paired agent waits for answers to its requests (`bun life pair <agent>`)"
    );
  }
  const from = new Date(
    decode(cursor ?? undefined, z.object({ at: z.int() }), {
      at: now.getTime(),
    }).at
  );
  const states: readonly SubmittedRequestForOwner["state"][] =
    OWNER_REQUEST_EVENT_OF[name]?.states ?? [];
  // Its own cards, and the cards that merged one of its own: their answer is its too.
  const isRevision = name === OWNER_REQUEST_REVISION_ASKED;
  const isEdit = name === OWNER_REQUEST_DRAFT_EDITED;
  const settled = requestsOfEventIn(name, all, from, now).filter(
    ({ d }) =>
      states.includes(d.state) &&
      // His change and his edit are for the card's own asker alone: a merged card's asker never hears the holder's words.
      (OWN_ASKER_EVENTS.includes(name)
        ? d.asker === agent
        : ownerRequestsHearingOf(d, all).some((c) => c.asker === agent))
  );
  return {
    cursor: ownerRequestCursorOf(now),
    events: settled.map(({ at, d }) => {
      const revision = isRevision ? d.revision : undefined;
      // A merged card's asker hears his answer, never the holder's words or its `onSilence`.
      const isOwn = d.asker === agent;
      return {
        data: {
          ...(d.answer
            ? {
                answer: {
                  at: d.answer.at,
                  ...(typeof d.answer.note === "string" && d.answer.note !== ""
                    ? { note: d.answer.note }
                    : {}),
                  options: d.answer.options,
                  via: d.answer.via,
                },
              }
            : {}),
          at,
          ...outcomesOf(d),
          id: d.id,
          onSilence: isOwn ? d.onSilence : null,
          question: isOwn ? d.question : undefined,
          ...(typeof d.withdrawn?.replacedBy === "string" &&
          d.withdrawn.replacedBy !== ""
            ? { replacedBy: d.withdrawn.replacedBy }
            : {}),
          ...(d.withdrawn ? { why: d.withdrawn.why } : {}),
          ...(revision ? { revision: { at, words: revision.words } } : {}),
        } satisfies z.infer<typeof OwnerRequestEventPayload>,
        // Each change he asks is its own event: he may ask again once one was not made.
        // Each edit too: he may edit again.
        eventId: revision
          ? `${d.id}.revision@${at}`
          : isEdit
            ? `${d.id}.draft_edited@${at}`
            : `${d.id}.${states[0]}`,
        name,
        timestamp: at,
      };
    }),
    hasMore: false,
    nextPollMs: NEXT_POLL_MS,
    resultType: "complete",
    truncated: false,
  };
}
