import {
  agentOf,
  assignmentOf,
  MAIN_ASK,
} from "../../agent-service-reads/agent-service-read";
import { askFilesOf } from "../../agent-service-reads/ask-files";
import { MOVE_REASONS, moveOn } from "../../agent-service-reads/move-read";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { lifeRefsOf } from "../../memory/refs/refs";
import type {
  AskFile,
  MainSessionAnswer,
  MainSessionLine,
} from "../../wire/main-session-wire";
import { hisOwnWordsOf } from "../../wire/main-session-wire";
import { runAgentTurn } from "../agent-turns/run-agent-turn";
import { readMainBrief } from "../assignments/agent-packet";
import {
  roleAssignmentOf,
  roleStartBlockOf,
  standingAgentOf,
} from "../assignments/role-agents";
import { sessionAgentFor } from "../assignments/session-agent";
import { movedLinesOf } from "../moves/moved-lines";
import type { RunEnd, Runtime } from "../runtimes/contract";
import { PrePromptCancelled } from "../runtimes/contract";
import {
  applyRuntimeFallbackIfNeeded,
  runtimeFor,
} from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import { updateAgentProfile } from "../store/agent-session-writes";
import {
  linkThreadEntryTurn,
  unlinkThreadEntryTurn,
} from "../store/thread-writes";
import {
  carriedOf,
  compactSession,
  freshenSession,
  isCompactable,
  isCompacting,
  isOutgrown,
  keptNow,
} from "./main-session-fresh";
import { hearAnswer } from "./main-session-lines";
import type { Ask } from "./main-session-prompt";
import { messageOf, steeredOf } from "./main-session-prompt";
import type { TurnState } from "./main-session-turn-state";
import {
  askScopeOfAsk,
  lifeReacts,
  screenKeyOf,
  turnsIn,
} from "./main-session-turn-state";
import { COULD_NOT_FINISH, endWithinLimit } from "./main-turn-limit";
import { blankDeletedThreadEntries } from "./thread-deletions";
import {
  answerEntry,
  askEntryOf,
  endEntryWith,
  openEntry,
  react,
  recordTold,
} from "./thread-entries";

// The main session (Ask Life, his decisions of 21 Nov 2026; the study of that day): the registered agent in role
// `main`, registered by the agent service from its start (`standUp`), its session made on his first words, woken only by them
// (never by the clock: `dueOf`). Each ask is one thread entry (`thread_entry`, the agent service's store) and one agent service turn (cause
// `main_ask`, claimed with `outcome = null` via `runAgentTurn` and settled as `replied` on completion via `settleAgentTurn`,
// with its usage, no reminder, no wait) on one session
// the runtime keeps open across asks (`Runtime.talk`), made again once gone (deleted, archived) or outgrown
// (`main-session-fresh.ts`, its first message then opening with his last exchanges): its brief is never a
// message but its standing instructions, sent from code on every open (`mainAgentOf`), so a brief changed by an update
// reaches the same session and its conversation; an ask while one opens or runs steers it (`answer`). His presence on the Ask
// Life screen keeps the session open (`keepMainSession`). Its answer is its Markdown, with Life's blocks
// (`wire/answer-blocks.ts`) checked before he sees them. It runs as one of his own sessions in full and acts on his
// word with full power (his yes of 21 Nov 2026): its agent tool server's acts (`main-session-tools.ts`, the shared writes) each take `said`, his words of this
// ask found by `hisWordsIn`; the send guard still refuses its sends and his connector's writes, so anything outward in
// his name stays a card he taps.

/** How many asks are kept by his app's key: a retry of one replays its lines and ends as it does, never asks twice. */
const ASKS_KEPT = 20;

/** What his phone says while the main session is stopped. */
const MAIN_STOPPED = "Life's main session is stopped.";
/** What he sees when a restart cut the main session's turn on his ask: never asked again, its acts would run twice. */
export const CUT_BY_RESTART =
  "Life restarted before it finished this: say it again.";
/** What he sees when Life failed on his ask for a reason of its own: the reason goes to the log (`desk.turn`), never to him. */
export const COULD_NOT_START =
  "Life couldn't start on this: say it again in a moment.";
