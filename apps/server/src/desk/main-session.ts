import { clock, MIN } from "../core/clock";
import { digest } from "../core/hash";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { asksAnswererOf } from "../core/settings";
import { agentOf, assignmentOf, MAIN_ASK, openTurn } from "../host/desk-read";
import { MOVE_REASONS } from "../host/move-read";
import { type CHANGES, isRedraftOf } from "../memory/card-request";
import { folded, locate } from "../memory/quote-check";
import { lifeRefsOf } from "../memory/refs";
import type {
  MainSessionAct,
  MainSessionAnswer,
  MainSessionLine,
} from "../records/main-session-wire";
import { runAgentTurn } from "./agent-turns/run-agent-turn";
import { sessionAgentOf } from "./agent-turns/settle-agent-turn";
import type { Desk } from "./desk-store";
import { carriedOf, freshenSession, isOutgrown } from "./main-session-fresh";
import { hearAnswer } from "./main-session-lines";
import { answerOutside } from "./main-session-outside";
import {
  type Ask,
  MAIN_BRIEF,
  messageOf,
  steeredOf,
} from "./main-session-prompt";
import {
  roleAssignmentOf,
  roleStartBlockOf,
  standingAgentOf,
} from "./role-agents";
import { runnableAgentOf } from "./runtime-fallback";
import {
  PrePromptCancelled,
  type Run,
  type RunEnd,
  type Runtime,
} from "./runtimes/contract";
import { blankDeletedThreadEntries } from "./thread-deletions";
import {
  answerEntry,
  askEntryOf,
  endEntryWith,
  openEntry,
  react,
} from "./thread-entries";

// The main session (Ask Life, his decisions of 21 Nov 2026; the study of that day): the registered agent in role
// `main`, registered by the desk from its start (`standUp`), its session made on his first words, woken only by them
// (never by the clock: `dueOf`). Each ask is one thread entry (`thread_entry`, the desk's store) and one desk turn (cause
// `main_ask`, claimed with `outcome = null` via `runAgentTurn` and settled as `replied` on completion via `settleAgentTurn`,
// with its usage, no reminder, no wait) on one session
// the runtime keeps open across asks (`Runtime.talk`), made again once gone (deleted, archived) or outgrown
// (`main-session-fresh.ts`, its first message then opening with his last exchanges): its brief is never a
// message but its standing instructions, sent from code on every open (`mainAgentOf`), so a brief changed by an update
// reaches the same session and its conversation; an ask while one runs waits its turn. His presence on the Ask
// Life screen keeps the session open (`keepMainSession`). Its answer is its Markdown, with Life's blocks
// (`records/answer-blocks.ts`) checked before he sees them. It runs as one of his own sessions in full and acts on his
// word with full power (his yes of 21 Nov 2026): its door's acts (`door-mcp.ts`) each take `said`, his words of this
// ask found by `hisWordsIn`; the send guard still refuses its sends and his connector's writes, so anything outward in
// his name stays a card he taps.

/** How long one ask's turn may run: past it, its run is cancelled, the entry ends with `COULD_NOT_FINISH` and the next ask runs. */
const MAIN_TURN_LIMIT = 5 * MIN;
const COULD_NOT_FINISH = "I couldn't finish that.";
/** How long a cancelled run has to end before its session is stopped. */
const STOP_WAIT = 30_000;

/** How many asks are kept by his app's key: a retry of one replays its lines and ends as it does, never asks twice. */
const ASKS_KEPT = 20;

/** Life's reaction on his words when work is handed on (never to say it got them: it always does, his word of 4 Dec 2026). */
const EYES = "👀";
/** What his phone says while the main session is stopped (his T3 trial stopped it, 4 Dec 2026). */
const MAIN_STOPPED = "Life's main session is stopped.";

type AskPhase = "queued" | "opening" | "running" | "settled";

interface ActiveAsk {
  abort: AbortController;
  cancelRun?: () => Promise<void>;
  /** Its answer, once its turn is under way. */
  ended?: Promise<MainSessionAnswer>;
  phase: AskPhase;
  /** Gives its running turn his next ask's words (`Runtime.steer`): whether the runtime took them. */
  steer?: (next: Ask) => Promise<boolean>;
}

