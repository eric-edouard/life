import { z } from "zod";
import { clock } from "../../core/clock";
import { appendJsonl, readFileStamp } from "../../core/files";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { OWNER_ASKER } from "../../core/names";
import { notDone } from "../../core/refused";
import { type Cursor, isNewMessageDraft } from "../asks/draft";
import { draftStyleRefusalOf } from "../communication-styles/communication-style-read";
import { sentDraftsOf } from "../communication-styles/style-samples";
import { type Deletions, isGone } from "../corrections/deletions";
import { readMergedInto } from "../matters/matter-index-reads";
import {
  isAwaitingHisWord,
  matterOfSteps,
  openStepsOf,
} from "../matters/matter-steps";
import { decisionRefsProblemOf, readsOnce } from "../reads/find-refs";
import { CORRECTIONS, MATTER_LOG } from "../store/memory-paths";
import {
  type AgentQuestion,
  type Asked,
  DECISIONS,
  DECISIONS_VERSION,
  type Delivered,
  isTypedCard,
  Kept,
  Line,
  Withdrawn,
  withdrawnOf,
} from "./agent-question-lines";
import {
  actDueOf,
  actEndsAtOf,
  actOutcomeOf,
  CARD_FOLD,
  foldDecisionLine,
  REVISION_WAIT,
  readAll,
  sendsAheadEndOf,
  stateOf,
  withOutcomeOf,
} from "./agent-question-state";
import { deliveryOf, deliveryTransitionsOf } from "./decision-delivery";
import { previewOrShown } from "./decision-preview";
import {
  decisionProblemOf,
  endsProblemOf,
  outgoingProblemOf,
  pageHintOf,
} from "./decision-problems";
import { Ask, draftPartsRefusalOf, Keep, Withdrawal } from "./decision-request";
import {
  type CardAct,
  type CardActRow,
  readCardActRows,
  readDecisionClosureLines,
  readDecisionIdsForRefs,
  readUnsettledDecisionIds,
} from "./decision-store";
import { resolveDraft } from "./draft-ask";
import {
  CONTEST_WAIT,
  contestOf,
  contestOfAskIn,
  heldNowOf,
  isSameAsker,
  isSameChat,
  mergeWithdrawalsOf,
  revisionDeliveryOf,
  waitingOnOf,
  waitsOf,
} from "./draft-contest";

// The decisions: a question an agent puts to him, as one card: a title and a question of one line each, the exact
// draft he approves when there is one, 2 or 3 options (the recommended one first; older lines hold up to 4), its
// context folded, a deadline. Append-only, one synchronous line each, outside the lock like a correction: `asked`
// (`requestDecision`), his `answered` (`answerAgentQuestion`, answer-agent-question.ts: the first wins; his own words alone are his "something else"), the asker's
// `withdrawn` (or Life's: he answered in a draft's chat himself, `withdrawDraftsAnsweredInChat`; a redraft took its
// place), and the outcome of an answer's act: `sent` or `send-failed` (a draft's outgoing option alone, `draft-send.ts`),
// `ended` (`ends`, `endByHisWord`), `added` (`adds`) and `ran` (`runs`), each written once. A
// send that ended `not sent:` voids its answer and the card is open again (his yes of 18 Nov 2026); once
// any went or `may have gone:`, it stays answered; his Undo
// (`answer-withdrawn`) voids it too. Life's own look for a step done is `done-seen` (`recordDoneSeen`): `not_found`
// voids his `looks` answer (on an access card, after showing the next missing step on his Mac), `seen` settles the card. The gate's `delivered` (`deliveryOf`) keeps a held card out of
// every list. A draft into a chat another asker's open card holds waits on it (`contests`; his yes of 21 Nov 2026): the
// holder yields, merges (`merges`) or keeps (`kept`); silent `CONTEST_WAIT`, it is asked with `replaces`, and his Send
// withdraws the older card (`replacedBy`). Where each stands is worked out when read (`agentQuestionsNow`); the open ones are
// checks (`decisions.ts`). Lines of schemaVersion 1 and 2 (before 18 Nov 2026) are kept, never read.

