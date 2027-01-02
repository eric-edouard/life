import { firstThreadEntryOfTurn } from "../../agent-service-reads/agent-reads";
import { turnOf } from "../../agent-service-reads/agent-service-read";
import {
  isAssistantEntry,
  screenOf,
} from "../../agent-service-reads/forwarded-ask-reads";
import { isQuestionAskKey } from "../../agent-service-reads/open-questions";
import { recentOwnerAsksBefore } from "../../agent-service-reads/thread-history-reads";
import { digest } from "../../core/hash";
import { oneAtATimePer } from "../../core/lock";
import type { NotificationSound } from "../../core/notification-sound";
import { notDone } from "../../core/refused";
import { hasDeletedSince } from "../../memory/corrections/corrections";
import {
  ASSISTANT_ASK_HELD,
  DELETED_HELD,
  TURNED_AWAY,
} from "../../memory/owner-requests/owner-request-delivery";
import type { CHANGES } from "../../memory/owner-requests/request-submission";
import { isRedraftOf } from "../../memory/owner-requests/request-submission";
import { folded, locate } from "../../memory/units/quote-check";
import type {
  MainSessionAct,
  MainSessionAnswer,
  MainSessionLine,
} from "../../wire/main-session-wire";
import { hisOwnWordsOf } from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import { keepThreadEntryAct } from "../store/thread-writes";
import { askEntryOf, react, requestSendHoldOf } from "./thread-entries";

// A running turn of his words on the main session (`main-session.ts`), as its agent tool server's acts read it: his words
// (`hisWordsIn`), its acts in order, its thread entry and the durable refs of what it asks of the agent service.

/** Life's reaction on his words when work is handed on (never to say it got them: it always does, his word of 4 Dec 2026). */
const EYES = "👀";

/** One of his asks steered into a running turn. */
export interface FollowUp {
  /** Which of Life's blocks the phone it came from can draw (`Ask.catalog`). */
  catalog?: number;
  /** Tells the phone it came from what Life says on it. */
  say: (l: MainSessionLine) => void;
  /** Settles on its answer: one of its own given before the turn ends, else at that end. */
  answered: PromiseWithResolvers<MainSessionAnswer>;
  /** A press on a paused pendant (`TurnState.words`): with nothing said on it, its answer says so. */
  isPendantPaused?: boolean;
  isSpoken: boolean;
  /** Its steer has not answered yet: whether the turn took these words is unknown, so the turn's end leaves its entry open. */
  isUndecided: boolean;
  /** The runtime never said whether it took it: the turn's end alone never counts as its answer. */
  isUnsure: boolean;
  /** His words of this steered ask (`hisOwnWordsOf`), kept for open-entry context on later steers. */
  words: string;
}

/** One running turn of his words: his words, its thread entry, its durable ask key, its acts in order and how it speaks to his phone. */
export interface TurnState {
  acts: MainSessionAct[];
  /** The drafts its card submits already asked, each (`draftVersionOf`) with its card: a retry returns it (`askCardInTurn`). */
  askedDrafts?: Map<string, string>;
  /** Client-provided durable ask key (`MainSessionAsk.key`), if any. */
  askKey?: string;
  /** Which of Life's blocks the requesting app of the opening ask can draw (`Ask.catalog`). */
  catalog?: number;
  entry: number;
  /** His asks steered into it, by entry, each settled by an answer of its own (`answerFollowUp`). */
  followUps: Map<number, FollowUp>;
  /** How the turn ended, stored with its end: for a steer that answers after it. */
  settled?: { answer: MainSessionAnswer; storedError?: string };
  /** The run has ended and settlement has begun: no new steer may land as answered by this turn. */
  isSettling?: boolean;
  /** His Stop reached it: nothing more is published for it. */
  isStopped?: boolean;
  /** His words are what he tapped (`MainSessionAsk.tap`). */
  isTap: boolean;
  /** The turn's ask was typed in his phone's Ask Life (`Ask.inApp`): its live answer can confirm Face ID inline. */
  isInApp?: boolean;
  /** What the notification of its final reply plays (`setReplySound`). */
  replySound?: NotificationSound;
  say: (l: MainSessionLine) => void;
  /**
   * His words of the ask, then of each ask steered into its turn, each with that ask's durable scope (`askScopeOf`) and
   * what his screen showed (`screenKeyOf`); spoken ones (`Ask.spoken`) never reach his phone's ask.
   */
  words: {
    ask: string;
    /** Words arrived via `ask_life` from a connected assistant (non-owner OAuth app). */
    isFromConnectedAssistant?: boolean;
    isLive?: boolean;
    /** A press on a paused pendant: nothing to hear, so saying nothing is no failure. */
    isPendantPaused?: boolean;
    isPress?: boolean;
    isSpoken: boolean;
    /** A tapped suggestion or a press instruction in place of speech carries no consent. */
    isTap?: boolean;
    screen: string;
    text: string;
  }[];
}
const turnsOf = new WeakMap<AgentService["db"], Map<number, TurnState>>();
export const turnsIn = (db: AgentService["db"]) => {
  const byTurn = turnsOf.get(db) ?? new Map<number, TurnState>();
  turnsOf.set(db, byTurn);
  return byTurn;
};

