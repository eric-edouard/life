import { clock } from "../../core/clock";
import { readFileStamp } from "../../core/file-stamp";
import { noLongerOpen, notDone } from "../../core/refused";
import { canonicalChatResolver } from "../communication-styles/style-samples";
import { readMergedInto } from "../matters/matter-index-reads";
import { CORRECTIONS, MATTER_LOG } from "../store/memory-paths";
import {
  CONTEST_WAIT,
  contestOf,
  heldNowOf,
  hisOpenCardsOf,
  isSameAsker,
  isSameChat,
} from "./draft-contest";
import {
  deliveryTransitionsOf,
  isVisibleToOwner,
} from "./owner-request-delivery";
import {
  readAgentCardIdsTouchedSince,
  readRequestClosureEvents,
  readSubmittedRequestIdsForRefs,
  readUnsettledRequestIds,
} from "./owner-request-store";
import { inOwnerRequestsTurn } from "./owner-requests-lock";
import { sentDraftsOf } from "./sent-drafts";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import {
  isOwnerComposedMessage,
  OWNER_REQUESTS,
} from "./submitted-request-events";
import {
  actEndsAtOf,
  CARD_FOLD,
  foldSubmittedRequestEvent,
  isSendingOf,
  isSettledOf,
  REVISION_WAIT,
  readAll,
  sendsAheadEndOf,
  stateOf,
  withOutcomeOf,
} from "./submitted-request-state";

// A request for the owner is a question an agent puts to him, as one card: a title and a question of one line each, the exact
// draft he approves when there is one, 2 or 3 options (the recommended one first; older lines hold up to 4), its
// context folded, a deadline. Append-only, one synchronous line each, outside the lock like a correction: `asked`
// (`submitOwnerRequest`), his `answered` (`answerSubmittedRequest`, answer-submitted-request.ts: the first wins; his own words alone are his "something else"), the asker's
// `withdrawn` (or Life's: he answered in a draft's chat himself, `withdrawDraftsAnsweredInChat`; a redraft took its
// place), and the outcome of an answer's act: `sent` or `send-failed` (a draft's outgoing option alone, `draft-send.ts`),
// `ended` (`ends`, `endByHisWord`), and `added` (`adds`), each written once. A
// send that ended `not sent:` voids its answer and the card is open again (his yes of 18 Nov 2026); once
// any went or `may have gone:`, it stays answered; his Undo
// (`answer-withdrawn`) voids it too. Life's own look for a step done is `done-seen` (`recordDoneSeen`): `not_found`
// voids his `looks` answer (on an access card, after showing the next missing step on his Mac), `seen` settles the card. The gate's `delivered` (`deliveryOf`) keeps a held card out of
// every list. A draft into a chat another asker's open card holds waits on it (`contests`; his yes of 21 Nov 2026): the
// holder yields, merges (`merges`) or keeps (`kept`); silent `CONTEST_WAIT`, it is asked with `replaces`, and his Send
// withdraws the older card (`replacedBy`). Where each stands is worked out when read (`agentQuestionsNow`); the open ones are
// checks (`owner-request-model.ts`).

const NON_MATTER_SUBJECT = /^(?:project|area|person):/;

/**
 * Each card that reads the same at any `now` and beside any other card, by its stored object (`readAll` keeps an
 * unchanged card's object, and a new line about it makes a new one): withdrawn, seen, or answered with its act's outcome
 * in, and on no matter (a matter may fold into another). Worked out once per process, so a reader of years of typed
 * cards pays for the cards still moving only (PR B's bench: 438,000 cards, 1.7 M lines, from 301 ms to the ms below).
 */
const settledReads = new WeakMap<object, SubmittedRequestForOwner>();

const isSettledRead = (d: SubmittedRequestForOwner): boolean =>
  d.matter === undefined && isSettledOf(d);

/** Card `stored` as it stands at `now` on its own: its act's outcome (or one that never ended), its matter as folded, its state. */
function ownReadOf(
  stored: Omit<SubmittedRequestForOwner, "state">,
  matterNow: ReturnType<typeof readMergedInto>,
  now: Date,
  aheadEnd: number | undefined
): SubmittedRequestForOwner {
  const kept = settledReads.get(stored);
  if (kept) {
    return kept;
  }
  const o = withOutcomeOf(stored, now, aheadEnd);
  const read = { ...o, matter: matterNow(o.matter), state: stateOf(o, now) };
  if (isSettledRead(read)) {
    settledReads.set(stored, read);
  }
  return read;
}