interface Heard extends ActiveAsk {
  end: Promise<MainSessionAnswer>;
  hearers: Set<(l: MainSessionLine) => void>;
  lines: MainSessionLine[];
  words?: string;
}
const asksOf = new WeakMap<Desk["db"], Map<string, Heard>>();
/** The ask currently opening or running on `db`'s main session: what legacy keyless Stop targets. */
const currentAskOf = new WeakMap<Desk["db"], ActiveAsk>();
/** One running turn of his words: his words, its thread entry, its durable ask key, its acts in order and how it speaks to his phone. */
interface TurnState {
  acts: MainSessionAct[];
  /** Client-provided durable ask key (`MainSessionAsk.key`), if any. */
  askKey?: string;
  entry: number;
  /** His words were spoken to Life (`Ask.spoken`): its answer never reaches his phone's ask, so no `setting` act does. */
  isSpoken: boolean;
  /** His words are what he tapped (`MainSessionAsk.tap`). */
  isTap: boolean;
  say: (l: MainSessionLine) => void;
  /** His words of the ask, then of each ask steered into its turn. */
  words: string[];
}
const turnsOf = new WeakMap<Desk["db"], Map<number, TurnState>>();
const turnsIn = (db: Desk["db"]) => {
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
export function hisWordsIn(desk: Desk, turn: number | undefined, said: string) {
  const words =
    turn === undefined ? undefined : turnsIn(desk.db).get(turn)?.words;
  if (words === undefined) {
    throw new Error(NOT_HIS);
  }
  // His whole words of one message (an ask, or one steered into its turn), however short.
  const wanted = folded(said).out.trim();
  const whole = wanted
    ? words.find((w) => folded(w).out.trim() === wanted)
    : undefined;
  if (whole !== undefined) {
    return whole;
  }
  const found = locate(said, words);
  if (!found) {
    throw new Error(NOT_HIS);
  }
  return found.verbatim;
}

/**
 * What a card the main session asks on its turn `turn` says changed: a redraft (`edit:tap` or `edit:words`, whichever it
 * wrote) is said by how he asked it, from his ask (`tap`), never by the session.
 */
export function changedOn(
  desk: Desk,
  turn: number | undefined,
  changed: readonly (typeof CHANGES)[number][] | undefined
) {
  if (!isRedraftOf(changed)) {
    return changed;
  }
  const by =
    turn !== undefined && turnsIn(desk.db).get(turn)?.isTap
      ? "edit:tap"
      : "edit:words";
  return [...new Set(changed?.map((c) => (c.startsWith("edit:") ? by : c)))];
}

/** Whether turn `turn`'s words were spoken to Life, not sent from his phone's Ask Life. */
export const isSpokenTurn = (desk: Desk, turn: number | undefined) =>
  turn !== undefined && turnsIn(desk.db).get(turn)?.isSpoken === true;

/** What the main session did on its turn `turn`, by one of its door's acts, in order. */
export function keepAct(desk: Desk, turn: number, act: MainSessionAct) {
  turnsIn(desk.db).get(turn)?.acts.push(act);
}

/** Puts Life's reaction `r` on his words of entry `entry` (replacing its earlier one), and tells his phone when the turn is running. */
function lifeReacts(
  desk: Desk,
  entry: number,
  r: string,
  say?: (l: MainSessionLine) => void
) {
  if (react(desk.db, entry, "life", r) === "changed") {
    say?.({ kind: "reaction", with: r });
  }
}

/** The main session's agent and its own assignment: registered when none stands, else why there is none. */
async function mainOf(desk: Desk) {
  const { db } = desk;
  if (standingAgentOf(db, "main")?.status === "stopped") {
    return { why: MAIN_STOPPED };
  }
  const blocked = await roleStartBlockOf(desk, "main", () =>
    clock().toISOString()
  );
  const place = db.transaction(() =>
    roleAssignmentOf(desk, "main", MAIN_BRIEF, blocked)
  )();
  if ("why" in place) {
    return place;
  }
  const s = assignmentOf(db, place.assignment);
  const a = s && agentOf(db, s.agent_id);
  return a && s ? { a, s } : { why: "the main session is not registered" };
}

/**
 * His presence on the Ask Life screen: keeps the main session's session open, when it stands and has one (none: his
 * first words make it; presence makes nothing). Why not, when it can't.
 */
export async function keepMainSession(desk: Desk) {
  // Asks answered from outside: no session of Life's to keep.
  if (asksAnswererOf()) {
    return;
  }
  const a = standingAgentOf(desk.db, "main");
  const runtime = a && desk.runtimes[a.runtime];
  if (!(a?.status === "active" && a.session && runtime)) {
    if (a?.status === "stopped") {
      return MAIN_STOPPED;
    }
    return a?.session && !runtime
      ? MOVE_REASONS.blocked(a.runtime)
      : "Life's main session opens on your first words.";
  }
  // An outgrown session is not warmed: the next ask replaces it.
  if (isOutgrown(desk.db, a.id, a.session)) {
    return;
  }
  try {
    await runtime.keep(mainAgentOf(a), a.session);
  } catch (error) {
    log("desk.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "keep",
    });
    return errorOf(error).error;
  }
}

