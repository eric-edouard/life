import { z } from "zod";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { notDone } from "../../core/refused";
import type { Cursor } from "../asks/draft";
import { isNewMessageDraft } from "../asks/draft";
import { draftStyleRefusalOf } from "../communication-styles/record-style-wants";
import {
  isAwaitingHisWord,
  matterOfSteps,
  openStepsOf,
} from "../matters/matter-steps";
import { readRequestRefsProblem, readsOnce } from "../reads/find-refs";
import { resolveDraft } from "./draft-ask";
import {
  contestOfAskIn,
  mergeWithdrawalsOf,
  revisionDeliveryOf,
  waitingOnOf,
  waitsOf,
} from "./draft-contest";
import { previewOrShown } from "./owner-request-preview";
import {
  endsProblemOf,
  outgoingProblemOf,
  pageHintOf,
  requestSubmissionProblemOf,
} from "./owner-request-problems";
import {
  Ask,
  draftPartsRefusalOf,
  Keep,
  Withdrawal,
} from "./request-submission";
import type {
  Delivered,
  SubmittedRequestDetails,
} from "./submitted-request-events";
import {
  DECISIONS,
  DECISIONS_VERSION,
  Kept,
  SubmittedRequestEvent,
  Withdrawn,
  withdrawnOf,
} from "./submitted-request-events";
import { isSendingOf } from "./submitted-request-state";
import {
  agentQuestionsNow,
  isOnMatter,
  readOpenSubmittedRequest,
  sentDraftsNow,
} from "./submitted-requests";

// A card's writes: his asker's new card (`submitOwnerRequest`: checked, its draft's chat resolved, its contest found, then
// written), its keep and withdrawal, and Life's withdrawal of the cards a deletion reaches. Reads are `submitted-requests.ts`.

/** Why Life withdraws a card whose step or words he deleted, as its asker reads it. */
const STEP_DELETED = "he deleted what it rests on";

/**
 * Withdraws the open cards a deletion reaches (`dependentsOf`: their step, or the words they rest on, are gone), by Life's
 * word: nothing is asked from what he deleted. Returns the ids withdrawn.
 */
export function withdrawRequestsForDeletedSources(
  ids: readonly string[],
  now = clock()
) {
  const open = new Set(
    agentQuestionsNow(now, { includeOwnerComposedMessages: true }).flatMap(
      (d) => (d.state === "open" ? [d.id] : [])
    )
  );
  const lines = ids
    .filter((id) => open.has(id))
    .map((id) => withdrawnOf(id, now, STEP_DELETED));
  appendWithdrawals(lines, "life");
  return lines.map((l) => l.id);
}

/** Withdrawals appended in one write, each one `decision.withdrawn` line by `by` (who withdrew it). */
export function appendWithdrawals(lines: Withdrawn[], by: string) {
  appendJsonl(DECISIONS, Withdrawn, lines);
  logWithdrawn(by, lines);
}

/** One `decision.withdrawn` line for each card withdrawn, by `by` (who withdrew it). */
const logWithdrawn = (by: string, cards: { id: string }[]) => {
  for (const { id } of cards) {
    log("decision.withdrawn", { by, id });
  }
};

/** The holder's keep (`request.keep`): the card waiting on its open card stays waiting until that one settles, and its asker hears why. */
function keepDraft(asker: string, request: object, now: Date) {
  const k = Keep.safeParse(request);
  if (!k.success) {
    throw notDone(`${z.prettifyError(k.error)}`);
  }
  const { waiting } = waitingOnOf(agentQuestionsNow(now), k.data.keep, {
    agent: k.data.agent,
    asker,
  });
  appendJsonl(DECISIONS, Kept, [
    {
      at: now.toISOString(),
      id: waiting.id,
      kind: "kept",
      schemaVersion: DECISIONS_VERSION,
      why: k.data.why,
    },
  ]);
  return { id: waiting.id };
}

/**
 * Withdraws the open decision `request.withdraw`: by the asker that asked it, or by his own word (`OWNER_ASKER`: his
 * app, or the main session on his ask), any card in his inbox; its asker hears it like any withdrawal.
 */
function withdrawRequestForOwner(asker: string, request: object, now: Date) {
  const w = Withdrawal.safeParse(request);
  if (!w.success) {
    throw notDone(`${z.prettifyError(w.error)}`);
  }
  const d = readOpenSubmittedRequest(w.data.withdraw, now, {
    isWaitingToo: true,
  });
  const isHis = asker === OWNER_ASKER;
  // Every registered agent asks as `desk`: its own `agent` tells them apart.
  if (!isHis && (d.asker !== asker || d.agent !== w.data.agent)) {
    throw notDone(`${d.id} was asked by another agent.`);
  }
  const byOwner = isHis && d.asker !== OWNER_ASKER;
  appendWithdrawals(
    [withdrawnOf(d.id, now, w.data.why, byOwner ? { byOwner } : {})],
    isHis ? OWNER_ASKER : "asker"
  );
  return { id: d.id };
}