/** The drafts Life sent for him that are not his words, now (`sentDraftsOf`): what no style learns from, nor counts as his writing. */
export const sentDraftsNow = (now = clock()) =>
  sentDraftsOf(
    agentQuestionsNow(now, { includeOwnerComposedMessages: true }),
    canonicalChatResolver()
  );

/** Every clock boundary read by the fold, including held delivery and queued send timeouts. */
function questionsNextTransitionOf(
  stored: Omit<SubmittedRequestForOwner, "state">[],
  aheads: Map<string, number>,
  time: number
) {
  let until = Number.POSITIVE_INFINITY;
  for (const d of stored) {
    const transitions = [
      Date.parse(d.deadline),
      actEndsAtOf(d, aheads.get(d.id)),
      ...deliveryTransitionsOf(d),
    ];
    if (typeof d.contests === "string" && d.contests !== "") {
      transitions.push(Date.parse(d.at) + CONTEST_WAIT);
    }
    if (d.revision) {
      transitions.push(Date.parse(d.revision.at) + REVISION_WAIT);
    }
    if (d.sendAt !== undefined && d.sendAt !== "") {
      transitions.push(Date.parse(d.sendAt));
    }
    for (const next of transitions) {
      if (next !== undefined && next > time) {
        until = Math.min(until, next);
      }
    }
  }
  return until;
}

const keptQuestions = new Map<
  boolean,
  {
    stamp: string;
    at: number;
    until: number;
    questions: SubmittedRequestForOwner[];
  }
>();

/**
 * Every request with where it stands at `now`: open (past its deadline too: his until he answers), waiting (on another
 * card holding its chat), answered, seen (Life saw its step done, no answer of his), lapsed (a newer card took its place
 * past its deadline: `supersededBy`) or withdrawn. His typed cards (`isOwnerComposedMessage`: his phone's composer) are left out
 * unless `includeOwnerComposedMessages`: only the readers of what is true of a chat or a record take them (chats-tab spec §5.1, the
 * keepers, pinned by `typed-card-readers.test.ts`), so no agent's poll, matter, Ask Life or push ever reads his composer.
 */
/** Runs the full cross-card settlement (`sendsAheadEndOf`, `ownReadOf`, `contestedOf`, `withSupersededOf`) over `stored` in asked order. */
function settleCards(
  stored: Omit<SubmittedRequestForOwner, "state">[],
  matterNow: ReturnType<typeof readMergedInto>,
  now: Date
) {
  const own = Array.from<SubmittedRequestForOwner>({ length: stored.length });
  const moving: number[] = [];
  for (let i = 0; i < stored.length; i += 1) {
    const kept = settledReads.get(stored[i] as object);
    if (kept) {
      own[i] = kept;
    } else {
      moving.push(i);
    }
  }
  const aheads = sendsAheadEndOf(
    stored,
    moving.map((i) => stored[i] as Omit<SubmittedRequestForOwner, "state">)
  );
  for (const i of moving) {
    const d = stored[i] as Omit<SubmittedRequestForOwner, "state">;
    own[i] = ownReadOf(d, matterNow, now, aheads.get(d.id));
  }
  const mergers = new Map(
    own.flatMap((d) =>
      typeof d.merges === "string" && d.merges !== ""
        ? [[d.merges, d] as const]
        : []
    )
  );
  let settled: SubmittedRequestForOwner[] = own;
  for (let pass = 0; pass <= own.length; pass += 1) {
    const cache: { byId?: Map<string, SubmittedRequestForOwner> } = {};
    const before = settled;
    const byIdNow = () => {
      cache.byId ??= new Map(before.map((d) => [d.id, d]));
      return cache.byId;
    };
    const next = withSupersededOf(
      own.map((d) => contestedOf(d, byIdNow, mergers, before, now)),
      now
    );
    const isSettled = next.every((d, i) => {
      const prev = before[i];
      return (
        prev !== undefined &&
        d.state === prev.state &&
        d.supersededBy === prev.supersededBy
      );
    });
    settled = next;
    if (isSettled) {
      break;
    }
  }
  return { aheads, settled };
}