/** What he sees on an ask his Stop ended. */
export const STOPPED = "You stopped this.";

type AskPhase = "queued" | "opening" | "running" | "settled";

interface ActiveAsk {
  abort: AbortController;
  cancelRun?: () => Promise<void>;
  /** Its answer, once its turn is under way. */
  ended?: Promise<MainSessionAnswer>;
  /** Settles once its turn is running (its `steer` set) or never will: what an ask during `opening` waits on. */
  launched?: PromiseWithResolvers<void>;
  phase: AskPhase;
  /** Gives its running turn his next ask's words (`Runtime.steer`): whether the runtime took them. */
  steer?: (next: Ask, entry: number) => Promise<boolean>;
}

interface Heard extends ActiveAsk {
  end: Promise<MainSessionAnswer>;
  /** Its files' ids in order (`filesKeyOf`): a retry under its key must carry the same. */
  files: string;
  hearers: Set<(l: MainSessionLine) => void>;
  lines: MainSessionLine[];
  words?: string;
}
const asksOf = new WeakMap<AgentService["db"], Map<string, Heard>>();
/** The ask currently opening or running on `db`'s main session: what a new ask steers into. */
const currentAskOf = new WeakMap<AgentService["db"], ActiveAsk>();
/** The main session's agent and its own assignment: registered when none stands, else why there is none. */
async function mainOf(agentService: AgentService) {
  const { db } = agentService;
  if (standingAgentOf(db, "main")?.status === "stopped") {
    return { why: MAIN_STOPPED };
  }
  const blocked = await roleStartBlockOf(agentService, "main", () =>
    clock().toISOString()
  );
  const place = db.transaction(() =>
    roleAssignmentOf(agentService, "main", readMainBrief(), blocked)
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
export async function keepMainSession(
  agentService: AgentService
): Promise<string | undefined> {
  const a = standingAgentOf(agentService.db, "main");
  const runtime = a && runtimeFor(agentService, a.runtime);
  if (!(a?.status === "active" && a.session && runtime)) {
    if (a?.status === "stopped") {
      return MAIN_STOPPED;
    }
    return a?.session && !runtime
      ? MOVE_REASONS.blocked(a.runtime)
      : "Life's main session opens on your first words.";
  }
  // An outgrown session is not warmed: the next ask replaces it. One compacting is left to finish.
  if (
    isCompacting(agentService.db, a.session) ||
    isOutgrown(agentService.db, a.id, a.session)
  ) {
    return undefined;
  }
  keptNow(agentService.db);
  try {
    await runtime.keep(sessionAgentFor(agentService.db, a), a.session);
  } catch (error) {
    log("desk.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "keep",
    });
    return errorOf(error).error;
  }
  return undefined;
}

/** How long a background compaction may run before it is stopped (one took 5 s at 30k, 6 Dec 2026): a stalled one never holds the session. */
const MAIN_COMPACT_LIMIT = 3 * MIN;

/**
 * Compacts the main session in the background (`isCompactable`: big, quiet, none tried since), on a runtime that can;
 * nothing waits on it (`tick`), and past `limit` it is stopped. A failure is logged, and the next ask's `isOutgrown`
 * decides as if none ran.
 */
export function compactMainSession(
  agentService: AgentService,
  limit = MAIN_COMPACT_LIMIT
) {
  const a = standingAgentOf(agentService.db, "main");
  const runtime = a && runtimeFor(agentService, a.runtime);
  const compact = runtime?.compact;
  if (
    !(
      a?.status === "active" &&
      a.session &&
      compact &&
      isCompactable(agentService.db, a.id, a.session)
    )
  ) {
    return;
  }
  const at = performance.now();
  const { session } = a;
  const deadline = setTimeout(
    () => runtime?.stop(session).catch(() => undefined),
    limit
  );
  compactSession(
    agentService,
    () => compact(sessionAgentFor(agentService.db, a), session),
    {
      ...a,
      session,
    }
  )
    .finally(() => clearTimeout(deadline))
    .then(() =>
      log("desk.runtime", {
        agent: a.id,
        ms: Math.round(performance.now() - at),
        ok: true,
        what: "compact",
      })
    )
    .catch((error: unknown) =>
      log("desk.runtime", {
        agent: a.id,
        ...errorOf(error),
        ok: false,
        what: "compact",
      })
    );
}

/** Resolves when `before` settles, or at once with `"aborted"` if `signal` aborts while it waits. */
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
    const done = () => {
      signal.removeEventListener("abort", onAbort);
      resolve(signal.aborted ? "aborted" : "ready");
    };
    before.then(done, done);
  });
}