/**
 * Records a decision `asker` (an agent's pairing, or `desk`) asks, or its withdrawal by that same asker, or its keep
 * (`keepDraft`). A draft's chat is resolved now (`readChat`), so his card names it and nothing is sent to a chat he
 * didn't see; into a chat another asker's open card holds, the card waits on it (`waits`). `held`, the agent service's for an
 * assignment's card: its `claim`, `prefer` (its matter, taken on a tie) and the `instructions` in force on it.
 */
export function submitOwnerRequest(
  asker: string,
  // An agent's arguments arrive unchecked (`OwnerRequestSubmission` is loose where the contract grows); `Ask` checks them here.
  request: Record<string, unknown>,
  now = clock(),
  readChat = resolveDraft,
  held?: Partial<Held>
): Promise<{
  id: string;
  shown?: string;
  waits?: { on: string; until: string; why: string };
}> {
  if (request.withdraw) {
    return Promise.try(() => withdrawRequestForOwner(asker, request, now));
  }
  return request.keep
    ? Promise.try(() => keepDraft(asker, request, now))
    : submitRequestForOwner(asker, request, now, readChat, held);
}

interface Held {
  claim: Claim;
  /** His typed card's quick suggestion, stamped from Life's own file (`Asked.fromSuggestion`). */
  fromSuggestion: NonNullable<SubmittedRequestDetails["fromSuggestion"]>;
  /** The ids of his instructions in force on the card (`instructionsFor`), kept on its `asked` line. */
  instructions: string[];
  prefer?: string;
  /** The preview's digest the asker saw (`previewed`), or null for none: given, the card is asked only when it matches, else its preview is refused in its place (`OwnerRequestPreview`). */
  seen?: string | null;
  /** His typed card's `seenUpTo` (`Cursor`), its chat's newest message his phone showed: a new message needs it. */
  seenUpTo: Cursor;
  /** His typed card (`typedRequestOf`), from his phone's token alone (the connector checks the caller): `origin: "typed"` on its asked line, delivered silently in the same append. */
  typed: true;
}

/** Whose a card is (the agent service's claim): handed the subject Life will store, the matter it files the card under, the card's id, the asker's own card a merge withdraws and the card's write, which it runs at once inside its own writes (whose card it is, its matter's sources' stamp), or refuses by throwing. */
type Claim = (
  subject: string | undefined,
  matter: string | undefined,
  id: string,
  replacing: string | undefined,
  write: (
    stamps: Pick<SubmittedRequestDetails, "assignment" | "sourceVersions">
  ) => void
) => void;

/** A card's draft with its chat resolved now (`readChat`); refused when its options don't fit what Life can send (`outgoingProblemOf`), or, anyone's but his typed card, without its chat's style (`draftStyleRefusalOf`). */
async function resolveAskDraft(
  ask: z.infer<typeof Ask>,
  readChat: typeof resolveDraft,
  now: Date,
  typed: true | undefined,
  onSeen: (since: Cursor) => void
) {
  // `styleDigest` is the ask's proof it read the style (`draftStyleRefusalOf`), never stored.
  const { styleDigest, ...asked } = ask.draft ?? { to: "" };
  const draft = ask.draft && (await readChat(asked, now, undefined, onSeen));
  const outgoingProblem = outgoingProblemOf(ask.options, draft);
  if (outgoingProblem) {
    throw notDone(`${outgoingProblem}.`);
  }
  // Every draft but his typed card is written in the chat's communication style, named by its digest (D39).
  const styleRefusal =
    !typed &&
    draft &&
    (await draftStyleRefusalOf(draft, styleDigest, now, () =>
      sentDraftsNow(now)
    ));
  if (styleRefusal) {
    throw new Error(styleRefusal);
  }
  return draft;
}

/** Why a card's draft is refused for its parts (`draftPartsRefusalOf`), or, his typed new message, for lacking `seenUpTo`: "someone wrote since" counts from it. */
const askedDraftRefusalOf = (
  draft: z.infer<typeof Ask>["draft"],
  typed: true | undefined,
  seenUpTo: Cursor | undefined
) =>
  draftPartsRefusalOf(draft, typed) ||
  (typed && draft && isNewMessageDraft(draft) && !seenUpTo
    ? "Not asked: no `seenUpTo`: a new message names the newest one his phone showed."
    : undefined);