let keptSettledStored:
  | {
      at: number;
      settled: SubmittedRequestForOwner[];
      stamp: string;
      stored: readonly Omit<SubmittedRequestForOwner, "state">[];
      until: number;
    }
  | undefined;

/** Settles an already-read snapshot (`readAll`) with full cross-card parity (`sendsAheadEndOf`, `ownReadOf`, `contestedOf`, `withSupersededOf`), leaving out his typed cards. */
export function settleStoredRequests(
  stored: readonly Omit<SubmittedRequestForOwner, "state">[],
  now = clock()
): SubmittedRequestForOwner[] {
  const time = now.getTime();
  const stamp = JSON.stringify([
    readFileStamp(MATTER_LOG) ?? null,
    readFileStamp(CORRECTIONS) ?? null,
  ]);
  if (
    keptSettledStored !== undefined &&
    keptSettledStored.stamp === stamp &&
    time >= keptSettledStored.at &&
    time < keptSettledStored.until &&
    keptSettledStored.stored.length === stored.length &&
    keptSettledStored.stored.every((d, i) => d === stored[i])
  ) {
    return keptSettledStored.settled;
  }
  const copy = [...stored];
  const { aheads, settled: raw } = settleCards(copy, readMergedInto(), now);
  const settled = raw.filter((d) => !isOwnerComposedMessage(d));
  keptSettledStored = {
    at: time,
    settled,
    stamp,
    stored: copy,
    until: questionsNextTransitionOf(copy, aheads, time),
  };
  return settled;
}

/** Hydrates and settles the closed cross-card neighborhood for `seedIds` from `index.sqlite`; `until`: its next clock boundary. */
function settleSeedsOf(
  seedIds: readonly string[],
  now: Date,
  includeOwnerComposedMessages: boolean
) {
  if (seedIds.length === 0) {
    return { settled: [], until: Number.POSITIVE_INFINITY };
  }
  const matterNow = readMergedInto();
  const { orderedIds, rows } = readRequestClosureEvents(seedIds, CARD_FOLD);
  const map = new Map<string, Omit<SubmittedRequestForOwner, "state">>();
  for (const r of rows) {
    foldSubmittedRequestEvent(map, r);
  }
  const stored = orderedIds.flatMap((id) => {
    const d = map.get(id);
    return d ? [d] : [];
  });
  const { aheads, settled } = settleCards(stored, matterNow, now);
  return {
    settled: includeOwnerComposedMessages
      ? settled
      : settled.filter((d) => !isOwnerComposedMessage(d)),
    until: questionsNextTransitionOf(stored, aheads, now.getTime()),
  };
}

/** Cards `ids`, each settled with its cross-card neighborhood at `now` (lapsed, waiting, merged, send-ahead). */
export const readSubmittedRequestsByIds = (
  ids: readonly string[],
  now = clock(),
  {
    includeOwnerComposedMessages = false,
  }: { includeOwnerComposedMessages?: boolean } = {}
): SubmittedRequestForOwner[] =>
  settleSeedsOf(ids, now, includeOwnerComposedMessages).settled;

/** Single request card by required `id`, with full cross-card settlement parity (lapsed, waiting, merged, send-ahead). */
export function readSubmittedRequestById(
  id: string,
  now = clock(),
  {
    includeOwnerComposedMessages = false,
  }: { includeOwnerComposedMessages?: boolean } = {}
): SubmittedRequestForOwner | undefined {
  return readSubmittedRequestsByIds([id], now, {
    includeOwnerComposedMessages,
  }).find((d) => d.id === id);
}

/** The stamp of every file the fold reads: a poll whose stamp and clock window are unchanged does no work. */
const foldStampOf = () =>
  JSON.stringify([
    readFileStamp(OWNER_REQUESTS),
    readFileStamp(MATTER_LOG),
    readFileStamp(CORRECTIONS),
  ]);