/**
 * Whether the words a quote was found in may be ones he only tapped: Life wrote those, so they say what he picked, never
 * that he asked for a send or a deletion. Found in a tap and in other words of his too, it proves nothing either, unless
 * he wrote the very same words himself.
 */
const isTapped = (holding: TurnState["words"]) =>
  holding.some((w) => w.isTap === true) &&
  !(
    holding.some((w) => w.isTap !== true) &&
    new Set(holding.map((w) => foldedOf(w.text))).size === 1
  );
const TAPPED_ONLY =
  "he only tapped these words, which you wrote: they approve no send and no deletion. Ask a card for a send; for a deletion, quote where he asked for it in his own words.";

/** Only asks that reached a turn count, including failed turns. Never search answers or phone-supplied titles. */
const previousQuoteOf = (
  db: AgentService["db"],
  entry: number,
  said: string,
  mode?: WordsMode
): { entry: number; verbatim: string } | undefined => {
  for (const row of recentOwnerAsksBefore(db, entry)) {
    const text = hisOwnWordsOf({ words: row.words, ...screenOf(row.screen) });
    const verbatim = quoteOf(text, said);
    if (
      verbatim !== undefined &&
      !(mode === "consent" && isQuestionAskKey(row.askKey))
    ) {
      return { entry: row.id, verbatim };
    }
  }
  return undefined;
};

/**
 * What words are asked for: to act on, to keep as a quote, or as his consent (a deletion), which is always a quote of
 * words he wrote or spoke: never an answer he only tapped, and never his last words standing in for a paraphrase.
 */
type WordsMode = "act" | "consent" | "quote";

/** His words that `said` quotes as his consent, of this turn or a recent ask. */
function consentIn(
  db: AgentService["db"],
  state: TurnState,
  said: string
): string {
  const now = hisWordMatchOf(state, said);
  const isTapNow = now !== undefined && isTapped(now.holding);
  const source = isTapNow
    ? undefined
    : (now ?? previousQuoteOf(db, state.entry, said, "consent"));
  if (source) {
    return source.verbatim;
  }
  throw notDone(
    isTapNow || previousQuoteOf(db, state.entry, said)
      ? TAPPED_ONLY
      : "quote in `said` where he asked for this in his own words, from this turn or a recent ask."
  );
}

/**
 * Whether consent quote `said` in main-session turn `turn` rests on words sent by a connected assistant
 * (this turn, a steered/mixed turn containing an assistant ask, or an earlier turn including across restarts).
 * Used by `delete_from_memory` to require confirmation in Life's own app.
 */
export function isAssistantConsentIn(
  agentService: AgentService,
  turn: number | undefined,
  said: string
): boolean {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (!state) {
    return false;
  }
  if (state.words.some((w) => w.isFromConnectedAssistant === true)) {
    return true;
  }
  const now = hisWordMatchOf(state, said);
  if (now !== undefined && !isTapped(now.holding)) {
    return false;
  }
  const previous = previousQuoteOf(
    agentService.db,
    state.entry,
    said,
    "consent"
  );
  return (
    previous !== undefined && isAssistantEntry(agentService.db, previous.entry)
  );
}

