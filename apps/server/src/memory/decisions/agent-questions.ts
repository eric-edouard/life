import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/files";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { OWNER_ASKER } from "../../core/names";
import {
  contestOf,
  contestOfAskIn,
  heldNowOf,
  isPending,
  isSameAsker,
  isSameChat,
  mergeWithdrawalsOf,
  revisionDeliveryOf,
  waitingOnOf,
  waitsOf,
} from "../draft-contest";
import { resolveDraft, sendDraft } from "../draft-send";
import { decisionRefsProblemOf, readsOnce } from "../find-refs";
import { readMatterNow } from "../matters/matter-folds";
import {
  isAwaitingHisWord,
  matterOfSteps,
  openStepsOf,
} from "../matters/matter-steps";
import {
  Added,
  type AgentQuestion,
  Answered,
  type Asked,
  DECISIONS,
  DECISIONS_VERSION,
  DoneSeen,
  doneSeenShownOf,
  Ended,
  Kept,
  Line,
  Ran,
  Withdrawn,
  withdrawnOf,
} from "./agent-question-lines";
import {
  type Act,
  actDueOf,
  actOfOption,
  isPlainNoOf,
  isRevisingOf,
  readAll,
  stateOf,
  withOutcomeOf,
} from "./agent-question-state";
import type { AddEventByHisWord, RunApifyByHisWord } from "./decision-add";
import { deliveryOf } from "./decision-delivery";
import { previewOrShown } from "./decision-preview";
import {
  decisionProblemOf,
  endsProblemOf,
  outgoingProblemOf,
  pageHintOf,
} from "./decision-problems";
import { Ask, Keep, Withdrawal } from "./decision-request";
import { sendOnAnswer } from "./decision-send";

// The decisions: a question an agent puts to him, as one card: a title and a question of one line each, the exact
// draft he approves when there is one, 2 or 3 options (the recommended one first; older lines hold up to 4), its
// context folded, a deadline. Append-only, one synchronous line each, outside the lock like a correction: `asked`
// (`requestDecision`), his `answered` (the first wins; his own words alone are his "something else"), the asker's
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

/** Closes the step or matter of the decision `d` by his word (host: `endByHisWord`); throws when it could not. */
export type EndByHisWord = (
  d: Omit<AgentQuestion, "state">
) => Promise<unknown>;