let keptOpen:
  | {
      all: SubmittedRequestForOwner[];
      at: number;
      filtered: SubmittedRequestForOwner[];
      filteredOpen: SubmittedRequestForOwner[];
      open: SubmittedRequestForOwner[];
      stamp: string;
      until: number;
    }
  | undefined;

/** The unsettled cards and their closure, settled at `now`: memoized on the fold's files and its next clock boundary. */
export function readOpenSubmittedRequestsWithClosure(
  now = clock(),
  {
    includeOwnerComposedMessages = false,
  }: { includeOwnerComposedMessages?: boolean } = {}
): { all: SubmittedRequestForOwner[]; open: SubmittedRequestForOwner[] } {
  const stamp = foldStampOf();
  const time = now.getTime();
  if (
    !(
      keptOpen &&
      keptOpen.stamp === stamp &&
      time >= keptOpen.at &&
      time < keptOpen.until
    )
  ) {
    const read = settleSeedsOf(readUnsettledRequestIds(CARD_FOLD), now, true);
    const filtered = read.settled.filter((d) => !isOwnerComposedMessage(d));
    keptOpen = {
      all: read.settled,
      at: time,
      filtered,
      filteredOpen: filtered.filter((d) => d.state === "open"),
      open: read.settled.filter((d) => d.state === "open"),
      stamp,
      until: read.until,
    };
  }
  return includeOwnerComposedMessages
    ? { all: keptOpen.all, open: keptOpen.open }
    : { all: keptOpen.filtered, open: keptOpen.filteredOpen };
}

/** Currently open request cards (`state === "open"`), loaded via `owner_request_cards` open index + closed cross-card neighborhood. */
export function readOpenSubmittedRequests(
  now = clock(),
  opts: { includeOwnerComposedMessages?: boolean } = {}
): SubmittedRequestForOwner[] {
  return readOpenSubmittedRequestsWithClosure(now, opts).open;
}

/** Agent request cards asked at or after `from` (excluding typed cards), via the index. */
const ASKED_ONLY = new Set(["asked"]);
export function readAgentQuestionsAskedSince(
  from: Date,
  now = clock()
): SubmittedRequestForOwner[] {
  const ids = readAgentCardIdsTouchedSince(from, ASKED_ONLY, CARD_FOLD);
  if (ids.length === 0) {
    return [];
  }
  const wanted = new Set(ids);
  return readSubmittedRequestsByIds(ids, now).filter((d) => wanted.has(d.id));
}

/** RequestForOwner cards matching any ref in `refs` (required: id, subject, or `life:` context link), for deletion cascades. */
export function readSubmittedRequestsForRefs(
  refs: readonly string[],
  now = clock(),
  {
    includeOwnerComposedMessages = false,
  }: { includeOwnerComposedMessages?: boolean } = {}
): SubmittedRequestForOwner[] {
  const seeds = readSubmittedRequestIdsForRefs(refs, CARD_FOLD);
  if (seeds.length === 0) {
    return [];
  }
  const seedSet = new Set(seeds);
  return readSubmittedRequestsByIds(seeds, now, {
    includeOwnerComposedMessages,
  }).filter((d) => seedSet.has(d.id));
}

export function agentQuestionsNow(
  now = clock(),
  {
    includeOwnerComposedMessages = false,
  }: { includeOwnerComposedMessages?: boolean } = {}
): SubmittedRequestForOwner[] {
  const stamp = foldStampOf();
  const time = now.getTime();
  const cached = keptQuestions.get(includeOwnerComposedMessages);
  if (
    cached &&
    cached.stamp === stamp &&
    time >= cached.at &&
    time < cached.until
  ) {
    return cached.questions;
  }
  const matterNow = readMergedInto();
  const stored = [...readAll().values()];
  const { aheads, settled } = settleCards(stored, matterNow, now);
  const until = questionsNextTransitionOf(stored, aheads, time);
  const questions = includeOwnerComposedMessages
    ? settled
    : settled.filter((d) => !isOwnerComposedMessage(d));
  keptQuestions.set(includeOwnerComposedMessages, {
    at: time,
    questions,
    stamp,
    until,
  });
  return questions;
}