/** Separate the act's arguments from its evidence. A paraphrase can direct an act but never become a quote. */
export function hisWordsIn(
  agentService: AgentService,
  turn: number | undefined,
  said: string,
  mode: WordsMode = "act"
): string {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (!state) {
    throw notDone("the main session acts only on a turn of his words.");
  }
  if (mode === "consent") {
    return consentIn(agentService.db, state, said);
  }
  if (said.trim()) {
    const now = hisWordMatchOf(state, said);
    // The button's setting stands in for speech: it can direct an act, never be kept as something he said.
    const isPressInstruction =
      mode === "quote" &&
      now !== undefined &&
      isTapped(now.holding) &&
      now.holding.some((w) => w.isPress === true && w.isTap === true);
    const source =
      (isPressInstruction ? undefined : now) ??
      previousQuoteOf(agentService.db, state.entry, said);
    if (source) {
      return source.verbatim;
    }
  }
  if (mode === "quote") {
    throw notDone(
      "quote the owner's words from this turn or a recent ask. An agent's answer is not an owner quote."
    );
  }
  const fallback = state.words.at(-1)?.text.trim();
  if (fallback === undefined || fallback === "") {
    throw notDone("provide what he asked in `said`.");
  }
  return fallback;
}

/**
 * His words of this very turn that `said` quotes (his ask or one steered into it), verbatim: no fallback to his last
 * words and no earlier ask, for a send at once on his ask (`sendOnHisAsk`), which rests on these words alone.
 */
export function hisWordsOfThisTurn(
  agentService: AgentService,
  turn: number | undefined,
  said: string | undefined
): string {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (!state) {
    throw notDone("the main session acts only on a turn of his words.");
  }
  if (state.isStopped === true) {
    throw notDone("he stopped this ask: nothing is sent on it.");
  }
  const matched =
    said !== undefined && said.trim() !== ""
      ? hisWordMatchOf(state, said)
      : undefined;
  if (
    (!matched || isTapped(matched.holding)) &&
    state.words.some((w) => w.isPress === true)
  ) {
    throw notDone(
      "Only confirmed words of his can approve `sendNow` on a press. Ask the ordinary card instead, without `sendNow`, for his Send."
    );
  }
  if (!matched) {
    throw notDone(
      "`sendNow` rests on his words of this ask alone: quote in `said` where he asks you to send it. An earlier ask, a paraphrase or nothing sends nothing."
    );
  }
  if (isTapped(matched.holding)) {
    throw notDone(TAPPED_ONLY);
  }
  return matched.verbatim;
}

/** Each turn's card submits, one after the other: two at once would each miss what the other asked. */
const inTurn = oneAtATimePer();

/**
 * Runs a card submit of main session turn `turn` in its turn, handed the drafts that turn already asked: a runtime that
 * repeats a call, or a model that retries one, gets the first card, never a second message.
 */
export const askCardInTurn = <T>(
  agentService: AgentService,
  turn: number | undefined,
  submit: (cards: Map<string, string>) => Promise<T>
) =>
  inTurn(String(turn), () => {
    const state =
      turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
    const cards = state?.askedDrafts ?? new Map<string, string>();
    if (state) {
      state.askedDrafts = cards;
    }
    return submit(cards);
  });

/** Locate the source of a handoff, refusing collisions between steered asks on different screens. */
export function hisWordsEntryOf(
  agentService: AgentService,
  turn: number | undefined,
  said: string
) {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (state === undefined) {
    return null;
  }
  const matched = hisWordMatchOf(state, said);
  if (matched === undefined) {
    return (
      previousQuoteOf(agentService.db, state.entry, said)?.entry ?? state.entry
    );
  }
  if (new Set(matched.holding.map((w) => foldedOf(w.text))).size > 1) {
    throw notDone(
      "`said` is in more than one of his asks of this turn: quote more of the one this act is for."
    );
  }
  if (new Set(matched.holding.map((w) => w.screen)).size > 1) {
    throw notDone(
      "he asked this in the same words about different things on his screen: tell him, and ask him to send each again on its own."
    );
  }
  return entryOfScope(agentService.db, matched.holding[0]?.ask ?? matched.ask);
}

