import { firstThreadEntryOfTurn } from "../../agent-service-reads/agent-reads";
import { digest } from "../../core/hash";
import type { CHANGES } from "../../memory/owner-requests/request-submission";
import { isRedraftOf } from "../../memory/owner-requests/request-submission";
import { folded, locate } from "../../memory/units/quote-check";
import type {
  MainSessionAct,
  MainSessionLine,
} from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import { askEntryOf, react } from "./thread-entries";

// A running turn of his words on the main session (`main-session.ts`), as its agent tool server's acts read it: his words (the one
// gate, `hisWordsIn`), its acts in order, its thread entry and the durable refs of what it asks of the agent service.

/** Life's reaction on his words when work is handed on (never to say it got them: it always does, his word of 4 Dec 2026). */
const EYES = "👀";

/** One running turn of his words: his words, its thread entry, its durable ask key, its acts in order and how it speaks to his phone. */
export interface TurnState {
  acts: MainSessionAct[];
  /** Client-provided durable ask key (`MainSessionAsk.key`), if any. */
  askKey?: string;
  entry: number;
  /** His words are what he tapped (`MainSessionAsk.tap`). */
  isTap: boolean;
  say: (l: MainSessionLine) => void;
  /**
   * His words of the ask, then of each ask steered into its turn, each with that ask's durable scope (`askScopeOf`) and
   * what his screen showed (`screenKeyOf`); spoken ones (`Ask.spoken`) never reach his phone's ask.
   */
  words: { ask: string; isSpoken: boolean; screen: string; text: string }[];
}
const turnsOf = new WeakMap<AgentService["db"], Map<number, TurnState>>();
export const turnsIn = (db: AgentService["db"]) => {
  const byTurn = turnsOf.get(db) ?? new Map<number, TurnState>();
  turnsOf.set(db, byTurn);
  return byTurn;
};

const NOT_HIS =
  "Not done: `said` must be his own words of this ask, verbatim (8 characters at least, or all of them).";

/**
 * The one gate of the main session's acts: `said` found in his words of its turn `turn` (`locate`: no accents, case,
 * quote style or spacing; 8 characters at least, or his whole words, like "Done" on a matter), returned as he said them. It proves the words are his, sent this
 * ask, never that the act matches them: anything outward stays a card he taps. Throws when they are not there.
 */
export const hisWordsIn = (
  agentService: AgentService,
  turn: number | undefined,
  said: string
) => hisWordOf(agentService, turn, said).verbatim;

/** His thread entry holding `said` (`hisWordsIn`'s find): the turn's own ask, or one steered into it. */
export function hisWordsEntryOf(
  agentService: AgentService,
  turn: number | undefined,
  said: string
) {
  const { ask } = hisWordOf(agentService, turn, said);
  return ask.startsWith("entry:")
    ? Number(ask.slice("entry:".length))
    : askEntryOf(agentService.db, ask.slice("ask:".length))?.id;
}

/** A message's words as `said` is matched against them whole: no accents, case or outer spaces. */
const foldedOf = (text: string) => folded(text).out.trim();

/**
 * `hisWordsIn`'s find, the one matcher: his words holding `said`, as he said them, whether any of them were spoken, and
 * every message holding it (`holding`): those that are all of it when any is, else those holding a part.
 */
function hisWordOf(
  agentService: AgentService,
  turn: number | undefined,
  said: string
) {
  const words =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn)?.words;
  if (words === undefined) {
    throw new Error(NOT_HIS);
  }
  // His whole words of one message (an ask, or one steered into its turn), however short.
  const wanted = foldedOf(said);
  const whole = wanted ? words.filter((w) => foldedOf(w.text) === wanted) : [];
  const [first] = whole;
  if (first) {
    return {
      ask: first.ask,
      holding: whole,
      isSpoken: first.isSpoken,
      verbatim: first.text,
    };
  }
  const texts = words.map((w) => w.text);
  const found = locate(said, texts);
  if (!found) {
    throw new Error(NOT_HIS);
  }
  return {
    ask: words[found.line]?.ask ?? "",
    holding: words.filter((_, n) => locate(said, texts, n)?.line === n),
    isSpoken: words
      .slice(found.line, found.lastLine + 1)
      .some((w) => w.isSpoken),
    verbatim: found.verbatim,
  };
}

/**
 * What a card the main session asks on its turn `turn` says changed: a redraft (`edit:tap` or `edit:words`, whichever it
 * wrote) is said by how he asked it, from his ask (`tap`), never by the session.
 */
export function changedOn(
  agentService: AgentService,
  turn: number | undefined,
  changed: readonly (typeof CHANGES)[number][] | undefined
) {
  if (!isRedraftOf(changed)) {
    return changed;
  }
  const by =
    turn !== undefined && turnsIn(agentService.db).get(turn)?.isTap
      ? "edit:tap"
      : "edit:words";
  return [...new Set(changed?.map((c) => (c.startsWith("edit:") ? by : c)))];
}