/** Reads `now` and `agentQuestionsNow(now)` together inside `inOwnerRequestsTurn`, so a poll's cursor never advances past a writer waiting on the lock. */
export function readAgentQuestionsSnapshot(opts?: {
  includeOwnerComposedMessages?: boolean;
}): Promise<{ now: Date; questions: SubmittedRequestForOwner[] }> {
  return inOwnerRequestsTurn(() => {
    const now = clock();
    return { now, questions: agentQuestionsNow(now, opts) };
  });
}

/** Card `d` as its draft contest leaves it (`contestOf`): a merge settles it, whatever its deadline. */
function contestedOf(
  d: SubmittedRequestForOwner,
  byId: () => Map<string, SubmittedRequestForOwner>,
  mergers: Map<string, SubmittedRequestForOwner>,
  own: SubmittedRequestForOwner[],
  now: Date
) {
  if (
    !(typeof d.contests === "string" && d.contests !== "" && d.state === "open")
  ) {
    return d;
  }
  // A send running into its chat holds every card contesting there, however they chain.
  const isSending = own.some((x) => isSendingOf(x) && isSameChat(x, d));
  const held = heldNowOf(byId(), d.contests);
  return contestOf(
    d,
    held,
    mergers.get(d.id),
    isSending,
    now,
    hisOpenCardsOf(own, d, held?.id, now).length > 0
  );
}

/**
 * Each open card past its deadline its own asker asked again after that deadline, on its matter, its step (`isOnMatter`) or its
 * draft's chat, is `lapsed` for him too (`supersededBy`, the newest): his answer goes there. Only a card that reached him
 * (delivered, not waiting its turn in a chat, not withdrawn) takes its place, answered or lapsed since; another asker's card never
 * does. Before then it stays his (his ruling of 7 Dec 2026). `list` is in asked order, its contests settled. Pure.
 */
export function withSupersededOf<D extends SubmittedRequestForOwner>(
  list: D[],
  now: Date
): D[] {
  return list.map((d, i) => {
    // His typed cards neither lapse nor take another card's place: his composer is no asker's card.
    if (
      d.state !== "open" ||
      isOwnerComposedMessage(d) ||
      Date.parse(d.deadline) > now.getTime()
    ) {
      return d;
    }
    const next = list.findLast(
      (x, j) =>
        j > i &&
        // Only a card asked once its deadline passed takes its place: several cards may be open on one matter.
        Date.parse(x.at) >= Date.parse(d.deadline) &&
        !isOwnerComposedMessage(x) &&
        isSameAsker(x, d) &&
        x.state !== "waiting" &&
        x.state !== "withdrawn" &&
        isVisibleToOwner(x, now) &&
        ((d.matter !== undefined && x.matter === d.matter) ||
          (isOnMatter(d.subject) && x.subject === d.subject) ||
          isSameChat(x, d))
    );
    return next ? { ...d, state: "lapsed", supersededBy: next.id } : d;
  });
}

/** RequestForOwner `id` while it is open (`isWaitingToo`: or waiting; `isHeldToo`: or held by the delivery gate; `includeOwnerComposedMessages`: his typed cards too, `agentQuestionsNow`); throws otherwise. */
export function readOpenSubmittedRequest(
  id: string,
  now: Date,
  {
    isHeldToo = false,
    isScheduledToo = false,
    isWaitingToo = false,
    includeOwnerComposedMessages = false,
  } = {}
) {
  const d = readSubmittedRequestById(id, now, { includeOwnerComposedMessages });
  if (!d) {
    throw notDone(`no request ${id}.`);
  }
  if (typeof d.supersededBy === "string" && d.supersededBy !== "") {
    throw noLongerOpen(`${id} was replaced by ${d.supersededBy}.`);
  }
  if (
    !(
      d.state === "open" ||
      (isWaitingToo && d.state === "waiting") ||
      (isHeldToo && d.state === "held") ||
      (isScheduledToo && d.state === "scheduled")
    )
  ) {
    throw noLongerOpen(
      `${id} is ${d.state}${d.answer ? ` (${d.answer.at})` : ""}.`
    );
  }
  return d;
}

/** Whether a request's subject is a matter step (else a project, area, person or none). */
export const isOnMatter = (subject?: string): subject is string =>
  subject !== undefined && !NON_MATTER_SUBJECT.test(subject);