/**
 * A wake for a busy agent steers its running turn; it never queues (his ruling of 4 Dec 2026): ask `ask` goes into the
 * main session's turn opening or running, and ends with it. Only a turn whose runtime refuses his words is waited out,
 * and then its successor, if one began meanwhile, is steered. Undefined when no turn is left to steer: the ask has
 * claimed the next (`opening`) and opens it.
 */
async function steerIntoTurn(
  db: AgentService["db"],
  ask: Ask,
  entry: number,
  say: (l: MainSessionLine) => void,
  handle: ActiveAsk,
  asked: () => void
): Promise<MainSessionAnswer | undefined> {
  let isWaiting = false;
  for (
    let running = currentAskOf.get(db);
    running?.launched;
    running = currentAskOf.get(db)
  ) {
    const opening = running.phase === "opening" && running.launched;
    // biome-ignore lint/performance/noAwaitInLoops: each try is on the turn the last wait found
    if (!opening && running.ended && (await running.steer?.(ask, entry))) {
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
    if (!(opening || isWaiting)) {
      isWaiting = true;
      say({ kind: "status", state: "queued" });
    }
    const waited = await waitForTurn(
      opening ? opening.promise : (running.ended ?? running.launched.promise),
      handle.abort.signal
    );
    if (waited === "aborted") {
      // Keyed Stop while waiting: end now, claiming no turn.
      endEntryWith(db, entry, STOPPED, true);
      return { entry, kind: "error", what: STOPPED };
    }
  }
  // No turn: this ask claims the next before any await, so the asks woken with it steer into it.
  handle.launched = Promise.withResolvers<void>();
  handle.phase = "opening";
  currentAskOf.set(db, handle);
  return undefined;
}

/**
 * One ask: steered into the main session's turn when one is opening or running, whatever came before it, else its own
 * turn. Each line `say`s as it comes; its answer.
 */
async function answer(
  agentService: AgentService,
  ask: Ask,
  entry: number,
  say: (l: MainSessionLine) => void,
  handle: ActiveAsk,
  asked: () => void
): Promise<MainSessionAnswer> {
  const { db } = agentService;
  const steered = await steerIntoTurn(db, ask, entry, say, handle, asked);
  if (steered) {
    return steered;
  }
  say({ kind: "thinking" });
  try {
    handle.ended = answerNow(agentService, ask, entry, say, handle, asked);
    return await handle.ended;
  } finally {
    if (currentAskOf.get(db) === handle) {
      currentAskOf.delete(db);
    }
    // Waiters wake after it is gone, so they open the next turn rather than wait on this one again.
    handle.launched?.resolve();
  }
}

/**
 * How an ask steered into a running turn ends, with that turn: its words answered there (nothing here), or the
 * same failure.
 */
function steeredEnd(
  db: AgentService["db"],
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

/** His words of ask `ask` on entry `entry`, as its turn counts them (`hisWordsIn`). */
const wordsOf = (ask: Ask, entry: number): TurnState["words"][number] => ({
  ask: askScopeOfAsk(ask.key, entry),
  isSpoken: ask.spoken !== undefined,
  screen: screenKeyOf(ask.screen),
  text: hisOwnWordsOf(ask),
});

/**
 * How turn `turn`'s run `ref` takes his next ask: its words count as this turn's (`hisWordsIn`) from before the turn can
 * act on them, and its entry is this turn's, so a restart refuses to replay it (`storedAnswerOf`), as it does this ask.
 * Words the runtime refuses are taken back. Whether it took them.
 */
const steerOf =
  (
    db: AgentService["db"],
    runtime: Runtime,
    ref: string,
    state: TurnState,
    turn: number
  ) =>
  async (next: Ask, nextEntry: number) => {
    linkThreadEntryTurn(db, nextEntry, turn);
    const words = wordsOf(next, nextEntry);
    state.words.push(words);
    const steered = steeredOf(db, next, nextEntry);
    recordTold(db, nextEntry, steered.told);
    const isTaken = await runtime.steer(ref, steered.text).catch(() => false);
    if (!isTaken) {
      // Untold too: an ask the turn never took told no card (`postedSinceOf`).
      unlinkThreadEntryTurn(db, nextEntry);
      state.words.splice(state.words.indexOf(words), 1);
    }
    return isTaken;
  };

/**
 * How a main-session turn that ended `end` answers entry `entry`: its answer, and the write that stores it with the
 * turn's settlement. A reaction alone is an answer: an act done with nothing to add.
 */
async function settleMainSessionAnswer(
  end: RunEnd,
  heard: ReturnType<typeof hearAnswer>,
  state: TurnState,
  entry: number,
  isOwnFailure = false
): Promise<{
  answer: MainSessionAnswer;
  write: (txDb: AgentService["db"]) => void;
}> {
  const failed = (why: string) => ({
    answer: { entry, kind: "error", what: why } as const,
    write: (txDb: AgentService["db"]) => endEntryWith(txDb, entry, why, true),
  });
  if (!end.ok) {
    // A run his Stop cancelled ends with his Stop's line.
    if (end.why === "cancelled") {
      return failed(STOPPED);
    }
    // The turn limit's own line is already plain; any other reason (Life's own failure before the launch or inside the
    // agent service, a runtime that exited mid-turn, a provider error) goes to the log, and he sees a plain line.
    if (end.why === COULD_NOT_FINISH) {
      return failed(COULD_NOT_FINISH);
    }
    log("desk.turn", {
      ok: false,
      what: "main.failed",
      why: end.why ?? "no reason",
    });
    return failed(isOwnFailure ? COULD_NOT_START : COULD_NOT_FINISH);
  }
  const text = await heard.text();
  if (!(text || heard.reaction)) {
    return failed("Life gave no answer.");
  }
  const refs = [...new Set([...lifeRefsOf(text), ...heard.refs])];
  return {
    answer: {
      acts: state.acts,
      entry,
      kind: "reply",
      ...(heard.reaction ? { reaction: heard.reaction } : {}),
      refs,
      text,
    },
    write: (txDb) => {
      // An entry his deletion named during the turn is blanked first, and takes no answer.
      blankDeletedThreadEntries(txDb);
      answerEntry(txDb, entry, { refs, text });
    },
  };
}

/** One ask's turn, run now through the unified agent-turn lifecycle. */
async function answerNow(
  agentService: AgentService,
  ask: Ask,
  entry: number,
  say: (l: MainSessionLine) => void,
  handle: ActiveAsk,
  asked: () => void
): Promise<MainSessionAnswer> {
  const { db } = agentService;
  const failed = (what: string): MainSessionAnswer => ({
    entry,
    kind: "error",
    what,
  });
  const failBeforeTurn = (what: string, isEnded = ask.spoken !== undefined) => {
    endEntryWith(db, entry, what, isEnded);
    return failed(what);
  };
  /** Fails on a reason of Life's own: he sees the plain line, the log the reason. */
  const failOnOwnReason = (why: string) => {
    log("desk.turn", { ok: false, what: "main.failed", why });
    return failBeforeTurn(COULD_NOT_START);
  };
  if (handle.abort.signal.aborted) {
    return failBeforeTurn(STOPPED, true);
  }
  const main = await mainOf(agentService);
  if ("why" in main) {
    return main.why === MAIN_STOPPED
      ? failBeforeTurn(MAIN_STOPPED)
      : failOnOwnReason(main.why);
  }
  const { s } = main;
  const a = await applyRuntimeFallbackIfNeeded(agentService, main.a);
  // His switch of its runtime: this turn is its first there, told the old session's delta, as a worker's (`movedLinesOf`).
  const m = moveOn(db, s);
  const move = m?.moved_at ? m.ask : null;
  const runtime = runtimeFor(agentService, a.runtime);
  if (!runtime) {
    return failOnOwnReason(`no runtime ${a.runtime}`);
  }
  const state: TurnState = {
    acts: [],
    askKey: ask.key,
    entry,
    isTap: ask.tap === true,
    say,
    words: [wordsOf(ask, entry)],
  };
  const heard = hearAnswer(agentService, entry, ask.catalog, say, (emoji) =>
    lifeReacts(agentService, entry, emoji, say)
  );
  let claimedTurn: number | undefined;
  let answerResult: MainSessionAnswer | undefined;
  try {
    const result = await runAgentTurn(agentService, {
      agent: a,
      assignmentId: s.id,
      cause: MAIN_ASK,
      context: {
        awaitEnd: (run, { ref }) =>
          endWithinLimit(runtime, { ...run, ref: ref ?? "" }),
        entry,
        mode: "ask",
        onDispatched: () => {
          // His words reached the session only now: a failure before keeps no retry key, so a retry asks again.
          asked();
          // The stored brief follows the code's, as a record (the agents view's title reads it); no session hangs on it.
          const brief = readMainBrief();
          if (a.brief !== brief) {
            updateAgentProfile(db, a.id, { brief });
          }
        },
        prepareSettleInTx: async (end, isOwnFailure) => {
          const settled = await settleMainSessionAnswer(
            end,
            heard,
            state,
            entry,
            isOwnFailure
          );
          answerResult = settled.answer;
          return settled.write;
        },
      },
      dispatch: async ({ signal, turn }) => {
        claimedTurn = turn;
        turnsIn(db).set(turn, state);
        if (signal.aborted) {
          throw new PrePromptCancelled("cancelled");
        }
        // A session gone or outgrown is made again, with his last exchanges; a brief changed in code reaches the same one.
        const isFresh = await freshenSession(db, runtime, a);
        const moved = (
          await movedLinesOf(agentService, move, s, {
            ...a,
            session: isFresh ? null : a.session,
          })
        )
          .map((l) => `${l}\n\n`)
          .join("");
        if (signal.aborted) {
          throw new PrePromptCancelled("cancelled");
        }
        const message = messageOf(db, ask, entry);
        recordTold(db, entry, message.told);
        const run = await runtime.talk(
          sessionAgentFor(db, a),
          isFresh ? null : a.session,
          `${moved}${isFresh ? carriedOf(db, entry) : ""}${message.text}`,
          heard.hear,
          signal
        );
        const cancelRun = () => runtime.cancel(run.ref).catch(() => undefined);
        handle.phase = "running";
        handle.cancelRun = cancelRun;
        handle.steer = steerOf(db, runtime, run.ref, state, turn);
        handle.launched?.resolve();
        if (signal.aborted) {
          await cancelRun();
        }
        return {
          cancel: cancelRun,
          isFresh,
          run,
          session: { link: run.link, ref: run.ref },
        };
      },
      move,
      signal: handle.abort.signal,
    });
    if (result.kind === "busy") {
      return failBeforeTurn("Life is still answering your last words.");
    }
    if (result.kind === "refused") {
      return result.reason === "cancelled"
        ? failBeforeTurn(STOPPED, true)
        : failBeforeTurn(
            "Life's main session is busy or closed: send your words again."
          );
    }
    if (answerResult) {
      return answerResult;
    }
    log("desk.turn", {
      ok: false,
      what: "main.failed",
      why: `no answer settled (${result.kind})`,
    });
    return failed(COULD_NOT_START);
  } finally {
    if (claimedTurn !== undefined) {
      turnsIn(db).delete(claimedTurn);
    }
  }
}

/**
 * An ask stored under key `key` before this process knew it (a retry after a restart): its answer as stored, or why
 * not (other words or files); a stored ask that never ended runs again on its entry. Never rewrites what was answered.
 */
export function storedAnswerOf(
  db: AgentService["db"],
  key: string,
  ask: Pick<Ask, "files" | "words">
): MainSessionAnswer | { entry: number } | undefined {
  const e = askEntryOf(db, key);
  if (!e) {
    return;
  }
  if (
    e.words !== (ask.words ?? "") ||
    filesKeyOf(askFilesOf(db, e.id)) !== filesKeyOf(ask.files)
  ) {
    return { kind: "error", what: "Not done: this key asked other words." };
  }
  if (!e.answered_at) {
    // A non-null `turn_id` means a turn was claimed and never proven unstarted: never auto-replay a possibly dispatched ask.
    if (e.turn_id !== null) {
      return {
        entry: e.id,
        kind: "error",
        what: e.error ?? CUT_BY_RESTART,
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

/** An ask's files as one comparable key: their ids in his order. */
const filesKeyOf = (files: AskFile[] | undefined) =>
  (files ?? []).map((f) => f.id).join(" ");

/** Whether this process is asking the main session the ask kept under key `key` (queued, opening, or running). */
export const isAsking = (agentService: AgentService, key: string) => {
  const h = asksOf.get(agentService.db)?.get(key);
  return Boolean(h && h.phase !== "settled");
};

/** His reaction to Life's entry `entry` (null: taken off): kept on it, never his word for an act or an answer; it starts no turn of the main session (on an agent's late reply it wakes that agent: `react`). Why not, when it can't be. */
export const reactToEntry = (
  agentService: AgentService,
  entry: number,
  r: string | null
) =>
  react(agentService.db, entry, "owner", r) === "missing"
    ? `No entry ${entry} to react to.`
    : undefined;

/** Why a Stop is refused without its ask's key (`life/answerKey`). */
export const STOP_NEEDS_KEY = "Stop needs its ask's key (life/answerKey).";

/**
 * His Stop of the exact queued, opening, or running ask kept under `key` (a late Stop leaves the next ask alone). Why
 * not, when nothing matching runs.
 */
export async function stopMainSession(
  agentService: AgentService,
  key: string
): Promise<"Life is not answering anything now." | undefined> {
  const h = asksOf.get(agentService.db)?.get(key);
  if (!h || h.phase === "settled") {
    return "Life is not answering anything now.";
  }
  h.abort.abort();
  await h.cancelRun?.();
  return undefined;
}

/**
 * His words to the main session (`ask.words`), its lines heard by `hear` as they come; its answer. Each ask is one
 * thread entry. A retry under the same key (one of the last `ASKS_KEPT` that reached the session) replays the lines so
 * far and ends with the same answer: never asked twice; the key with other words is refused. An ask that never reached
 * the session (busy, no place, a session that would not take it) is not kept, but a spoken one ends there, its error
 * his line.
 */
export function askMainSession(
  agentService: AgentService,
  ask: Ask,
  hear: (l: MainSessionLine) => void
): Promise<MainSessionAnswer> {
  const byKey = asksOf.get(agentService.db) ?? new Map<string, Heard>();
  asksOf.set(agentService.db, byKey);
  const known = ask.key ? byKey.get(ask.key) : undefined;
  if (
    known &&
    (known.words !== ask.words || known.files !== filesKeyOf(ask.files))
  ) {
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
  const stored = key ? storedAnswerOf(agentService.db, key, ask) : undefined;
  if (stored && "kind" in stored) {
    // A spoken ask ends here, its line his answer: nothing else will end it (`spokenOf` gives `{}` with no conversation).
    if (ask.spoken !== undefined && stored.kind === "error" && stored.entry) {
      endEntryWith(agentService.db, stored.entry, stored.what, true);
    }
    return Promise.resolve(stored);
  }
  let isAsked = false;
  const entry = stored?.entry ?? openEntry(agentService.db, ask);
  // His phone says where his ask stands, never "thinking" before anything thinks (his word of 4 Dec 2026).
  say({ kind: "status", state: "received" });
  const handle: ActiveAsk = {
    abort: new AbortController(),
    phase: "queued",
  };
  const end = answer(agentService, ask, entry, say, handle, () => {
    isAsked = true;
  })
    .catch((error: unknown): MainSessionAnswer => {
      log("desk.turn", { ...errorOf(error), ok: false, what: "main.failed" });
      endEntryWith(
        agentService.db,
        entry,
        COULD_NOT_START,
        isAsked || ask.spoken !== undefined
      );
      return { entry, kind: "error", what: COULD_NOT_START };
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
      files: filesKeyOf(ask.files),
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