/**
 * Whether `said`, his words of turn `turn`, came spoken to Life, or the turn opened on spoken words: either way its
 * answer never reaches his phone's Ask Life. Throws when they are not his (`hisWordsIn`).
 */
export const isSpokenWords = (
  agentService: AgentService,
  turn: number | undefined,
  said: string
) =>
  (turn !== undefined &&
    turnsIn(agentService.db).get(turn)?.words[0]?.isSpoken === true) ||
  hisWordOf(agentService, turn, said).isSpoken;

/** What the main session did on its turn `turn`, by one of its agent tool server's acts, in order. */
export function keepAct(
  agentService: AgentService,
  turn: number,
  act: MainSessionAct
) {
  turnsIn(agentService.db).get(turn)?.acts.push(act);
}

/** Puts Life's reaction `r` on his words of entry `entry` (replacing its earlier one), and tells his phone when the turn is running. */
export function lifeReacts(
  agentService: AgentService,
  entry: number,
  r: string,
  say?: (l: MainSessionLine) => void
) {
  if (react(agentService.db, entry, "life", r) === "changed") {
    say?.({ kind: "reaction", with: r });
  }
}

/** What his screen showed with an ask, as one comparable key: the same words about two things are two requests. */
export const screenKeyOf = (screen: unknown) => JSON.stringify(screen ?? null);

/** The durable scope of one ask: its client key, else its thread entry. */
export const askScopeOfAsk = (key: string | undefined, entry: number) =>
  key ? `ask:${key}` : `entry:${entry}`;

/**
 * The ref of act `act` on the ask of turn `turn` that `said` (his words, `hisWordsIn`) is from: by the ask's durable
 * scope, never by the words quoted, across restarts. Asks of one turn worded the same about the same screen are one
 * request (a resend): the oldest, so a repeated act never steps onto another ask; his whole words of one ask win over a
 * part of another's; a part of asks worded differently, or the same words about different screens, is refused, never
 * guessed.
 */
export function hisAskRefOf(
  agentService: AgentService,
  turn: number | undefined,
  said: string,
  act: string
) {
  const { ask, holding } = hisWordOf(agentService, turn, said);
  if (new Set(holding.map((w) => foldedOf(w.text))).size > 1) {
    throw new Error(
      "Not done: `said` is in more than one of his asks of this turn: quote more of the one this act is for."
    );
  }
  if (new Set(holding.map((w) => w.screen)).size > 1) {
    throw new Error(
      "Not done: he asked this in the same words about different things on his screen: tell him, and ask him to send each again on its own."
    );
  }
  return `tell-life:${holding[0]?.ask ?? ask}:${act}`;
}

/**
 * The durable scope of an Ask Life turn's outgoing receipt: its client `ask_key` when present, else its `thread_entry`
 * id, else the numeric turn id (never a `-1` sentinel).
 */
function askScopeOf(agentService: AgentService, turn: number | undefined) {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (state) {
    return askScopeOfAsk(state.askKey, state.entry);
  }
  if (turn !== undefined) {
    const row = firstThreadEntryOfTurn(agentService.db, turn);
    if (row) {
      return row.askKey !== null && row.askKey !== ""
        ? `ask:${row.askKey}`
        : `entry:${row.id}`;
    }
    return `turn:${turn}`;
  }
  return "none";
}

/**
 * The ref of an ask of the agent service one of the main session's acts records on its turn `turn`: keyed by the durable ask
 * key (or thread entry id when keyless), act and its arguments, so retrying the same ask across dispatch or restart
 * never duplicates handoffs or outgoing acts, and two distinct acts never share a ref. Its `tell-life:` prefix is Ask
 * Life's old name, kept: the ledger stores it. Scoped by the turn's ask, not each steered one (`hisAskRefOf`): these
 * acts' arguments (his words, the change) already tell two asks' acts apart; `delegate_life_change_to_t3`'s brief is the model's
 * own, worded anew on a retry, so only the ask its quote is from keeps it once per ask.
 */
export const askLifeRefOf = (
  agentService: AgentService,
  turn: number | undefined,
  act: string,
  args: unknown
) =>
  `tell-life:${askScopeOf(agentService, turn)}:${act}:${digest("sha256", JSON.stringify(args), 12)}`;

/** His thread entry of main session turn `turn`; none outside a turn of his words. */
export const entryOfTurn = (
  agentService: AgentService,
  turn: number | undefined
) =>
  turn === undefined ? undefined : turnsIn(agentService.db).get(turn)?.entry;

/** Life's eyes on his words of main session turn `turn`: work handed on from them. */
export function eyesOn(agentService: AgentService, turn: number | undefined) {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (state) {
    lifeReacts(agentService, state.entry, EYES, state.say);
  }
}