/**
 * The main session's agent as its runtime opens it: its rules are the code's `MAIN_BRIEF`, read at each open and held as
 * standing instructions (`Open`'s `isAsk`), never the stored brief nor a registered agent's contract (`rulesOf`: its
 * `set_wait` and `finish` are refused at this door).
 */
const mainAgentOf = (a: Parameters<typeof sessionAgentOf>[0]) => ({
  ...sessionAgentOf(a),
  rules: MAIN_BRIEF,
});

/** The asks of the main session waiting or running, in order, per desk: each runs once the one before it ends. */
const queueOf = new WeakMap<
  Desk["db"],
  { last: Promise<unknown>; waiting: number }
>();

/** Resolves when `before` finishes, or immediately with `"aborted"` if `signal` aborts while queued. */
function waitForTurn(
  before: Promise<unknown>,
  signal: AbortSignal
): Promise<"ready" | "aborted"> {
  if (signal.aborted) {
    return Promise.resolve("aborted");
  }
  return new Promise((resolve) => {
    const onAbort = () => resolve("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
    before.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(signal.aborted ? "aborted" : "ready");
    });
  });
}

/** One ask, as one turn of the main session once the asks before it end: each line `say`s as it comes; its answer. */
async function answer(
  desk: Desk,
  ask: Ask,
  entry: number,
  say: (l: MainSessionLine) => void,
  handle: ActiveAsk,
  asked: () => void
): Promise<MainSessionAnswer> {
  const { db } = desk;
  // Answered from outside (`main-session-outside.ts`): no turn and no queue, each ask waits on its own answer.
  const answerer = asksAnswererOf();
  if (answerer) {
    say({ kind: "status", state: "handed" });
    asked();
    handle.phase = "running";
    // A keyless Stop stops the latest ask.
    currentAskOf.set(db, handle);
    try {
      return await answerOutside(
        desk,
        ask,
        entry,
        say,
        handle.abort.signal,
        (e) => lifeReacts(desk, entry, e, say)
      );
    } finally {
      if (currentAskOf.get(db) === handle) {
        currentAskOf.delete(db);
      }
    }
  }
  const q = queueOf.get(db) ?? { last: Promise.resolve(), waiting: 0 };
  queueOf.set(db, q);
  // A second ask while one runs: written words go into the running turn when its runtime takes them (Nod's steering,
  // 3 Dec 2026), and his phone shows Life thinking; else, and behind a queued ask, they wait their turn (`queued`).
  const running = currentAskOf.get(db);
  if (
    q.waiting === 1 &&
    !ask.spoken &&
    running?.phase === "running" &&
    running.ended &&
    (await running.steer?.(ask))
  ) {
    asked();
    say({ kind: "thinking" });
    handle.phase = "running";
    handle.cancelRun = running.cancelRun;
    // A Stop that came while the steer was on its way stops the turn it went into.
    if (handle.abort.signal.aborted) {
      await handle.cancelRun?.();
    }
    return steeredEnd(db, entry, await running.ended);
  }
  const before = q.last;
  if (q.waiting > 0) {
    say({ kind: "status", state: "queued" });
  }
  const slot = Promise.withResolvers<void>();
  q.waiting += 1;
  q.last = slot.promise.finally(() => {
    q.waiting -= 1;
  });
  const waited = await waitForTurn(before, handle.abort.signal);
  if (waited === "aborted") {
    // Keyed Stop while queued: end immediately without waiting on `before` or claiming a turn.
    before.then(() => slot.resolve());
    endEntryWith(db, entry, "cancelled", true);
    return { entry, kind: "error", what: "cancelled" };
  }
  handle.phase = "opening";
  say({ kind: "thinking" });
  currentAskOf.set(db, handle);
  try {
    handle.ended = answerNow(desk, ask, entry, say, handle, asked);
    return await handle.ended;
  } finally {
    if (currentAskOf.get(db) === handle) {
      currentAskOf.delete(db);
    }
    slot.resolve();
  }
}