const PROJECT_OR_AREA = /^(?:project|area):/;

/**
 * Each card that reads the same at any `now` and beside any other card, by its stored object (`readAll` keeps an
 * unchanged card's object, and a new line about it makes a new one): withdrawn, seen, or answered with its act's outcome
 * in, and on no matter (a matter may fold into another). Worked out once per process, so a reader of years of typed
 * cards pays for the cards still moving only (PR B's bench: 438,000 cards, 1.7 M lines, from 301 ms to the ms below).
 */
const settledReads = new WeakMap<object, AgentQuestion>();

const isSettledRead = (d: AgentQuestion) => {
  if (d.matter !== undefined) {
    return false;
  }
  if (d.state === "withdrawn" || d.state === "seen") {
    return true;
  }
  const act = actDueOf(d);
  return d.state === "answered" && (!act || actOutcomeOf(d, act) !== undefined);
};

/** Card `stored` as it stands at `now` on its own: its act's outcome (or one that never ended), its matter as folded, its state. */
function ownReadOf(
  stored: Omit<AgentQuestion, "state">,
  matterNow: ReturnType<typeof readMergedInto>,
  now: Date,
  aheadEnd: number | undefined
): AgentQuestion {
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
  sentDraftsOf(agentQuestionsNow(now, { withTyped: true }));

/** Every clock boundary read by the fold, including held delivery and queued send timeouts. */
function questionsNextTransitionOf(
  stored: Omit<AgentQuestion, "state">[],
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
    if (d.contests) {
      transitions.push(Date.parse(d.at) + CONTEST_WAIT);
    }
    if (d.revision) {
      transitions.push(Date.parse(d.revision.at) + REVISION_WAIT);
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
    questions: AgentQuestion[];
  }
>();

/**
 * Every decision with where it stands at `now`: open (past its deadline too: his until he answers), waiting (on another
 * card holding its chat), answered, seen (Life saw its step done, no answer of his), lapsed (a newer card took its place
 * past its deadline: `supersededBy`) or withdrawn. His typed cards (`isTypedCard`: his phone's composer) are left out
 * unless `withTyped`: only the readers of what is true of a chat or a record take them (chats-tab spec §5.1, the
 * keepers, pinned by `typed-card-readers.test.ts`), so no agent's poll, matter, Ask Life or push ever reads his composer.
 */
/** Runs the full cross-card settlement (`sendsAheadEndOf`, `ownReadOf`, `contestedOf`, `withSupersededOf`) over `stored` in asked order. */
function settleCards(
  stored: Omit<AgentQuestion, "state">[],
  matterNow: ReturnType<typeof readMergedInto>,
  now: Date
) {
  const own: AgentQuestion[] = new Array(stored.length);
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
    moving.map((i) => stored[i] as Omit<AgentQuestion, "state">)
  );
  for (const i of moving) {
    const d = stored[i] as Omit<AgentQuestion, "state">;
    own[i] = ownReadOf(d, matterNow, now, aheads.get(d.id));
  }
  const mergers = new Map(
    own.flatMap((d) => (d.merges ? [[d.merges, d] as const] : []))
  );
  let settled: AgentQuestion[] = own;
  for (let pass = 0; pass <= own.length; pass += 1) {
    let byId: Map<string, AgentQuestion> | undefined;
    const before = settled;
    const byIdNow = () => {
      byId ??= new Map(before.map((d) => [d.id, d]));
      return byId;
    };
    const next = withSupersededOf(
      own.map((d) => contestedOf(d, byIdNow, mergers, settled, now)),
      now
    );
    const isSettled = next.every(
      (d, i) =>
        d.state === settled[i]?.state &&
        d.supersededBy === settled[i]?.supersededBy
    );
    settled = next;
    if (isSettled) {
      break;
    }
  }
  return { aheads, settled };
}

/** Hydrates and settles the closed cross-card neighborhood for `seedIds` from `index.sqlite`. */
function settleSeedDecisionIds(
  seedIds: readonly string[],
  now: Date,
  withTyped: boolean
): AgentQuestion[] {
  if (seedIds.length === 0) {
    return [];
  }
  const matterNow = readMergedInto();
  const { orderedIds, rows } = readDecisionClosureLines(seedIds, CARD_FOLD);
  const map = new Map<string, Omit<AgentQuestion, "state">>();
  for (const r of rows) {
    foldDecisionLine(map, r);
  }
  const stored = orderedIds.flatMap((id) => {
    const d = map.get(id);
    return d ? [d] : [];
  });
  const { settled } = settleCards(stored, matterNow, now);
  return withTyped ? settled : settled.filter((d) => !isTypedCard(d));
}

/** Single decision card by required `id`, with full cross-card settlement parity (lapsed, waiting, merged, send-ahead). */
export function readAgentQuestionById(
  id: string,
  now = clock(),
  { withTyped = false }: { withTyped?: boolean } = {}
): AgentQuestion | undefined {
  return settleSeedDecisionIds([id], now, withTyped).find((d) => d.id === id);
}

export function readOpenAgentQuestionsWithClosure(
  now = clock(),
  { withTyped = false }: { withTyped?: boolean } = {}
): { all: AgentQuestion[]; open: AgentQuestion[] } {
  const seeds = readUnsettledDecisionIds(CARD_FOLD);
  const all = settleSeedDecisionIds(seeds, now, withTyped);
  return { all, open: all.filter((d) => d.state === "open") };
}

/** Currently open decision cards (`state === "open"`), loaded via `decision_cards` open index + closed cross-card neighborhood. */
export function readOpenAgentQuestions(
  now = clock(),
  opts: { withTyped?: boolean } = {}
): AgentQuestion[] {
  return readOpenAgentQuestionsWithClosure(now, opts).open;
}

/** Decision cards matching any ref in `refs` (required: id, subject, or `life:` context link), for deletion cascades. */
export function readAgentQuestionsForRefs(
  refs: readonly string[],
  now = clock(),
  { withTyped = false }: { withTyped?: boolean } = {}
): AgentQuestion[] {
  const seeds = readDecisionIdsForRefs(refs, CARD_FOLD);
  if (seeds.length === 0) {
    return [];
  }
  const seedSet = new Set(seeds);
  return settleSeedDecisionIds(seeds, now, withTyped).filter((d) =>
    seedSet.has(d.id)
  );
}

/**
 * His answers' acts outside Life (a sent message, a calendar event added, an Apify run), newest first, strictly before
 * the instant `before`: at most `limit`, each with its card settled by the one card fold; cards `isGone` in `deleted`
 * are skipped and the page refilled, so a page is never short while older acts remain. `more`: older acts remain.
 */
export function readCardActs(
  q: { before?: string; limit: number },
  deleted: Deletions,
  now = clock()
): { acts: (CardAct & { card: AgentQuestion })[]; more: boolean } {
  const kept: CardActRow[] = [];
  let after: CardActRow | undefined;
  for (;;) {
    const rows = readCardActRows(
      { after, before: q.before, limit: q.limit * 2 + 1 },
      CARD_FOLD
    );
    kept.push(...rows.filter((r) => !isGone(r.card, deleted)));
    after = rows.at(-1);
    if (kept.length > q.limit || rows.length <= q.limit * 2) {
      break;
    }
  }
  const page = kept.slice(0, q.limit);
  // Acted cards are settled on their own lines: no closure pass changes their acts.
  const cards = new Map(
    settleSeedDecisionIds([...new Set(page.map((r) => r.card))], now, true).map(
      (d) => [d.id, d]
    )
  );
  return {
    acts: page.flatMap((r) => {
      const card = cards.get(r.card);
      return card ? [{ act: r.act, at: r.at, card }] : [];
    }),
    more: kept.length > q.limit,
  };
}

export function agentQuestionsNow(
  now = clock(),
  { withTyped = false }: { withTyped?: boolean } = {}
): AgentQuestion[] {
  const stamp = JSON.stringify([
    readFileStamp(DECISIONS),
    readFileStamp(MATTER_LOG),
    readFileStamp(CORRECTIONS),
  ]);
  const time = now.getTime();
  const cached = keptQuestions.get(withTyped);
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
  const questions = withTyped
    ? settled
    : settled.filter((d) => !isTypedCard(d));
  keptQuestions.set(withTyped, {
    at: time,
    questions,
    stamp,
    until,
  });
  return questions;
}

/** Card `d` as its draft contest leaves it (`contestOf`): a merge settles it, whatever its deadline. */
function contestedOf(
  d: AgentQuestion,
  byId: () => Map<string, AgentQuestion>,
  mergers: Map<string, AgentQuestion>,
  own: AgentQuestion[],
  now: Date
) {
  if (!(d.contests && d.state === "open")) {
    return d;
  }
  // A send running into its chat holds every card contesting there, however they chain.
  const isSending = own.some((x) => isSendingOf(x) && isSameChat(x, d));
  return contestOf(
    d,
    heldNowOf(byId(), d.contests),
    mergers.get(d.id),
    isSending,
    now
  );
}

/**
 * Each open card past its deadline its own asker asked again after, on its matter, its step (`isOnMatter`) or its
 * draft's chat, is `lapsed` for him too (`supersededBy`, the newest): his answer goes there. Only a card that reached him
 * (delivered, not waiting its turn in a chat, not withdrawn) takes its place, answered or lapsed since; another asker's card never
 * does. Before then it stays his (his ruling of 7 Dec 2026). `list` is in asked order, its contests settled. Pure.
 */
export function withSupersededOf<D extends AgentQuestion>(
  list: D[],
  now: Date
): D[] {
  return list.map((d, i) => {
    // His typed cards neither lapse nor take another card's place: his composer is no asker's card.
    if (
      d.state !== "open" ||
      isTypedCard(d) ||
      Date.parse(d.deadline) > now.getTime()
    ) {
      return d;
    }
    const next = list.findLast(
      (x, j) =>
        j > i &&
        !isTypedCard(x) &&
        isSameAsker(x, d) &&
        x.state !== "waiting" &&
        x.state !== "withdrawn" &&
        deliveryOf(x, now).state === "delivered" &&
        ((d.matter !== undefined && x.matter === d.matter) ||
          (isOnMatter(d.subject) && x.subject === d.subject) ||
          isSameChat(x, d))
    );
    return next ? { ...d, state: "lapsed", supersededBy: next.id } : d;
  });
}

/** Whether his answer to `d` started a new message's send (`isNewMessageDraft`) and its outcome is not in: its chat is still held. A reaction or edit going, typed or an agent's, holds nothing; it only takes its turn (one send per chat). */
export const isSendingOf = (d: AgentQuestion) =>
  d.state === "answered" &&
  actDueOf(d) === "send" &&
  !d.send &&
  isNewMessageDraft(d.draft);

/** Decision `id` while it is open (`isWaitingToo`: or waiting; `withTyped`: his typed cards too, `agentQuestionsNow`); throws otherwise. */
export function readOpenDecision(
  id: string,
  now: Date,
  { isWaitingToo = false, withTyped = false } = {}
) {
  const d = agentQuestionsNow(now, { withTyped }).find((x) => x.id === id);
  if (!d) {
    throw notDone(`no decision ${id}.`);
  }
  if (d.supersededBy) {
    throw notDone(`${id} was replaced by ${d.supersededBy}.`);
  }
  if (!(d.state === "open" || (isWaitingToo && d.state === "waiting"))) {
    throw notDone(`${id} is ${d.state}${d.answer ? ` (${d.answer.at})` : ""}.`);
  }
  return d;
}

/** Whether a decision's subject is a matter step (else a project, an area or none). */
export const isOnMatter = (subject?: string): subject is string =>
  subject !== undefined && !PROJECT_OR_AREA.test(subject);

/** Why Life withdraws a card whose step or words he deleted, as its asker reads it. */
const STEP_DELETED = "he deleted what it rests on";

/**
 * Withdraws the open cards a deletion reaches (`dependentsOf`: their step, or the words they rest on, are gone), by Life's
 * word: nothing is asked from what he deleted. Returns the ids withdrawn.
 */
export function withdrawDeletedDecisions(
  ids: readonly string[],
  now = clock()
) {
  const open = new Set(
    agentQuestionsNow(now, { withTyped: true }).flatMap((d) =>
      d.state === "open" ? [d.id] : []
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
function withdrawDecision(asker: string, request: object, now: Date) {
  const w = Withdrawal.safeParse(request);
  if (!w.success) {
    throw notDone(`${z.prettifyError(w.error)}`);
  }
  const d = readOpenDecision(w.data.withdraw, now, { isWaitingToo: true });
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
 * didn't see; into a chat another asker's open card holds, the card waits on it (`waits`). `held`, the desk's for an
 * assignment's card: its `claim`, `prefer` (its matter, taken on a tie) and the `instructions` in force on it.
 */
export function requestDecision(
  asker: string,
  // An agent's arguments arrive unchecked (`DecisionRequest` is loose where the contract grows); `Ask` checks them here.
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
    return Promise.try(() => withdrawDecision(asker, request, now));
  }
  return request.keep
    ? Promise.try(() => keepDraft(asker, request, now))
    : askCard(asker, request, now, readChat, held);
}

interface Held {
  claim: Claim;
  /** His typed card's quick suggestion, stamped from Life's own file (`Asked.fromSuggestion`). */
  fromSuggestion: NonNullable<Asked["fromSuggestion"]>;
  /** The ids of his instructions in force on the card (`instructionsFor`), kept on its `asked` line. */
  instructions: string[];
  prefer?: string;
  /** The preview's digest the asker saw (`previewed`), or null for none: given, the card is asked only when it matches, else its preview is refused in its place (`DecisionPreview`). */
  seen?: string | null;
  /** His typed card's `seenUpTo` (`Cursor`), its chat's newest message his phone showed: a new message needs it. */
  seenUpTo: Cursor;
  /** His typed card (`typedRequestOf`), from his phone's token alone (the connector checks the caller): `origin: "typed"` on its asked line, delivered silently in the same append. */
  typed: true;
}

/** Whose a card is (the desk's claim): handed the subject Life will store, the matter it files the card under, the card's id, the asker's own card a merge withdraws and the card's write, which it runs at once inside its own writes (whose card it is, its matter's sources' stamp), or refuses by throwing. */
type Claim = (
  subject: string | undefined,
  matter: string | undefined,
  id: string,
  replacing: string | undefined,
  write: (stamps: Pick<Asked, "assignment" | "sourceVersions">) => void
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

/** A new card (`requestDecision`): checked, its draft's chat resolved and its contest found, then written. */
async function askCard(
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
    decisionProblemOf(ask, now);
  if (problem) {
    throw notDone(`${problem}.`);
  }
  // A step no open matter holds would never be listed: refused, so no question goes unseen. A matter's own id rides on
  // its newest step: a step outlives a re-group, a matter id doesn't.
  const reads = readsOnce();
  const contextProblem = await decisionRefsProblemOf(ask, reads);
  if (contextProblem) {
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
  const write = (stamps: Pick<Asked, "assignment" | "sourceVersions">) =>
    appendJsonl(DECISIONS, Line, [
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
        // In UTC, so deadlines sort as strings (`decisionsOf`).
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

/** A new card's contest (`contestOfAskIn`); his typed card holds and waits on nothing when asked: it preempts only at his Send (`answerAgentQuestion`). */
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
        agentQuestionsNow(now, { withTyped: true }),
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