/** A new card (`submitOwnerRequest`): checked, its draft's chat resolved and its contest found, then written. */
async function submitRequestForOwner(
  asker: string,
  request: Record<string, unknown>,
  now: Date,
  readChat: typeof resolveDraft,
  {
    claim = (_subject, _matter, _id, _replacing, write) => write({}),
    fromSuggestion,
    instructions = [],
    prefer,
    seen,
    seenUpTo,
    typed,
  }: Partial<Held> = {}
) {
  const parsed = Ask.safeParse(request);
  if (!parsed.success) {
    throw notDone(
      `${z.prettifyError(parsed.error)}${pageHintOf(request, parsed.error)}`
    );
  }
  const ask = parsed.data;
  const refusal = askedDraftRefusalOf(ask.draft, typed, seenUpTo);
  if (refusal) {
    throw new Error(refusal);
  }
  const problem =
    (ask.changed?.includes("edit:hand") &&
      "`edit:hand` is his own edit, never an asker's") ||
    requestSubmissionProblemOf(ask, now);
  if (problem) {
    throw notDone(`${problem}.`);
  }
  // A step no open matter holds would never be listed: refused, so no question goes unseen. A matter's own id rides on
  // its newest step: a step outlives a re-group, a matter id doesn't.
  const reads = readsOnce();
  const contextProblem = await readRequestRefsProblem(ask, reads);
  if (contextProblem !== undefined) {
    throw notDone(`${contextProblem}.`);
  }
  const matter = isOnMatter(ask.subject)
    ? matterOfSteps(
        (await reads.book()).filter(isAwaitingHisWord),
        [ask.subject],
        prefer
      )
    : undefined;
  if (isOnMatter(ask.subject) && !matter) {
    throw notDone(
      `no open matter is or holds ${ask.subject}; give its id or a step's, \`project:<id>\`, \`area:<id>\` or no subject.`
    );
  }
  const endsProblem = endsProblemOf(ask, matter);
  if (endsProblem) {
    throw notDone(`${endsProblem}.`);
  }
  // An `ends` card on a matter's id rides on its newest open step (`endsProblemOf` checked one is there): its newest
  // step may be closed, or a unit other matters share, and closing would then find another matter.
  const newest = ask.options.some((o) => o.ends)
    ? matter && openStepsOf(matter).at(-1)
    : matter?.steps.at(-1);
  const subject =
    matter && matter.id === ask.subject ? newest?.ref : ask.subject;
  let since: Cursor | undefined;
  const draft = await resolveAskDraft(ask, readChat, now, typed, (cursor) => {
    if (!typed) {
      since = cursor;
    }
  });
  const shown = previewOrShown(ask, draft, seen, now);
  const { at, claims, contests, merged, replacing, revised } = askContestOf(
    ask,
    asker,
    draft,
    typed,
    now
  );
  const id = newId("dec");
  const { draft: _asked, ...given } = ask; // Stored as Life resolved it.
  const write = (
    stamps: Pick<SubmittedRequestDetails, "assignment" | "sourceVersions">
  ) =>
    appendJsonl(DECISIONS, SubmittedRequestEvent, [
      ...mergeWithdrawalsOf(merged, id, now, replacing), // In the same append as its card.
      {
        ...given,
        ...stamps,
        ...(matter ? { matter: matter.id } : {}),
        ...(instructions.length > 0 ? { instructions } : {}),
        ...(contests ? { contests } : {}),
        ...(draft ? { draft } : {}),
        ...(subject ? { subject } : {}),
        ...(typed ? { origin: "typed" as const } : {}),
        ...(seenUpTo ? { seenUpTo } : {}),
        ...(since ? { since } : {}),
        ...(fromSuggestion ? { fromSuggestion } : {}),
        asker,
        at,
        // In UTC, so deadlines sort as strings (`requestsForOwnerOf`).
        deadline: new Date(ask.deadline).toISOString(),
        id,
        kind: "asked",
        schemaVersion: DECISIONS_VERSION,
      },
      ...revisionDeliveryOf(revised, id, now),
      // His typed card is never pushed nor in his inbox: delivered silently in its own append, so no reader ever sees it undelivered.
      ...(typed ? [silentDeliveryOf(id, at)] : []),
    ]);
  claim(subject, matter?.id, id, claims, write);
  logAsked(ask, asker, id, draft !== undefined, [
    ...(merged ? [merged.held, merged.waiting] : (replacing ?? [])),
  ]);
  return { id, ...shown, ...waitsOf(contests, draft, now) };
}

/** A new card's contest (`contestOfAskIn`); his typed card holds and waits on nothing when asked: it preempts only at his Send (`answerSubmittedRequest`). */
const askContestOf = (
  ask: z.infer<typeof Ask>,
  asker: string,
  draft: Awaited<ReturnType<typeof resolveAskDraft>>,
  typed: true | undefined,
  now: Date
) =>
  typed
    ? {
        at: now.toISOString(),
        claims: undefined,
        contests: undefined,
        merged: undefined,
        replacing: undefined,
        revised: undefined,
      }
    : contestOfAskIn(
        agentQuestionsNow(now, { includeOwnerComposedMessages: true }),
        ask,
        asker,
        draft,
        isSendingOf,
        now
      );

/** The silent delivery of his typed card `id`, at its ask (`at`). */
const silentDeliveryOf = (id: string, at: string): Delivered => ({
  at,
  id,
  kind: "delivered",
  schemaVersion: DECISIONS_VERSION,
  silent: true,
  verdict: "deliver",
});

/** A card's `decision.asked` line, after the `decision.withdrawn` lines of the cards a merge or a redraft withdraws. */
function logAsked(
  ask: z.infer<typeof Ask>,
  asker: string,
  id: string,
  hasDraft: boolean,
  withdrawn: { id: string }[]
) {
  logWithdrawn("merge", withdrawn);
  const options = ask.options.length;
  log("decision.asked", {
    agent: ask.agent,
    asker,
    draft: hasDraft,
    id,
    options,
  });
}