/**
 * How an ask steered into a running turn ends, with that turn: its words answered there (nothing here), or the
 * same failure.
 */
function steeredEnd(
  db: Desk["db"],
  entry: number,
  ran: MainSessionAnswer
): MainSessionAnswer {
  if (ran.kind !== "reply") {
    endEntryWith(db, entry, ran.what, true);
    return { entry, kind: "error", what: ran.what };
  }
  answerEntry(db, entry, { refs: [], text: "" });
  return { acts: [], entry, kind: "reply", refs: [], text: "" };
}

/**
 * How run `run` ends: past `limit` it is cancelled (`Runtime.cancel`), and when that does not end it within `stopWait`,
 * its session is stopped (`Runtime.stop`); either way it ends `COULD_NOT_FINISH` and the queue moves on.
 */
async function endWithinLimitTracked(
  runtime: Pick<Runtime, "cancel" | "stop">,
  run: Run & { ref: string },
  limit = MAIN_TURN_LIMIT,
  stopWait = STOP_WAIT
): Promise<{ end: RunEnd; isEndedSettled: boolean }> {
  const within = (ms: number) =>
    Promise.race([run.ended, Bun.sleep(ms).then(() => null)]);
  const end = await within(limit);
  if (end) {
    return { end, isEndedSettled: true };
  }
  await runtime.cancel(run.ref).catch(() => undefined);
  let cancelled = await within(stopWait);
  if (!cancelled) {
    await runtime.stop(run.ref).catch(() => undefined);
    cancelled = await within(stopWait);
  }
  return {
    end: { ...cancelled, ok: false, why: COULD_NOT_FINISH },
    isEndedSettled: cancelled !== null,
  };
}

export async function endWithinLimit(
  runtime: Pick<Runtime, "cancel" | "stop">,
  run: Run & { ref: string },
  limit = MAIN_TURN_LIMIT,
  stopWait = STOP_WAIT
) {
  return (await endWithinLimitTracked(runtime, run, limit, stopWait)).end;
}