/** The thread entry of one ask's durable scope (`askScopeOfAsk`). */
const entryOfScope = (db: AgentService["db"], scope: string) =>
  scope.startsWith("entry:")
    ? Number(scope.slice("entry:".length))
    : askEntryOf(db, scope.slice("ask:".length))?.id;

/**
 * Why a send on his words `said` waits for his own Send now, asked again until it goes: an ask of this turn that holds
 * them closed because he turned to something else, so a "don't" he said after it never reached Life. The same words
 * asked again count by the newest ask, which frees them; asks with other words around them could each be the one meant,
 * so any of them holds. An ask that can't be found or read holds too. So does anything he deleted since the turn began
 * (his ruling of 29 Dec 2026): the message may have been written from it, and only his own Send says it goes.
 */
export function sendHoldOf(
  agentService: AgentService,
  turn: number | undefined,
  said: string
): () => string | undefined {
  const { db } = agentService;
  const state = turn === undefined ? undefined : turnsIn(db).get(turn);
  const holding = (state && hisWordMatchOf(state, said)?.holding) ?? [];
  const isOneRequest = new Set(holding.map((w) => foldedOf(w.text))).size === 1;
  const selected = isOneRequest ? holding.slice(-1) : holding;
  const entries = selected.map((w) => entryOfScope(db, w.ask));
  return () => {
    try {
      if (entries.length === 0) {
        return TURNED_AWAY;
      }
      if (
        selected.some((w) => w.isFromConnectedAssistant === true) ||
        state?.words.some((w) => w.isFromConnectedAssistant === true) === true
      ) {
        return ASSISTANT_ASK_HELD;
      }
      for (const id of entries) {
        if (id === undefined) {
          return TURNED_AWAY;
        }
        if (isAssistantEntry(db, id)) {
          return ASSISTANT_ASK_HELD;
        }
        const why = requestSendHoldOf(db, id);
        if (why !== undefined) {
          return why;
        }
      }
      const began =
        turn === undefined ? undefined : turnOf(db, turn)?.started_at;
      return began !== undefined && hasDeletedSince(new Date(began))
        ? DELETED_HELD
        : undefined;
    } catch {
      return TURNED_AWAY;
    }
  };
}

/**
 * His thread entry holding the words `said` quotes, of this turn or a recent ask (as `hisWordsIn`'s quote): none for a
 * paraphrase, nor for words he only tapped.
 */
export function hisQuotedEntryOf(
  agentService: AgentService,
  turn: number | undefined,
  said: string
): number | undefined {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (state === undefined) {
    return undefined;
  }
  const holding = hisWordMatchOf(state, said)?.holding;
  if (holding === undefined) {
    return said.trim() === ""
      ? undefined
      : previousQuoteOf(agentService.db, state.entry, said, "consent")?.entry;
  }
  return holding.every((w) => w.isTap !== true)
    ? (hisWordsEntryOf(agentService, turn, said) ?? undefined)
    : undefined;
}

/** A message's words as `said` is matched against them whole: no accents, case or outer spaces. */
const foldedOf = (text: string) => folded(text).out.trim();

/** Never join fragments across asks to manufacture a quote. */
const quoteOf = (text: string, said: string): string | undefined =>
  foldedOf(text) === foldedOf(said) ? text : locate(said, [text])?.verbatim;