/** Every decision with where it stands at `now`: open (past its deadline too: his until he answers), waiting (on another card holding its chat), answered, seen (Life saw its step done, no answer of his), lapsed (a newer card took its place past its deadline: `supersededBy`) or withdrawn. */
export function agentQuestionsNow(now = clock()): AgentQuestion[] {
  const matterNow = readMatterNow();
  const own = [...readAll().values()].map((d) => {
    const o = withOutcomeOf(d, now);
    return { ...o, matter: matterNow(o.matter), state: stateOf(o, now) };
  });
  const mergers = new Map(
    own.flatMap((d) => (d.merges ? [[d.merges, d] as const] : []))
  );
  // A card superseded holds no chat, and a card released may be superseded: settle both until nothing moves (each pass
  // only lapses or releases, so at most one pass per card). ponytail: O(n²) worst case; one or two passes in practice.
  let settled: AgentQuestion[] = own;
  for (let pass = 0; pass <= own.length; pass += 1) {
    const byId = new Map(settled.map((d) => [d.id, d]));
    const next = withSupersededOf(
      own.map((d) => contestedOf(d, byId, mergers, settled, now)),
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
  return settled;
}

/** Card `d` as its draft contest leaves it (`contestOf`): a merge settles it, whatever its deadline. */
function contestedOf(
  d: AgentQuestion,
  byId: Map<string, AgentQuestion>,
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
    heldNowOf(byId, d.contests),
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
    if (d.state !== "open" || Date.parse(d.deadline) > now.getTime()) {
      return d;
    }
    const next = list.findLast(
      (x, j) =>
        j > i &&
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

/** Whether his answer to `d` started sending its draft and its outcome is not in: its chat is still held. */
const isSendingOf = (d: AgentQuestion) =>
  d.state === "answered" && actDueOf(d) === "send" && !d.send;

/** Decision `id` while it is open (`isWaitingToo`: or waiting); throws otherwise. */
function readOpenDecision(id: string, now: Date, isWaitingToo = false) {
  const d = agentQuestionsNow(now).find((x) => x.id === id);
  if (!d) {
    throw new Error(`Not done: no decision ${id}.`);
  }
  if (d.supersededBy) {
    throw new Error(`Not done: ${id} was replaced by ${d.supersededBy}.`);
  }
  if (!(d.state === "open" || (isWaitingToo && d.state === "waiting"))) {
    throw new Error(
      `Not done: ${id} is ${d.state}${d.answer ? ` (${d.answer.at})` : ""}.`
    );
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
    agentQuestionsNow(now).flatMap((d) => (d.state === "open" ? [d.id] : []))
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
    throw new Error(`Not done: ${z.prettifyError(k.error)}`);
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
    throw new Error(`Not done: ${z.prettifyError(w.error)}`);
  }
  const d = readOpenDecision(w.data.withdraw, now, true);
  const isHis = asker === OWNER_ASKER;
  // Every registered agent asks as `desk`: its own `agent` tells them apart.
  if (!isHis && (d.asker !== asker || d.agent !== w.data.agent)) {
    throw new Error(`Not done: ${d.id} was asked by another agent.`);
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
  /** The ids of his instructions in force on the card (`instructionsFor`), kept on its `asked` line. */
  instructions: string[];
  prefer?: string;
  /** The preview's digest the asker saw (`previewed`), or null for none: given, the card is asked only when it matches, else its preview is refused in its place (`DecisionPreview`). */
  seen?: string | null;
}

/** Whose a card is (the desk's claim): handed the subject Life will store, the matter it files the card under, the card's id, the asker's own card a merge withdraws and the card's write, which it runs at once inside its own writes (whose card it is, its matter's sources' stamp), or refuses by throwing. */
type Claim = (
  subject: string | undefined,
  matter: string | undefined,
  id: string,
  replacing: string | undefined,
  write: (stamps: Pick<Asked, "assignment" | "sourceVersions">) => void
) => void;

/** A card's draft with its chat resolved now (`readChat`); refused when its options don't fit what Life can send (`outgoingProblemOf`). */
async function resolveAskDraft(
  ask: z.infer<typeof Ask>,
  readChat: typeof resolveDraft,
  now: Date
) {
  const draft = ask.draft && (await readChat(ask.draft, now));
  const outgoingProblem = outgoingProblemOf(ask.options, draft);
  if (outgoingProblem) {
    throw new Error(`Not done: ${outgoingProblem}.`);
  }
  return draft;
}

/** A new card (`requestDecision`): checked, its draft's chat resolved and its contest found, then written. */
async function askCard(
  asker: string,
  request: Record<string, unknown>,
  now: Date,
  readChat: typeof resolveDraft,
  {
    claim = (_subject, _matter, _id, _replacing, write) => write({}),
    instructions = [],
    prefer,
    seen,
  }: Partial<Held> = {}
) {
  const parsed = Ask.safeParse(request);
  if (!parsed.success) {
    throw new Error(
      `Not done: ${z.prettifyError(parsed.error)}${pageHintOf(request, parsed.error)}`
    );
  }
  const ask = parsed.data;
  const problem =
    (ask.changed?.includes("edit:hand") &&
      "`edit:hand` is his own edit, never an asker's") ||
    decisionProblemOf(ask, now);
  if (problem) {
    throw new Error(`Not done: ${problem}.`);
  }
  // A step no open matter holds would never be listed: refused, so no question goes unseen. A matter's own id rides on
  // its newest step: a step outlives a re-group, a matter id doesn't.
  const reads = readsOnce();
  const contextProblem = await decisionRefsProblemOf(ask, reads);
  if (contextProblem) {
    throw new Error(`Not done: ${contextProblem}.`);
  }
  const matter = isOnMatter(ask.subject)
    ? matterOfSteps(
        (await reads.book()).filter(isAwaitingHisWord),
        [ask.subject],
        prefer
      )
    : undefined;
  if (isOnMatter(ask.subject) && !matter) {
    throw new Error(
      `Not done: no open matter is or holds ${ask.subject}; give its id or a step's, \`project:<id>\`, \`area:<id>\` or no subject.`
    );
  }
  const endsProblem = endsProblemOf(ask, matter);
  if (endsProblem) {
    throw new Error(`Not done: ${endsProblem}.`);
  }
  // An `ends` card on a matter's id rides on its newest open step (`endsProblemOf` checked one is there): its newest
  // step may be closed, or a unit other matters share, and closing would then find another matter.
  const newest = ask.options.some((o) => o.ends)
    ? matter && openStepsOf(matter).at(-1)
    : matter?.steps.at(-1);
  const subject =
    matter && matter.id === ask.subject ? newest?.ref : ask.subject;
  const draft = await resolveAskDraft(ask, readChat, now);
  const shown = previewOrShown(ask, draft, seen, now);
  const { at, claims, contests, merged, replacing, revised } = contestOfAskIn(
    agentQuestionsNow(now),
    ask,
    asker,
    draft,
    isSendingOf,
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
        asker,
        at,
        // In UTC, so deadlines sort as strings (`decisionsOf`).
        deadline: new Date(ask.deadline).toISOString(),
        id,
        kind: "asked",
        schemaVersion: DECISIONS_VERSION,
      },
      ...revisionDeliveryOf(revised, id, now),
    ]);
  claim(subject, matter?.id, id, claims, write);
  logAsked(ask, asker, id, draft !== undefined, [
    ...(merged ? [merged.held, merged.waiting] : (replacing ?? [])),
  ]);
  return { id, ...shown, ...waitsOf(contests, draft, now) };
}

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

/** What makes the acts an answer would do refused, in words; false when none is. */
function actProblemOf(
  acts: (Act | undefined)[],
  via: Answered["via"],
  can: { canAdd: boolean; canEnd: boolean; canLook: boolean; canRun: boolean }
) {
  const own = "only on his own answer, through `answer_decision` in his app.";
  return (
    (acts.includes("send") &&
      via !== "connector" &&
      `a draft is sent ${own}`) ||
    (acts.includes("add") && !can.canAdd && `an event is added ${own}`) ||
    (acts.includes("run") && !can.canRun && `an Apify run starts ${own}`) ||
    (acts.includes("end") && !can.canEnd && `a step is closed ${own}`) ||
    (acts.includes("look") &&
      !can.canLook &&
      `Life looks for a step done ${own}`)
  );
}

/** What makes an answer to `d` refused, in words; false when nothing does. An act (`actOfOption`) is his own app's alone: a send `via` the connector, an end or a look only where host gives `end` or `look` (`canEnd`, `canLook`). */
function answerProblemOf(
  d: Omit<AgentQuestion, "state">,
  options: string[],
  note: string | undefined,
  {
    canAdd,
    canEnd,
    canLook,
    canRun,
    now,
    via,
  }: {
    canAdd: boolean;
    canEnd: boolean;
    canLook: boolean;
    canRun: boolean;
    now: Date;
    via: Answered["via"];
  }
) {
  const unknown = options.filter((o) => !d.options.some((x) => x.id === o));
  const picked = d.options.filter((o) => options.includes(o.id));
  const acts = picked.map((o) => actOfOption(d, o));
  const wordless = note ? undefined : picked.find((o) => o.takes);
  return (
    (unknown.length > 0 &&
      `${unknown.join(", ")} not among ${d.id}'s options.`) ||
    (options.length === 0 &&
      !note &&
      "pick an option or give his words as `note`.") ||
    (!d.multiSelect &&
      new Set(options).size > 1 &&
      "this card takes one pick.") ||
    (d.multiSelect &&
      options.length > 1 &&
      picked.some(isPlainNoOf) &&
      "its plain no is picked alone.") ||
    (acts.includes("send") &&
      isRevisingOf(d, now) &&
      "he asked to change its draft: the new one comes first.") ||
    actProblemOf(acts, via, { canAdd, canEnd, canLook, canRun }) ||
    (wordless && `${wordless.id} takes his words: give them as \`note\`.`)
  );
}

/** Looks once for the card `d`'s step done (host: `lookForDone`): seen (with the event that shows it, when one does), a `maybe` to put to him, or undefined; throws when it could not look. On an access card, a step still missing is shown on his Mac (its prompt or its System Settings pane): what his "I'm at my Mac" asks. */
export type LookForDone = (
  d: Omit<AgentQuestion, "state">
) => Promise<
  Pick<DoneSeen, "eventId" | "paidAt" | "payee" | "state"> | undefined
>;

/** Appends Life's outcome of a look for `id`'s step done: `seen` with its event, a `maybe`, or `not_found` (with the look's error). Never his answer. */
export function recordDoneSeen(
  id: string,
  outcome: Pick<DoneSeen, "error" | "eventId" | "paidAt" | "payee" | "state">,
  now = clock()
) {
  const line: DoneSeen = {
    at: now.toISOString(),
    id,
    kind: "done-seen",
    schemaVersion: DECISIONS_VERSION,
    ...outcome,
  };
  appendJsonl(DECISIONS, DoneSeen, [line]);
  return line;
}

/** His answer's look (`look`): `looking`, then its outcome line (`done_seen`); a failed look found nothing, with its error. */
async function lookOnAnswer(
  d: Omit<AgentQuestion, "state">,
  look: LookForDone,
  onStep?: (step: string, detail?: Record<string, unknown>) => void
) {
  onStep?.("looking");
  const outcome = await look(d).then(
    (seen) => seen ?? { state: "not_found" as const },
    (e: Error) => ({ error: e.message, state: "not_found" as const })
  );
  const line = recordDoneSeen(d.id, outcome);
  onStep?.("done_seen", doneSeenShownOf(line, d.needs) ?? undefined);
  return line;
}

/** Runs the act of his answer that writes outside Life (`end` closes the step or matter, `add` writes the calendar event, `run` starts the Apify run) and appends its outcome line, `ended`, `added` or `ran`, with the error when it failed. Never retried. */
async function settleOnAnswer(
  kind: "added" | "ended" | "ran",
  d: Omit<AgentQuestion, "state">,
  run: () => Promise<unknown>,
  onStep?: (step: string, detail?: Record<string, unknown>) => void
) {
  // A run gives its id, an add its event and calendar (`AddEventByHisWord`), an end nothing kept.
  const outcome = await run().then(
    (r) =>
      ({
        added: r as Pick<Added, "account" | "calendar" | "eventId">,
        ended: {},
        ran: { runId: r },
      })[kind],
    (e: Error) => ({ error: e.message })
  );
  const line = {
    at: clock().toISOString(),
    id: d.id,
    kind,
    schemaVersion: DECISIONS_VERSION,
    ...outcome,
  } as Added | Ended | Ran;
  appendJsonl(DECISIONS, z.union([Added, Ended, Ran]), [line]);
  onStep?.(kind, "error" in line ? { error: line.error } : undefined);
  return line;
}

/**
 * Records his answer to an open decision: option ids, or none with his words. The first answer stands; a second is
 * refused, unless its send ended `not sent:` (then the card is open and the next answer is the first). When it is a
 * draft's outgoing option alone, through his app (`via` connector), Life sends the draft once (`deliver`) and records
 * the outcome: the answer is written first, so a repeated or concurrent answer never sends again. When it is an `ends`
 * option alone, `end` (host's `endByHisWord`, given only for his own token's `answer_decision`) closes its step or matter
 * once, and the `ended` line records it. `onStep` hears `recorded` and then the act's own steps (an end's: `ended`).
 */
export async function answerAgentQuestion(
  id: string,
  options: string[],
  note?: string,
  {
    add,
    answerKey,
    deliver = sendDraft,
    end,
    look,
    now = clock(),
    onStep,
    run,
    via = "session",
  }: {
    add?: AddEventByHisWord;
    answerKey?: string;
    deliver?: typeof sendDraft;
    end?: EndByHisWord;
    look?: LookForDone;
    now?: Date;
    onStep?: (step: string, detail?: Record<string, unknown>) => void;
    run?: RunApifyByHisWord;
    via?: Answered["via"];
  } = {}
) {
  const d = readOpenDecision(id, now);
  const problem = answerProblemOf(d, options, note, {
    canAdd: Boolean(add),
    canEnd: Boolean(end),
    canLook: Boolean(look),
    canRun: Boolean(run),
    now,
    via,
  });
  if (problem) {
    throw new Error(`Not done: ${problem}`);
  }
  const line: Answered = {
    at: now.toISOString(),
    ...(answerKey ? { answerKey } : {}),
    id,
    kind: "answered",
    ...(note ? { note } : {}),
    options,
    schemaVersion: DECISIONS_VERSION,
    via,
  };
  // A look that never finished is only worked out when read: write its `not_found`, so this answer is the one kept.
  if (d.doneSeen?.state === "not_found" && readAll().get(id)?.answer) {
    appendJsonl(DECISIONS, DoneSeen, [d.doneSeen]);
  }
  appendJsonl(DECISIONS, Answered, [line]);
  const stored = readAll().get(id);
  if (!(stored && isDeepStrictEqual(stored.answer, line))) {
    throw new Error(`Not done: ${id} was answered already.`);
  }
  log("decision.answered", { id, note: !!note, options: options.length, via });
  onStep?.("recorded");
  const act = actDueOf(stored);
  // The acts that write outside Life once, each with its outcome line's kind and its host writer (given or not).
  const settles = {
    add: ["added", add],
    end: ["ended", end],
    run: ["ran", run],
  } as const;
  const [kind, write] =
    (act && act in settles && settles[act as keyof typeof settles]) || [];
  if (kind && write) {
    return [
      line,
      await settleOnAnswer(kind, stored, () => write(stored), onStep),
    ];
  }
  if (act === "look" && look) {
    // The look reads the `maybe` he was shown before this answer (the answer's fold clears it): his tap is its yes.
    return [
      line,
      await lookOnAnswer({ ...stored, doneSeen: d.doneSeen }, look, onStep),
    ];
  }
  const { draft } = stored;
  if (act !== "send" || !draft) {
    return [line];
  }
  // His Send withdraws every other card into its chats first, open or waiting (the one it `replaces`, any other a contest opened): one draft per chat when it goes.
  appendWithdrawals(
    agentQuestionsNow(now)
      .filter((x) => x.id !== id && isPending(x) && isSameChat(x, d))
      .map((x) =>
        withdrawnOf(x.id, now, "he sent a newer draft into its chat instead", {
          replacedBy: id,
        })
      ),
    "send"
  );
  return [line, await sendOnAnswer({ ...stored, draft }, { deliver, onStep })];
}