/** One ask's turn, run now through the unified agent-turn lifecycle. */
async function answerNow(
  desk: Desk,
  ask: Ask,
  entry: number,
  say: (l: MainSessionLine) => void,
  handle: ActiveAsk,
  asked: () => void
): Promise<MainSessionAnswer> {
  const { db } = desk;
  const failed = (what: string): MainSessionAnswer => ({
    entry,
    kind: "error",
    what,
  });
  const failBeforeTurn = (what: string, isEnded = Boolean(ask.spoken)) => {
    endEntryWith(db, entry, what, isEnded);
    return failed(what);
  };
  if (handle.abort.signal.aborted) {
    return failBeforeTurn("cancelled", true);
  }
  const main = await mainOf(desk);
  if ("why" in main) {
    return failBeforeTurn(main.why);
  }
  const { s } = main;
  const a = await runnableAgentOf(desk, main.a);
  const runtime = desk.runtimes[a.runtime];
  if (!runtime) {
    return failBeforeTurn(`no runtime ${a.runtime}`);
  }
  const state: TurnState = {
    acts: [],
    askKey: ask.key,
    entry,
    isSpoken: ask.spoken !== undefined,
    isTap: ask.tap === true,
    say,
    words: [ask.words ?? ""],
  };
  const heard = hearAnswer(desk, entry, ask.catalog, say, (emoji) =>
    lifeReacts(desk, entry, emoji, say)
  );
  let claimedTurn: number | undefined;
  let answerResult: MainSessionAnswer | undefined;
  try {
    const result = await runAgentTurn(desk, {
      agent: a,
      assignmentId: s.id,
      awaitEnd: (run, { ref }) =>
        endWithinLimitTracked(runtime, { ...run, ref: ref ?? "" }),
      beforeDispatch: (turn) => {
        claimedTurn = turn;
        turnsIn(db).set(turn, state);
      },
      cause: MAIN_ASK,
      dispatch: async ({ signal }) => {
        if (signal.aborted) {
          throw new PrePromptCancelled("cancelled");
        }
        // A session gone or outgrown is made again, with his last exchanges; a brief changed in code reaches the same one.
        const isFresh = await freshenSession(db, runtime, a);
        if (signal.aborted) {
          throw new PrePromptCancelled("cancelled");
        }
        const run = await runtime.talk(
          mainAgentOf(a),
          isFresh ? null : a.session,
          `${isFresh ? carriedOf(db, entry) : ""}${messageOf(db, ask, entry)}`,
          heard.hear,
          signal
        );
        const cancelRun = () => runtime.cancel(run.ref).catch(() => undefined);
        handle.phase = "running";
        handle.cancelRun = cancelRun;
        handle.steer = async (next) => {
          // His words of the steered ask count as this ask's (`hisWordsIn`) from before the turn can act on them.
          const words = next.words ?? "";
          state.words.push(words);
          const isTaken = await runtime
            .steer(run.ref, steeredOf(db, next))
            .catch(() => false);
          if (!isTaken) {
            state.words.splice(state.words.lastIndexOf(words), 1);
          }
          return isTaken;
        };
        if (signal.aborted) {
          await cancelRun();
        }
        return {
          cancel: cancelRun,
          isFresh,
          kind: "launched",
          run,
          session: { link: run.link, ref: run.ref },
        };
      },
      onDispatched: () => {
        // His words reached the session only now: a failure before keeps no retry key, so a retry asks again.
        asked();
        // The stored brief follows the code's, as a record (the agents view's title reads it); no session hangs on it.
        if (a.brief !== MAIN_BRIEF) {
          db.run("update agent set brief = ? where id = ?", [MAIN_BRIEF, a.id]);
        }
      },
      prepareSettleInTx: async (end) => {
        if (!end.ok) {
          const why = end.why ?? "the session failed";
          answerResult = failed(why);
          return (txDb) => endEntryWith(txDb, entry, why, true);
        }
        const text = await heard.text();
        // A reaction alone is an answer: an act done with nothing to add.
        if (!(text || heard.reaction)) {
          const why = "Life gave no answer.";
          answerResult = failed(why);
          return (txDb) => endEntryWith(txDb, entry, why, true);
        }
        const refs = [...new Set([...lifeRefsOf(text), ...heard.refs])];
        answerResult = {
          acts: state.acts,
          entry,
          kind: "reply",
          ...(heard.reaction ? { reaction: heard.reaction } : {}),
          refs,
          text,
        };
        return (txDb) => {
          // An entry his deletion named during the turn is blanked first, and takes no answer.
          blankDeletedThreadEntries(txDb);
          answerEntry(txDb, entry, { refs, text });
        };
      },
      signal: handle.abort.signal,
      threadEntryId: entry,
    });
    if (result.kind === "busy") {
      return failBeforeTurn("Life is still answering your last words.");
    }
    if (result.kind === "refused") {
      return result.reason === "cancelled"
        ? failBeforeTurn("cancelled", true)
        : failBeforeTurn(
            "Life's main session is busy or closed: send your words again."
          );
    }
    return answerResult ?? failed("the session failed");
  } finally {
    if (claimedTurn !== undefined) {
      turnsIn(db).delete(claimedTurn);
    }
  }
}