const hisWordMatchOf = (
  { words }: TurnState,
  said: string
):
  | {
      ask: string;
      holding: TurnState["words"];
      isSpoken: boolean;
      verbatim: string;
    }
  | undefined => {
  const wanted = foldedOf(said);
  if (!wanted) {
    return undefined;
  }
  const whole = words.filter((w) => foldedOf(w.text) === wanted);
  const holding =
    whole.length > 0 ? whole : words.filter((w) => locate(said, [w.text]));
  const [first] = holding;
  if (first === undefined) {
    return undefined;
  }
  return {
    ask: first.ask,
    holding,
    isSpoken: holding.some((w) => w.isSpoken),
    verbatim: quoteOf(first.text, said) ?? first.text,
  };
};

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
    turn !== undefined && turnsIn(agentService.db).get(turn)?.isTap === true
      ? "edit:tap"
      : "edit:words";
  return [...new Set(changed?.map((c) => (c.startsWith("edit:") ? by : c)))];
}

/**
 * Apply spoken restrictions to spoken asks and to earlier evidence without reliable typed provenance.
 */
export function isSpokenWords(
  agentService: AgentService,
  turn: number | undefined,
  said: string
): boolean {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (!state) {
    return false;
  }
  const match = hisWordMatchOf(state, said);
  if (state.words[0]?.isLive === true) {
    // Typed words joining a live voice turn keep their typed power; prior entries remain non-typed.
    return match?.isSpoken !== false;
  }
  return (
    state.words[0]?.isSpoken === true ||
    // Prior entries do not prove typed origin. Only current typed words can authorize typed-only changes.
    match?.isSpoken !== false
  );
}

/** What the main session did on its turn `turn`, by one of its agent tool server's acts, in order, kept on its thread entry. */
export function keepAct(
  agentService: AgentService,
  turn: number,
  act: MainSessionAct
) {
  const state = turnsIn(agentService.db).get(turn);
  state?.acts.push(act);
  // Durable at once: a write that landed keeps its receipt if the turn then fails, stops or restarts,
  // and one that lands after the turn ended (his Stop mid-write) still reaches its root entry.
  const entry =
    state?.entry ?? firstThreadEntryOfTurn(agentService.db, turn)?.id;
  if (entry !== undefined) {
    keepThreadEntryAct(agentService.db, entry, act);
  }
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
  key !== undefined && key !== "" ? `ask:${key}` : `entry:${entry}`;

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
 * Life's old name, kept: the ledger stores it. Scoped by the turn's ask. Use hisWordsEntryOf to identify
 * an individual ask steered into the same turn.
 */
export const askLifeRefOf = (
  agentService: AgentService,
  turn: number | undefined,
  act: string,
  args: unknown
) =>
  `tell-life:${askScopeOf(agentService, turn)}:${act}:${digest("sha256", JSON.stringify(args), 12)}`;

/** `askLifeRefOf` for a worker's act, scoped by the told ask `ask` it quotes. */
export const toldAskRefOf = (ask: string, act: string, args: unknown) =>
  `tell-life:${ask}:${act}:${digest("sha256", JSON.stringify(args), 12)}`;

/** His thread entry of main session turn `turn`; none outside a turn of his words. */
export const entryOfTurn = (
  agentService: AgentService,
  turn: number | undefined
) =>
  turn === undefined ? undefined : turnsIn(agentService.db).get(turn)?.entry;

/**
 * How main session turn `turn` tells his phone's live answer to confirm a Face ID check inline (a `face_id` line with
 * its card's `ref` and `cardVersion`), when its ask was typed in his phone's Ask Life and the turn still runs; else undefined. Code alone:
 * no model chooses it. A line that fails to go never breaks the turn (the card's push follows its grace).
 */
export function faceIdInAppOf(
  agentService: AgentService,
  turn: number | undefined
): ((ref: string, cardVersion: string) => void) | undefined {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (state?.isInApp !== true || state.isStopped === true) {
    return undefined;
  }
  return (ref, cardVersion) => {
    try {
      state.say({ cardVersion, kind: "face_id", ref });
    } catch {
      // His phone went: the held card pushes once its grace ends.
    }
  };
}

/** Life's eyes on his words of main session turn `turn`: work handed on from them. */
export function eyesOn(agentService: AgentService, turn: number | undefined) {
  const state =
    turn === undefined ? undefined : turnsIn(agentService.db).get(turn);
  if (state) {
    lifeReacts(agentService, state.entry, EYES, state.say);
  }
}