/**
 * An ask stored under key `key` before this process knew it (a retry after a restart): its answer as stored, or why
 * not (other words); a stored ask that never ended runs again on its entry. Never rewrites what was answered.
 */
export function storedAnswerOf(
  db: Desk["db"],
  key: string,
  words: string | undefined
): MainSessionAnswer | { entry: number } | undefined {
  const e = askEntryOf(db, key);
  if (!e) {
    return;
  }
  if (e.words !== (words ?? "")) {
    return { kind: "error", what: "Not done: this key asked other words." };
  }
  if (!e.answered_at) {
    // A non-null `turn_id` means a turn was claimed and never proven unstarted: never auto-replay a possibly dispatched ask.
    if (e.turn_id !== null) {
      return {
        entry: e.id,
        kind: "error",
        what: e.error ?? "Life restarted before answering.",
      };
    }
    return { entry: e.id };
  }
  return e.answer === null
    ? { entry: e.id, kind: "error", what: e.error ?? "Life gave no answer." }
    : {
        acts: [],
        entry: e.id,
        kind: "reply",
        refs: JSON.parse(e.refs) as string[],
        text: e.answer,
      };
}

/** Whether this process is asking the main session the ask kept under key `key` (queued, opening, or running). */
export const isAsking = (desk: Desk, key: string) => {
  const h = asksOf.get(desk.db)?.get(key);
  return Boolean(h && h.phase !== "settled");
};

/** His reaction to Life's entry `entry` (null: taken off): kept on it, never his word for an act or an answer; it starts no turn of the main session (on an agent's late reply it wakes that agent: `react`). Why not, when it can't be. */
export const reactToEntry = (desk: Desk, entry: number, r: string | null) =>
  react(desk.db, entry, "owner", r) === "missing"
    ? `No entry ${entry} to react to.`
    : undefined;

/**
 * His Stop: when `key` is given, binds to that exact queued, opening, or running ask (late keyed Stop leaves the next
 * ask alone); without `key`, preserves legacy current-turn behavior. Why not, when nothing matching runs.
 */
export async function stopMainSession(desk: Desk, key?: string) {
  if (key !== undefined) {
    const h = asksOf.get(desk.db)?.get(key);
    if (!h || h.phase === "settled") {
      return "Life is not answering anything now.";
    }
    h.abort.abort();
    await h.cancelRun?.();
    return;
  }
  const current = currentAskOf.get(desk.db);
  if (current && current.phase !== "settled") {
    current.abort.abort();
    await current.cancelRun?.();
    return;
  }
  const a = standingAgentOf(desk.db, "main");
  const turn = a && openTurn(desk.db, a.id);
  const runtime = a && desk.runtimes[a.runtime];
  if (!(turn?.cause === MAIN_ASK && a?.session && runtime)) {
    return "Life is not answering anything now.";
  }
  await runtime.cancel(a.session);
}

/**
 * His words to the main session (`ask.words`), its lines heard by `hear` as they come; its answer. Each ask is one
 * thread entry. A retry under the same key (one of the last `ASKS_KEPT` that reached the session) replays the lines so
 * far and ends with the same answer: never asked twice; the key with other words is refused. An ask that never reached
 * the session (busy, no place, a session that would not take it) is not kept, but a spoken one ends there, its error
 * his line.
 */
export function askMainSession(
  desk: Desk,
  ask: Ask,
  hear: (l: MainSessionLine) => void
): Promise<MainSessionAnswer> {
  const byKey = asksOf.get(desk.db) ?? new Map<string, Heard>();
  asksOf.set(desk.db, byKey);
  const known = ask.key ? byKey.get(ask.key) : undefined;
  if (known && known.words !== ask.words) {
    return Promise.resolve({
      kind: "error",
      what: "Not done: this key asked other words.",
    });
  }
  if (known) {
    for (const l of known.lines) {
      hear(l);
    }
    known.hearers.add(hear);
    return known.end;
  }
  const lines: MainSessionLine[] = [];
  const hearers = new Set([hear]);
  const say = (l: MainSessionLine) => {
    lines.push(l);
    for (const h of hearers) {
      h(l);
    }
  };
  const { key } = ask;
  const stored = key ? storedAnswerOf(desk.db, key, ask.words) : undefined;
  if (stored && "kind" in stored) {
    return Promise.resolve(stored);
  }
  let isAsked = false;
  const entry = stored?.entry ?? openEntry(desk.db, ask);
  // His phone says where his ask stands, never "thinking" before anything thinks (his word of 4 Dec 2026).
  say({ kind: "status", state: "received" });
  const handle: ActiveAsk = {
    abort: new AbortController(),
    phase: "queued",
  };
  const end = answer(desk, ask, entry, say, handle, () => {
    isAsked = true;
  })
    .catch((error: unknown): MainSessionAnswer => {
      const what = errorOf(error).error;
      endEntryWith(desk.db, entry, what, isAsked || ask.spoken);
      return { entry, kind: "error", what };
    })
    .then((answered) => {
      handle.phase = "settled";
      if (key && !isAsked && !handle.abort.signal.aborted) {
        byKey.delete(key);
      }
      return answered;
    });
  if (key) {
    const heard: Heard = Object.assign(handle, {
      end,
      hearers,
      lines,
      words: ask.words,
    });
    byKey.set(key, heard);
    // Only an ask that ended is forgotten: a running one is never asked twice.
    const oldest = [...byKey].find(([, h]) => h.phase === "settled")?.[0];
    if (byKey.size > ASKS_KEPT && oldest) {
      byKey.delete(oldest);
    }
  }
  return end;
}

/**
 * The durable scope of an Ask Life turn's outgoing receipt: its client `ask_key` when present, else its `thread_entry`
 * id, else the numeric turn id (never a `-1` sentinel).
 */
function askScopeOf(desk: Desk, turn: number | undefined) {
  const state = turn === undefined ? undefined : turnsIn(desk.db).get(turn);
  if (state?.askKey) {
    return `ask:${state.askKey}`;
  }
  if (state) {
    return `entry:${state.entry}`;
  }
  if (turn !== undefined) {
    const row = desk.db
      .query<{ ask_key: string | null; id: number }, [number]>(
        "select id, ask_key from thread_entry where turn_id = ? limit 1"
      )
      .get(turn);
    if (row) {
      return row.ask_key ? `ask:${row.ask_key}` : `entry:${row.id}`;
    }
    return `turn:${turn}`;
  }
  return "none";
}

/**
 * The ref of an ask of the desk one of the main session's acts records on its turn `turn`: keyed by the durable ask
 * key (or thread entry id when keyless), act and its arguments, so retrying the same ask across dispatch or restart
 * never duplicates handoffs or outgoing acts, and two distinct acts never share a ref. Its `tell-life:` prefix is Ask
 * Life's old name, kept: the ledger stores it.
 */
export const askLifeRefOf = (
  desk: Desk,
  turn: number | undefined,
  act: string,
  args: unknown
) =>
  `tell-life:${askScopeOf(desk, turn)}:${act}:${digest("sha256", JSON.stringify(args), 12)}`;

/** His thread entry of main session turn `turn`; none outside a turn of his words. */
export const entryOfTurn = (desk: Desk, turn: number | undefined) =>
  turn === undefined ? undefined : turnsIn(desk.db).get(turn)?.entry;

/** Life's eyes on his words of main session turn `turn`: work handed on from them. */
export function eyesOn(desk: Desk, turn: number | undefined) {
  const state = turn === undefined ? undefined : turnsIn(desk.db).get(turn);
  if (state) {
    lifeReacts(desk, state.entry, EYES, state.say);
  }
}
