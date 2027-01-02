import { rmSync } from "node:fs";

import {
  agentOf,
  MAIN_ASK,
  runtimeOf,
  selectionOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { MOVE_REASONS, moveOn } from "../../agent-service-reads/move-read";
import {
  isQuestionAskKey,
  isQuestionClosedTo,
} from "../../agent-service-reads/open-questions";
import { isEntryOpen } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import {
  durationBucketOf,
  reportToDeveloper,
} from "../../core/developer-reporting";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  AGENT_SERVICE_PROMPT_SUGGESTION,
  LIFE_STATE_DIR,
} from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { settings } from "../../core/settings";
import { askIdOf } from "../../host/acts/asks";
import { readHeyLifeRequestEnd } from "../../host/status/hey-life-request-end";
import type {
  HeyLifeIntent,
  HeyLifeRequestEndResult,
} from "../../host/status/hey-life-request-end";
import { deletionsNow } from "../../memory/corrections/corrections";
import { threadEntryRefOf } from "../../memory/refs/refs";
import type {
  MainSessionAnswer,
  MainSessionLine,
  PrePromptRefusal,
} from "../../wire/main-session-wire";
import {
  COULD_NOT_FINISH,
  encodeStoredFailure,
  errorAnswerOf,
  hisOwnWordsOf,
  NO_ANSWER,
  ownerPressWordsOf,
  PENDANT_PAUSED,
  presentPrePromptRefusal,
  QUESTION_CLOSED,
  SPOKEN_CANCELLED,
  SPOKEN_NO_REQUEST,
  WAKE_ALREADY_ASKED,
} from "../../wire/main-session-wire";
import { settingDefinitionOf } from "../../wire/settings/setting-definitions";
import { closeTurnToolAccess } from "../agent-turns/active-turns";
import { runAgentTurn } from "../agent-turns/run-agent-turn";
import { readMainBrief } from "../assignments/agent-packet";
import { standingAgentOf, standingPlaceOf } from "../assignments/role-agents";
import { sessionAgentFor } from "../assignments/session-agent";
import type { Runtime } from "../contracts/contract";
import { PrePromptCancelled } from "../contracts/contract";
import { movedLinesOf } from "../moves/moved-lines";
import {
  NO_AGENT_CHOICE,
  programLabelOf,
  runtimeFor,
  runtimeRefusalOf,
} from "../runtimes/runtime-for";
import { verifyTurnCredential } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import {
  endFullSession,
  updateAgentProfile,
} from "../store/agent-session-writes";
import { isAssistantEntry } from "../store/forwarded-ask-reads";
import type { UnsentThreadPush } from "../store/thread-push-queue";
import { oweThreadPush } from "../store/thread-push-queue";
import {
  askKeySpentAt,
  latestRootThreadEntryOf,
  linkThreadEntryTurn,
  markFromNotification,
  markRequestClosed,
  recordThreadEntryProgress,
  replaceUnclaimedPress,
  spendAskKey,
  unlinkThreadEntryTurn,
} from "../store/thread-writes";
import { postLiveActivities, trackLiveActivity } from "./live-activities";
import { mainSessionDigest, warmRunningMatters } from "./main-session-digest";
import {
  carriedOf,
  isIsolatedAccess,
  missedExchangesOf,
  sessionForAsk,
} from "./main-session-fresh";
import { hearAnswer, recordMainTurnSpan } from "./main-session-lines";
import type { Ask, SteeredTurnEntry } from "./main-session-prompt";
import { messageOf, steeredOf } from "./main-session-prompt";
import { readDraftChat, readOpenName } from "./main-session-screen";
import type { FollowUp, TurnState } from "./main-session-turn-state";
import {
  askScopeOfAsk,
  lifeReacts,
  screenKeyOf,
  turnsIn,
} from "./main-session-turn-state";
import type { AskFailure } from "./main-turn-end";
import {
  askFailures,
  COULD_NOT_START,
  endOfMainTurn,
  PRE_PROMPT_FAILURE_CATEGORY,
  STOP_WAIT,
  STOPPED,
  settleMainSessionAnswer,
} from "./main-turn-end";
import { messageAnswers } from "./message-answers";
import { storedAnswerOf } from "./stored-ask-answers";
import {
  answerEntry,
  askEntryOf,
  questionWrittenAt,
  cancelWakeEntry,
  dropWakeRest,
  endEntryWith,
  followUpStartOf,
  openEntry,
  react,
  recordTold,
  recordWakeDismissedEntry,
  wakeEntryOf,
} from "./thread-entries";
import { startThreadPushRetries } from "./thread-pushes";

export { storedAnswerOf } from "./stored-ask-answers";

// Ask Life wakes only on the owner's words. Each ask gets a thread entry. New asks steer an opening or running turn.
// One native session carries the conversation across asks, its runtime compacting it when it must. A missing session, or one
// whose brief or history no longer stands (`sessionForAsk`), starts fresh with the current brief and the conversation as data.

/** How many asks are kept by his app's key: a retry of one replays its lines and ends as it does, never asks twice. */
const ASKS_KEPT = 20;

/** What his phone says while the main session is stopped. */
const MAIN_STOPPED = "Life's main session is stopped.";

type AskPhase = "queued" | "opening" | "running" | "settled";

interface ActiveAsk {
  abort: AbortController;
  accessMode: "full" | "isolated";
  cancelRun?: () => Promise<void>;
  /** Its answer, once its turn is under way. */
  ended?: Promise<MainSessionAnswer>;
  entry: number;
  /** Fixed diagnostic category independent of dynamic failure wording. */
  failureCategory?: AskFailure;
  /** Settles once its turn is running (its `steer` set) or never will: what an ask during `opening` waits on. */
  launched?: PromiseWithResolvers<void>;
  /** Settles at its running turn's next step ended: when words its runtime refused are offered again. */
  moved?: PromiseWithResolvers<void>;
  phase: AskPhase;
  startedAt: number;
  /** Gives its running turn his next ask's words (`Runtime.steer`): the answer of its own they may get, when the runtime took them. */
  steer?: (
    next: Ask,
    entry: number,
    say: (l: MainSessionLine) => void
  ) => Promise<FollowUp | undefined>;
}

interface Heard extends ActiveAsk {
  end: Promise<MainSessionAnswer>;
  hearers: Set<(l: MainSessionLine) => void>;
  lines: MainSessionLine[];
}
const asksOf = new WeakMap<AgentService["db"], Map<string, Heard>>();
/** The ask currently opening or running on `db`'s main session: what a new ask steers into. */
const currentAskOf = new WeakMap<AgentService["db"], ActiveAsk>();
/** The main session's agent and its own assignment: registered when none stands, else why there is none. */
async function resolveMainAgent(agentService: AgentService) {
  const { db } = agentService;
  if (standingAgentOf(db, "main")?.status === "stopped") {
    return { why: MAIN_STOPPED };
  }
  return await standingPlaceOf(agentService, "main", readMainBrief());
}

/**
 * Prepare only the main provider connection. No thread, draft or tool grant crosses this boundary.
 */
export async function keepMainSession(
  agentService: AgentService
): Promise<string | undefined> {
  const a = standingAgentOf(agentService.db, "main");
  if (a?.status === "stopped") {
    return MAIN_STOPPED;
  }
  const id = a?.runtime ?? runtimeOf({ role: "main" });
  if (id === undefined || id === "") {
    return NO_AGENT_CHOICE;
  }
  const runtime = runtimeFor(agentService, id);
  if (!runtime) {
    return MOVE_REASONS.blocked(id);
  }
  warmRunningMatters(agentService);
  const blocked = await runtimeRefusalOf(agentService, id, "interactive");
  return blocked ? presentPrePromptRefusal(blocked.refusal).text : undefined;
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

const markHandleOpening = (handle: ActiveAsk): void => {
  handle.launched = Promise.withResolvers<void>();
  handle.phase = "opening";
};

/**
 * A wake for a busy agent steers its running turn; it never queues (his ruling of 4 Dec 2026): ask `ask` goes into the
 * main session's turn opening or running, and ends with it. Words its runtime refuses are offered again at the turn's next
 * step, in order, or to its successor once it ended; his Stop ends the wait. Undefined when no turn is left to steer: the ask has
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
    const isSameMode =
      running.accessMode === (isIsolatedAccess() ? "isolated" : "full");
    const opening = running.phase === "opening" ? running.launched : undefined;
    const steer =
      isSameMode && opening === undefined && running.ended !== undefined
        ? running.steer
        : undefined;
    const taken = await steer?.(ask, entry, say);
    if (taken !== undefined && running.ended !== undefined) {
      asked();
      say({ entry, kind: "thinking" });
      handle.phase = "running";
      const sharedTurn = running;
      handle.cancelRun = async () => {
        // Stop on a steered ask stops the shared turn, too. Runtime fences never abort this owner signal.
        sharedTurn.abort.abort();
        await sharedTurn.cancelRun?.();
      };
      // A Stop that came while the steer was on its way stops the turn it went into.
      if (handle.abort.signal.aborted) {
        await handle.cancelRun();
      }
      // Its own answer, given before the turn ends or with it; a turn that ends without one ends it the same.
      const end = await Promise.race([
        taken.answered.promise,
        running.ended.then((ran) => endOfMessage(entry, ran, taken, NOTHING)),
      ]);
      handle.failureCategory = sharedTurn.failureCategory;
      return end;
    }
    if (!(opening || isWaiting)) {
      isWaiting = true;
      say({ kind: "status", state: "queued" });
    }
    const waited = await waitForTurn(
      opening
        ? opening.promise
        : isSameMode
          ? Promise.race([
              running.ended ?? running.launched.promise,
              ...(running.moved ? [running.moved.promise] : []),
            ])
          : (running.ended ?? running.launched.promise),
      handle.abort.signal
    );
    if (waited === "aborted") {
      // Keyed Stop while waiting: end now, claiming no turn.
      endEntryWith(db, entry, STOPPED, true);
      return { entry, kind: "error", what: STOPPED };
    }
  }
  // No turn: this ask claims the next before any await, so the asks woken with it steer into it.
  handle.accessMode = isIsolatedAccess() ? "isolated" : "full";
  markHandleOpening(handle);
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
  say({ entry, kind: "thinking" });
  try {
    handle.ended = runMainAsk(agentService, ask, entry, say, handle, asked);
    return await handle.ended;
  } finally {
    if (currentAskOf.get(db) === handle) {
      currentAskOf.delete(db);
    }
    // Waiters wake after it is gone, so they open the next turn rather than wait on this one again.
    handle.launched?.resolve();
  }
}

/** What he sees on words that may never have reached the model: only he sends them again. */
const UNSURE = "Life may not have got this. Send it again if it still matters.";

const NOTHING = { refs: [], text: "" };

/**
 * How his message `entry` ends with a turn whose end is told on another of his messages (`ran`): with what Life had said
 * on it (`left`), else that the pendant was paused, else with no words of its own beside that one's answer, or the same failure.
 */
const endOfMessage = (
  entry: number,
  ran: MainSessionAnswer,
  { isPendantPaused, isUnsure }: Pick<FollowUp, "isPendantPaused" | "isUnsure">,
  left: { refs: string[]; text: string }
): MainSessionAnswer => {
  if (left.text) {
    return { acts: [], entry, kind: "reply", ...left };
  }
  if (ran.kind === "error") {
    return errorAnswerOf(
      entry,
      ran.what,
      ran.code === "blocked" || ran.code === "interrupted" ? ran.code : null,
      ran.action
    );
  }
  if (isPendantPaused === true) {
    return { acts: [], entry, kind: "reply", refs: [], text: PENDANT_PAUSED };
  }
  if (isUnsure) {
    return errorAnswerOf(entry, UNSURE);
  }
  // That his pendant was paused answers the press alone, never what else he asked.
  return ran.text === PENDANT_PAUSED
    ? errorAnswerOf(entry, NO_ANSWER)
    : { acts: [], entry, kind: "reply", replyEntry: ran.entry, ...NOTHING };
};

/** Stores that end on `end.entry`, in the turn's own settlement; one answered on its own before (`answerFollowUp`) keeps that answer. */
const storeEnd = (
  db: AgentService["db"],
  entry: number,
  end: MainSessionAnswer,
  storedError?: string
): void => {
  if (!isEntryOpen(db, entry)) {
    return;
  }
  if (end.kind === "reply") {
    // The turn's last answer tells him.
    answerEntry(db, entry, end);
    return;
  }
  endEntryWith(db, entry, storedError ?? end.what, true);
  owePushIfAway(db, entry, "thread.failed");
};

/** Owes his phone a notification of entry `pushEntry` (defaulting to `entry`) when no phone hears ask `entry` now: he left, so he is told. A spoken ask has its own (`askSpoken`). */
export const owePushIfAway = (
  db: AgentService["db"],
  entry: number,
  kind: UnsentThreadPush["kind"],
  pushEntry = entry
): boolean => {
  let owed = false;
  const asks = asksOf.get(db)?.values() ?? [];
  for (const ask of asks) {
    if (ask.entry === entry && ask.hearers.size === 0) {
      oweThreadPush(db, kind, pushEntry, clock());
      owed = true;
    }
  }
  return owed;
};

/** Streams `line` to every phone currently watching ask `entry`, and keeps it in the ask's replay buffer. */
export const sayOnAsk = (
  db: AgentService["db"],
  entry: number,
  line: MainSessionLine
): void => {
  const asks = asksOf.get(db)?.values() ?? [];
  for (const ask of asks) {
    if (ask.entry !== entry) {
      continue;
    }
    ask.lines.push(line);
    for (const hearer of ask.hearers) {
      hearer(line);
    }
  }
};

/** His words of ask `ask` on entry `entry`, as its turn counts them (`hisWordsIn`). */
const wordsOf = (
  db: AgentService["db"],
  ask: Ask,
  entry: number
): TurnState["words"][number] => ({
  ask: askScopeOfAsk(ask.key, entry),
  isFromConnectedAssistant:
    ask.fromConnectedAssistant === true || isAssistantEntry(db, entry),
  isLive: ask.input === "live",
  isSpoken: ask.spoken !== undefined || ask.input === "live",
  isPendantPaused: ask.press?.isPaused === true,
  isPress: ask.press !== undefined,
  isTap:
    (ask.press !== undefined && ask.words === "") ||
    ask.tap === true ||
    isQuestionAskKey(ask.key ?? null),
  screen: screenKeyOf(ask.screen),
  text: ask.press
    ? ask.words === ""
      ? (ask.pressInstruction ?? "")
      : (ask.words ?? "")
    : hisOwnWordsOf(ask),
});

/** Still-open original ask and confirmed, unanswered, non-deleted steered entries of this turn, oldest first. */
const openTurnEntriesOf = (
  db: AgentService["db"],
  state: TurnState,
  excludeEntry?: number
): SteeredTurnEntry[] => {
  const gone = deletionsNow().refs;
  const isVisibleOpen = (id: number) =>
    id !== excludeEntry &&
    !gone.has(threadEntryRefOf(id)) &&
    isEntryOpen(db, id);
  const open: SteeredTurnEntry[] = [];
  if (isVisibleOpen(state.entry)) {
    open.push({
      entry: state.entry,
      role: "original",
      words: state.words[0]?.text ?? "",
    });
  }
  for (const [id, followUp] of state.followUps) {
    if (followUp.isUndecided || followUp.isUnsure || !isVisibleOpen(id)) {
      continue;
    }
    open.push({
      entry: id,
      role: "follow_up",
      words: followUp.words,
    });
  }
  return open;
};

/**
 * How turn `turn`'s run `ref` takes his next ask: its words count as this turn's (`hisWordsIn`) from before the turn can
 * act on them, and its entry is this turn's, so a restart refuses to replay it (`storedAnswerOf`), as it does this ask.
 * Words the runtime refuses are taken back. Taken, the answer of its own this ask may get before the turn ends.
 */
const steerOf =
  (
    db: AgentService["db"],
    runtime: Runtime,
    ref: string,
    state: TurnState,
    turn: number,
    accessMode: "full" | "isolated",
    restateOpenItems: () => void
  ) =>
  async (next: Ask, nextEntry: number, say: (l: MainSessionLine) => void) => {
    if (accessMode !== (isIsolatedAccess() ? "isolated" : "full")) {
      return;
    }
    linkThreadEntryTurn(db, nextEntry, turn);
    const words = wordsOf(db, next, nextEntry);
    state.words.push(words);
    const followUp: FollowUp = {
      answered: Promise.withResolvers<MainSessionAnswer>(),
      catalog: next.catalog,
      say,
      isUnsure: false,
      isPendantPaused: words.isPendantPaused,
      isSpoken: words.isSpoken,
      isUndecided: true,
      words: words.text,
    };
    state.followUps.set(nextEntry, followUp);
    const steered = steeredOf(
      db,
      next,
      nextEntry,
      openTurnEntriesOf(db, state, nextEntry)
    );
    recordTold(db, nextEntry, steered.told);
    // Before it goes, for it may arrive whatever it answers.
    restateOpenItems();
    // A steer that threw may have reached the model: kept as taken, never given twice. It ends with the turn.
    const isTaken = await runtime.steer(ref, steered.text).catch(() => {
      followUp.isUnsure = true;
      return true;
    });
    if (!isTaken) {
      // Untold too: an ask the turn never took told no card (`postedSinceOf`).
      unlinkThreadEntryTurn(db, nextEntry);
      state.words.splice(state.words.indexOf(words), 1);
      state.followUps.delete(nextEntry);
      return;
    }
    followUp.isUndecided = false;
    const { settled } = state;
    // Confirmed only after the run already entered settlement: never let it vanish into an already-formed reply.
    if (
      state.isSettling === true &&
      (settled === undefined || settled.answer.kind === "reply")
    ) {
      followUp.isUnsure = true;
    }
    if (settled) {
      const end = endOfMessage(nextEntry, settled.answer, followUp, NOTHING);
      runAgentServiceTransaction(db, () => {
        linkThreadEntryTurn(db, nextEntry, turn);
        storeEnd(db, nextEntry, end, settled.storedError);
      });
      followUp.answered.resolve(end);
    }
    return followUp;
  };

/** Both kinds of main-thread answer require a live claim, including a fresh read-only update session. */
export function answerNow(
  db: AgentService["db"],
  runtime: Runtime,
  ...args: Parameters<Runtime["talk"]>
) {
  const [agent] = args;
  const grant = verifyTurnCredential(
    db,
    agent.id,
    agent.agentToolConnection.key
  );
  if (!grant || grant.turnId !== agent.turnId) {
    throw new PrePromptCancelled("turn credential unavailable");
  }
  return runtime.talk(...args);
}

/** One ask's turn, run now through the unified agent-turn lifecycle. */
async function runMainAsk(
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
  /** Fails on a classified pre-prompt refusal: owner sees fixed copy and action, raw reason goes to the log only. */
  const failOnRefusal = (refusal: PrePromptRefusal, rawWhy: string) => {
    log("agent-service.turn", { ok: false, what: "main.failed", why: rawWhy });
    const raw = encodeStoredFailure({
      failure: "pre_prompt_refusal",
      ...refusal,
    });
    const presented = presentPrePromptRefusal(refusal);
    handle.failureCategory = PRE_PROMPT_FAILURE_CATEGORY[refusal.reason];
    endEntryWith(db, entry, raw, ask.spoken !== undefined);
    return errorAnswerOf(
      entry,
      presented.text,
      presented.canContinue ? "interrupted" : null,
      presented.action
    );
  };
  /** Fails on a reason of Life's own: he sees the plain line, the log the reason. */
  const failOnOwnReason = (why: string) => {
    log("agent-service.turn", { ok: false, what: "main.failed", why });
    return failBeforeTurn(COULD_NOT_START);
  };
  if (handle.abort.signal.aborted) {
    return failBeforeTurn(STOPPED, true);
  }
  let main: Awaited<ReturnType<typeof resolveMainAgent>>;
  try {
    main = await resolveMainAgent(agentService);
  } catch (error) {
    return failOnOwnReason(errorOf(error).error);
  }
  if ("why" in main) {
    if (main.why === MAIN_STOPPED) {
      return failBeforeTurn(main.why);
    }
    const service = settings().agentService;
    if (
      service?.setupProvider === "none" &&
      !service.defaultSelection &&
      !service.roleSelections?.main &&
      !standingAgentOf(db, "main")
    ) {
      return failOnRefusal({ reason: "memory_only" }, main.why);
    }
    if (main.why === NO_AGENT_CHOICE) {
      return failOnRefusal({ reason: "no_agent_choice" }, main.why);
    }
    if ("isHis" in main) {
      if (main.refusal !== undefined) {
        return failOnRefusal(main.refusal, main.why);
      }
      const targetId = selectionOf({ role: "main" })?.instanceId;
      return failOnRefusal(
        {
          ...(targetId !== undefined
            ? { program: programLabelOf(targetId) }
            : {}),
          reason: "account_unavailable",
        },
        main.why
      );
    }
    return failOnOwnReason(main.why);
  }
  const { s } = main;
  const { a } = main;
  // His switch of its runtime: this turn is its first there, told its move lines, as a worker's (`movedLinesOf`).
  const m = moveOn(db, s);
  const move = m?.moved_at !== undefined && m.moved_at !== "" ? m.ask : null;
  // An instance that can't run refuses with a fixed classified reason; raw provider/host text goes to logs only.
  // Skip re-checking when `standingPlaceOf` already verified the freshly registered runtime in this ask.
  const runtime = runtimeFor(agentService, a.runtime);
  let blocked: Awaited<ReturnType<typeof runtimeRefusalOf>>;
  try {
    blocked =
      main.isChecked === true
        ? undefined
        : await runtimeRefusalOf(agentService, a.runtime, "interactive");
  } catch (error) {
    return failOnOwnReason(errorOf(error).error);
  }
  if (blocked !== undefined || !runtime) {
    return failOnRefusal(
      blocked?.refusal ?? {
        program: programLabelOf(a.runtime),
        reason: "account_unavailable",
      },
      blocked?.detail ?? `no runtime ${a.runtime}`
    );
  }
  const state: TurnState = {
    acts: [],
    askKey: ask.key,
    entry,
    followUps: new Map(),
    isInApp:
      ask.inApp === true &&
      ask.spoken === undefined &&
      ask.fromNotification !== true,
    isTap: ask.tap === true || (ask.press !== undefined && ask.words === ""),
    say,
    words: [wordsOf(agentService.db, ask, entry)],
  };
  let claimedTurn: number | undefined;
  /** His Stop, or a fence, reached the running turn. */
  const stopped = Promise.withResolvers<void>();
  let turnTraceId: string | undefined;
  const started = performance.now();
  const answers = messageAnswers(
    entry,
    () => openTurnEntriesOf(db, state).map((e) => e.entry),
    (on) => {
      const from = state.followUps.get(on) ?? { catalog: ask.catalog, say };
      return hearAnswer(
        agentService,
        on,
        from.catalog,
        from.say,
        (emoji) => lifeReacts(agentService, on, emoji, from.say),
        () => turnTraceId
      );
    }
  );
  const turnState: { answer?: MainSessionAnswer; isDispatched: boolean } = {
    isDispatched: false,
  };
  try {
    const result = await runAgentTurn(agentService, {
      agent: a,
      assignmentId: s.id,
      cause: MAIN_ASK,
      context: {
        awaitEnd: (run, { ref, turn }) =>
          endOfMainTurn(runtime, { ...run, ref: ref ?? "" }, stopped.promise, {
            onLate: () => closeTurnToolAccess(db, turn),
          }),
        entry,
        mode: "ask",
        onDispatched: () => {
          turnState.isDispatched = true;
          asked();
          const brief = readMainBrief();
          if (a.brief !== brief) {
            updateAgentProfile(db, a.id, { brief });
          }
        },
        prepareSettleInTx: async (end, isOwnFailure) => {
          // Stop steering into a run that already ended so arrivals during settlement wait for the next turn.
          delete handle.steer;
          state.isSettling = true;
          const ranModel =
            claimedTurn === undefined
              ? undefined
              : turnOf(db, claimedTurn)?.model;
          const ranInstanceId =
            ranModel?.includes(":") === true
              ? ranModel.slice(0, ranModel.indexOf(":"))
              : a.runtime;
          const last = answers.last(end.ok);
          const settled = await settleMainSessionAnswer(
            end,
            last.heard,
            state,
            last.entry,
            isOwnFailure && !turnState.isDispatched,
            handle.abort.signal.aborted,
            ranInstanceId
          );
          recordMainTurnSpan(
            "main-session.turn.settle",
            performance.now() - started,
            entry,
            claimedTurn,
            turnTraceId,
            settled.answer.kind === "reply"
          );
          const ends = new Map<number, MainSessionAnswer>([
            [last.entry, settled.answer],
          ]);
          for (const [on, followUp] of [
            [
              entry,
              {
                isPendantPaused: state.words[0]?.isPendantPaused,
                isUnsure: false,
              },
            ] as const,
            ...state.followUps,
          ]) {
            if (!ends.has(on)) {
              ends.set(
                on,
                endOfMessage(
                  on,
                  settled.answer,
                  followUp,
                  await answers.leftOn(on)
                )
              );
            }
          }
          const opening = ends.get(entry) ?? settled.answer;
          turnState.answer =
            opening.kind === "reply"
              ? { ...opening, acts: state.acts }
              : opening;
          handle.failureCategory = settled.failure;
          const kind =
            settled.answer.kind === "reply"
              ? "thread.answered"
              : "thread.failed";
          return (txDb) => {
            settled.write(txDb);
            const fullSession =
              end.isContextFull === true
                ? agentOf(txDb, a.id)?.session
                : undefined;
            if (
              fullSession !== undefined &&
              fullSession !== null &&
              fullSession !== ""
            ) {
              endFullSession(txDb, a.id, fullSession, clock().toISOString());
            }
            let isTold = owePushIfAway(txDb, last.entry, kind);
            state.settled = settled;
            for (const [on, own] of ends) {
              const followUp = state.followUps.get(on);
              // Still on its way: it leaves the turn, whose end would answer it (`endUnansweredEntriesOfTurn`).
              // Refused, it goes to the next turn; taken, it ends itself (`steerOf`).
              if (followUp?.isUndecided === true) {
                unlinkThreadEntryTurn(txDb, on);
                continue;
              }
              if (on !== last.entry) {
                // One answered on its own was told then.
                const isOpen = isEntryOpen(txDb, on);
                storeEnd(txDb, on, own, settled.storedError);
                // He left this one, and is there for the one that holds the answer: one push still tells him.
                if (isOpen && own.kind === "reply" && !isTold) {
                  isTold = owePushIfAway(txDb, on, "thread.answered");
                }
              }
              followUp?.answered.resolve(own);
            }
          };
        },
      },
      dispatch: async ({ signal, turn }) => {
        claimedTurn = turn;
        turnsIn(db).set(turn, state);
        if (signal.aborted) {
          throw new PrePromptCancelled("cancelled");
        }
        const isolated = isIsolatedAccess();
        const accessMode = isolated ? "isolated" : "full";
        handle.accessMode = accessMode;
        const opened = await sessionForAsk(db, runtime, a, isolated);
        const session = opened.ref;
        const isFresh = session === null;
        const moved = movedLinesOf(agentService, move)
          .map((l) => `${l}\n\n`)
          .join("");
        const [digest, openName, draftChat, computerNow] = await Promise.all([
          mainSessionDigest(agentService, session, opened.compaction),
          readOpenName(ask.screen),
          readDraftChat(ask.screen),
          isolated ? undefined : agentService.computerNow?.(),
        ]);
        if (signal.aborted) {
          throw new PrePromptCancelled("cancelled");
        }
        const message = messageOf(
          db,
          ask,
          entry,
          openName ?? digest.matterNameOf(ask.screen?.open),
          draftChat
        );
        recordTold(db, entry, message.told);
        const agent = sessionAgentFor(db, a, {
          assignmentId: s.id,
          cause: MAIN_ASK,
          session,
          turnId: turn,
        });
        const { recordBackup } = agent;
        if (recordBackup) {
          // Before the run begins, so a restart in the middle of it leaves no record either.
          agent.recordBackup = (selection) => {
            digest.forget();
            recordBackup(selection);
          };
        }
        turnTraceId = agent.agentToolConnection.traceId;
        recordMainTurnSpan(
          "main-session.turn.claim",
          performance.now() - started,
          entry,
          turn,
          turnTraceId
        );
        // Any new main-session ask supersedes the previous turn's ephemeral prompt suggestion.
        rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
        const carried = isFresh
          ? carriedOf(db, entry, message.interruptedEntries)
          : move !== null
            ? missedExchangesOf(
                db,
                a.id,
                a.runtime,
                session,
                entry,
                message.interruptedEntries
              )
            : "";
        const run = await answerNow(
          db,
          runtime,
          agent,
          session,
          `${moved}${carried}${digest.text}${computerNow === undefined ? "" : `${computerNow}\n\n`}${message.text}`,
          (u) => {
            answers.hear(u);
            // A step ended: what the runtime refused before may go in now (`steerIntoTurn`).
            if (
              u.kind === "working" &&
              u.state !== "in_progress" &&
              u.state !== "pending"
            ) {
              handle.moved?.resolve();
              handle.moved = Promise.withResolvers<void>();
            }
          },
          signal,
          isFresh,
          isolated
            ? undefined
            : (suggestionText) => {
                const latest = latestRootThreadEntryOf(db);
                if (
                  latest &&
                  latest.deleted_at === null &&
                  latest.answered_at !== null &&
                  latest.turn_id === turn
                ) {
                  writePrivate(
                    AGENT_SERVICE_PROMPT_SUGGESTION,
                    JSON.stringify({ entry: latest.id, text: suggestionText })
                  );
                }
              }
        );
        void digest.follow(run);
        const cancelRun = async () => {
          state.isStopped = true;
          stopped.resolve();
          // Never waited on past its end: a runtime that ignores it has its session stopped (`endOfMainTurn`).
          await Promise.race([
            runtime.cancel(run.ref).catch(() => undefined),
            run.ended,
            Bun.sleep(STOP_WAIT),
          ]);
        };
        handle.phase = "running";
        handle.moved ??= Promise.withResolvers<void>();
        handle.cancelRun = cancelRun;
        handle.steer = steerOf(
          db,
          runtime,
          run.ref,
          state,
          turn,
          accessMode,
          () => digest.restateOpenItems(run.ref)
        );
        handle.launched?.resolve();
        if (signal.aborted) {
          await cancelRun();
        }
        return {
          cancel: cancelRun,
          isFresh,
          run,
          session: {
            link: run.link,
            ref: run.ref,
            rulesDigest: sha256Hex(agent.rules ?? ""),
          },
        };
      },
      move,
      signal: handle.abort.signal,
    });
    if (result.kind === "busy") {
      return failBeforeTurn("Life is still answering your last words.");
    }
    if (result.kind === "refused") {
      // Only his Stop reads as his; any other refusal before the prompt is Life's own, its reason logged.
      if (handle.abort.signal.aborted) {
        return failBeforeTurn(STOPPED, true);
      }
      if (result.reason === "cancelled") {
        return result.refusal !== undefined
          ? failOnRefusal(result.refusal, result.why)
          : failOnOwnReason(result.why);
      }
      return failBeforeTurn(
        "Life's main session is busy or closed: send your words again."
      );
    }
    if (turnState.answer) {
      return turnState.answer;
    }
    log("agent-service.turn", {
      ok: false,
      what: "main.failed",
      why: `no answer settled (${result.kind})`,
    });
    return errorAnswerOf(
      entry,
      turnState.isDispatched ? COULD_NOT_FINISH : COULD_NOT_START
    );
  } finally {
    if (claimedTurn !== undefined) {
      turnsIn(db).delete(claimedTurn);
    }
  }
}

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

/** User-facing calm line when fast wake intent screening classifies a wake as cancelled or no-request. */
export const wakeDismissalLineOf = (
  intent: HeyLifeIntent | undefined
): string | undefined =>
  intent === "cancelled"
    ? SPOKEN_CANCELLED
    : intent === "no_request"
      ? SPOKEN_NO_REQUEST
      : undefined;

interface ScreeningLive {
  hearers: Set<(l: MainSessionLine) => void>;
  promise: Promise<MainSessionAnswer>;
}

const screeningLiveOf = new WeakMap<
  AgentService["db"],
  Map<string, ScreeningLive>
>();

/**
 * Cancels an active "Hey Life" wake on the host: stops its running turn if an entry already started, otherwise records
 * a deleted tombstone owning `wakeStart` (or a visible quiet `wake_dismissed` row when `cancelReason` is
 * `"spoken_cancelled"`) so neither a racing verified send nor a later batch upload executes it. With
 * `speechStart` he had already sent the wake's request: only what he said from there on is dropped, and nothing stops.
 */
export async function cancelMainSessionWake(
  agentService: AgentService,
  wakeStart: string,
  wroteAt?: string,
  speechStart?: string,
  cancelReason?: "spoken_cancelled"
): Promise<void> {
  if (speechStart !== undefined) {
    dropWakeRest(agentService.db, wakeStart, speechStart, wroteAt);
    return;
  }
  const { alreadyAskedKey, id, isVisible } = cancelWakeEntry(
    agentService.db,
    wakeStart,
    wroteAt,
    cancelReason
  );
  if (isVisible === true) {
    trackLiveActivity(agentService.db, { wakeStart }, id);
    void postLiveActivities(agentService.db);
  }
  if (alreadyAskedKey !== undefined) {
    await stopMainSession(agentService, alreadyAskedKey);
  }
}

const stopPhaseOf = (
  h: Pick<Heard, "lines" | "phase">
): "queued" | "streaming" | "tool_running" => {
  if (h.phase === "queued" || h.phase === "opening") {
    return "queued";
  }
  for (let i = h.lines.length - 1; i >= 0; i -= 1) {
    const kind = h.lines[i]?.kind;
    if (kind === "step") {
      return "tool_running";
    }
    if (kind === "words" || kind === "block") {
      return "streaming";
    }
  }
  return "streaming";
};

/** Why a Stop did nothing: its ask had already ended. */
export const ALREADY_ENDED = "Life is not answering anything now.";

/**
 * Whether his Stop spent `ask`'s key before Life had it. Only a question's key is used again, by a later tap on it, so
 * there the Stop holds for what he wrote up to it.
 */
const isStoppedAhead = (db: AgentService["db"], ask: Ask) => {
  const stoppedAt =
    ask.key === undefined ? undefined : askKeySpentAt(db, ask.key);
  return (
    stoppedAt !== undefined &&
    !(
      isQuestionAskKey(ask.key ?? null) &&
      ask.wroteAt !== undefined &&
      Date.parse(ask.wroteAt) > Date.parse(stoppedAt)
    )
  );
};

/**
 * His Stop, tapped at `stoppedAt`, of the exact ask kept under `key` (a late Stop leaves the next ask alone): running, it
 * ends; opened and never begun (a restart), its entry ends; not here yet, or only being screened, its key is spent, so it
 * never starts. Why not, when it had already ended.
 */
export async function stopMainSession(
  agentService: AgentService,
  key: string,
  stoppedAt = clock().toISOString()
): Promise<typeof ALREADY_ENDED | undefined> {
  const { db } = agentService;
  if (isQuestionAskKey(key)) {
    const written = questionWrittenAt(db, key);
    if (written !== null && Date.parse(written) > Date.parse(stoppedAt)) {
      return ALREADY_ENDED;
    }
  }
  const h = asksOf.get(db)?.get(key);
  if (!h || h.phase === "settled") {
    const e = askEntryOf(db, key);
    if (!e) {
      const previous = askKeySpentAt(db, key);
      if (
        previous === undefined ||
        Date.parse(previous) < Date.parse(stoppedAt)
      ) {
        spendAskKey(db, key, stoppedAt);
      }
      return undefined;
    }
    if (e.deleted_at !== null || e.answered_at !== null) {
      return ALREADY_ENDED;
    }
    endEntryWith(db, e.id, STOPPED, true, true);
    void postLiveActivities(db);
    return undefined;
  }
  if (!h.abort.signal.aborted) {
    const now = clock().getTime();
    reportToDeveloper(
      LIFE_STATE_DIR,
      {
        event: "life_ask_stopped",
        phase: stopPhaseOf(h),
        elapsedBucket: durationBucketOf(Math.max(0, now - h.startedAt)),
      },
      now
    );
  }
  h.abort.abort();
  await h.cancelRun?.();
  return undefined;
}

const replayKnownAsk = (
  known: Heard,
  hear: (l: MainSessionLine) => void,
  left?: AbortSignal
): Promise<MainSessionAnswer> => {
  for (const l of known.lines) {
    hear(l);
  }
  known.hearers.add(hear);
  left?.addEventListener("abort", () => {
    known.hearers.delete(hear);
  });
  return known.end;
};

const rememberHeardAsk = (
  byKey: Map<string, Heard>,
  key: string,
  handle: ActiveAsk,
  end: Promise<MainSessionAnswer>,
  hearers: Set<(l: MainSessionLine) => void>,
  lines: MainSessionLine[]
): void => {
  byKey.set(key, Object.assign(handle, { end, hearers, lines }));
  // Only an ask that ended is forgotten: a running one is never asked twice.
  const oldest = [...byKey].find(([, h]) => h.phase === "settled")?.[0];
  if (byKey.size > ASKS_KEPT && oldest !== undefined) {
    byKey.delete(oldest);
  }
};

/**
 * His words to the main session (`ask.words`), its lines heard by `hear` as they come; its answer. Each ask is one
 * thread entry. A retry under the same key (one of the last `ASKS_KEPT` that reached the session) replays the lines so
 * far and ends with the same answer: never asked twice; only a press can arrive with a different transcript. An ask that never reached
 * the session (busy, no place, a session that would not take it) is not kept, but a spoken one ends there, its error
 * his line. `left` says its hearer went (his phone disconnected): the ask runs on, and he is notified of its outcome.
 */
export function askLife(
  agentService: AgentService,
  input: Ask,
  hear: (l: MainSessionLine) => void,
  left?: AbortSignal
): Promise<MainSessionAnswer> {
  const ask: Ask = input.press
    ? {
        ...input,
        key: askIdOf(`press:${input.press.id}`),
        words: ownerPressWordsOf(input.press.turns),
        spoken: { ...input.spoken, trigger: "press" },
        isPartlyUnconfirmed:
          input.press.turns.length === 0 ||
          input.press.turns.some((t) => t.who !== "owner")
            ? true
            : undefined,
      }
    : input;
  const byKey = asksOf.get(agentService.db) ?? new Map<string, Heard>();
  asksOf.set(agentService.db, byKey);
  const { key } = ask;
  // Only the key is kept with his words, and it alone says later that he tapped them (`isTappedEntry`).
  if (ask.tap === true && !isQuestionAskKey(key ?? null)) {
    return Promise.resolve({
      kind: "error",
      what: "A tap needs its own tap key.",
    });
  }
  const known = key === undefined ? undefined : byKey.get(key);
  const stored =
    key === undefined ? undefined : storedAnswerOf(agentService.db, key, ask);
  // Its key asked other words, or that ask was deleted.
  const isKeyTaken = stored?.kind === "error" && stored.entry === undefined;
  if (isKeyTaken && ask.fromNotification !== true) {
    return Promise.resolve(stored);
  }
  if (ask.fromNotification === true) {
    if (
      isKeyTaken ||
      ((known === undefined || known.phase === "settled") &&
        isQuestionClosedTo(agentService.db, key))
    ) {
      // Its own code: his phone then drops the tap, never on another error.
      return Promise.resolve({
        code: "question_closed",
        kind: "error",
        what: QUESTION_CLOSED,
      });
    }
    if (stored?.entry !== undefined) {
      markFromNotification(agentService.db, stored.entry);
    }
  }
  if (key !== undefined) {
    const inFlight = screeningLiveOf.get(agentService.db)?.get(key);
    if (inFlight) {
      inFlight.hearers.add(hear);
      left?.addEventListener("abort", () => {
        inFlight.hearers.delete(hear);
      });
      return inFlight.promise;
    }
  }
  if (known) {
    return known.entry === stored?.entry
      ? replayKnownAsk(known, hear, left)
      : Promise.resolve({ kind: "error", what: "This ask is unavailable." });
  }
  // His tap sends a "Hey Life" wake's live words once: never beside its spoken ask's entry or an earlier tap's.
  const wakeEntry =
    stored === undefined && ask.wakeStart !== undefined
      ? wakeEntryOf(
          agentService.db,
          ask.wakeStart,
          ask.wroteAt ?? clock().toISOString(),
          ask.speechStart
        )
      : undefined;
  if (wakeEntry !== undefined) {
    log("spoken.dropped", { entryId: wakeEntry, why: "wake already asked" });
    if (ask.closed === true) {
      markRequestClosed(agentService.db, wakeEntry);
    }
    // Its own code: his phone then drops the tap's row and shows that wake's entry, never on another error.
    return Promise.resolve({
      ...errorAnswerOf(wakeEntry, WAKE_ALREADY_ASKED),
      code: "wake_already_asked",
    });
  }
  if (stored?.kind !== undefined) {
    // A spoken ask ends here, its line his answer: nothing else will end it (`spokenOf` gives `{}` with no conversation).
    if (
      ask.spoken !== undefined &&
      stored.kind === "error" &&
      stored.entry !== undefined
    ) {
      endEntryWith(agentService.db, stored.entry, stored.what, true);
    }
    return Promise.resolve(stored);
  }
  if (stored === undefined && isStoppedAhead(agentService.db, ask)) {
    return Promise.resolve({ kind: "error", what: STOPPED });
  }
  const hearers = new Set([hear]);
  left?.addEventListener("abort", () => {
    hearers.delete(hear);
  });
  const startAskLife = (
    existingEntry: number | undefined,
    onRegistered?: () => void
  ): Promise<MainSessionAnswer> => {
    const lines: MainSessionLine[] = [];
    const say = (l: MainSessionLine) => {
      if (l.kind === "step" && isEntryOpen(agentService.db, entry)) {
        // Only a grounded tool step, so the thread and his Live Activity show real progress.
        recordThreadEntryProgress(agentService.db, entry, {
          at: clock().toISOString(),
          verb: l.verb,
          what: l.what,
        });
        void postLiveActivities(agentService.db);
      }
      lines.push(l);
      for (const h of hearers) {
        h(l);
      }
    };
    let isAsked = false;
    const received = clock().getTime();
    if (ask.press) {
      ask.pressInstruction =
        settings().voice?.pressInstruction ??
        String(settingDefinitionOf("voice.pressInstruction")?.default);
      if (existingEntry !== undefined) {
        replaceUnclaimedPress(agentService.db, existingEntry, ask.words ?? "", {
          isHeld: ask.isPartlyUnconfirmed === true,
          isPendantPaused: ask.press.isPaused === true,
        });
      }
    }
    const entry = existingEntry ?? openEntry(agentService.db, ask);
    // His Live Activity moves to "Life is answering" at once, with the words he sent.
    trackLiveActivity(agentService.db, ask, entry);
    void postLiveActivities(agentService.db);
    // His phone says where his ask stands, never "thinking" before anything thinks (his word of 4 Dec 2026).
    say({ kind: "status", state: "received" });
    const handle: ActiveAsk = {
      abort: new AbortController(),
      accessMode: isIsolatedAccess() ? "isolated" : "full",
      entry,
      phase: "queued",
      startedAt: received,
    };
    const end = answer(agentService, ask, entry, say, handle, () => {
      isAsked = true;
    })
      .catch((error: unknown): MainSessionAnswer => {
        log("agent-service.turn", {
          ...errorOf(error),
          ok: false,
          what: "main.failed",
        });
        const what = isAsked ? COULD_NOT_FINISH : COULD_NOT_START;
        endEntryWith(
          agentService.db,
          entry,
          what,
          isAsked || ask.spoken !== undefined
        );
        return errorAnswerOf(entry, what);
      })
      .then((answered) => {
        handle.phase = "settled";
        // Privacy: one category per new failed ask to PostHog EU under Share error reports. Replays return above.
        const failure =
          answered.kind === "error"
            ? (handle.failureCategory ?? askFailures.get(answered.what))
            : undefined;
        if (failure !== undefined) {
          reportToDeveloper(LIFE_STATE_DIR, failure, received);
        }
        if (key !== undefined && !isAsked && !handle.abort.signal.aborted) {
          byKey.delete(key);
        }
        void postLiveActivities(agentService.db);
        // What waited for this turn (`entriesHeldByMainTurn`) goes now, not a tick later.
        startThreadPushRetries(agentService.db);
        return answered;
      });
    if (key !== undefined) {
      rememberHeardAsk(byKey, key, handle, end, hearers, lines);
    }
    onRegistered?.();
    return end;
  };
  const shouldScreenLiveWake =
    stored === undefined &&
    ask.wakeStart !== undefined &&
    ask.spoken === undefined &&
    ask.byTap !== true &&
    ask.closed !== true &&
    ask.words !== undefined &&
    ask.words !== "" &&
    followUpStartOf({
      speechStart: ask.speechStart,
      wakeStart: ask.wakeStart,
    }) === undefined;
  if (shouldScreenLiveWake && ask.wakeStart !== undefined) {
    const wakeStart = ask.wakeStart;
    const screeningMap =
      screeningLiveOf.get(agentService.db) ?? new Map<string, ScreeningLive>();
    screeningLiveOf.set(agentService.db, screeningMap);
    const clearScreening = () => {
      if (key !== undefined) {
        screeningMap.delete(key);
      }
    };
    const promise = (async (): Promise<MainSessionAnswer> => {
      const screened: HeyLifeRequestEndResult = await readHeyLifeRequestEnd([
        ask.words ?? "",
      ]).catch((): HeyLifeRequestEndResult => ({ last: null }));
      const recheckedStored =
        key === undefined
          ? undefined
          : storedAnswerOf(agentService.db, key, ask);
      if (recheckedStored?.kind !== undefined) {
        clearScreening();
        return recheckedStored;
      }
      if (isStoppedAhead(agentService.db, ask)) {
        clearScreening();
        return { kind: "error", what: STOPPED };
      }
      const recheckedWake =
        recheckedStored === undefined
          ? wakeEntryOf(
              agentService.db,
              wakeStart,
              ask.wroteAt ?? clock().toISOString(),
              ask.speechStart
            )
          : undefined;
      if (recheckedWake !== undefined) {
        clearScreening();
        log("spoken.dropped", {
          entryId: recheckedWake,
          why: "wake already asked",
        });
        if (ask.closed === true) {
          markRequestClosed(agentService.db, recheckedWake);
        }
        return {
          ...errorAnswerOf(recheckedWake, WAKE_ALREADY_ASKED),
          code: "wake_already_asked",
        };
      }
      const dismissal = wakeDismissalLineOf(screened.intent);
      if (dismissal !== undefined) {
        const entry = recordWakeDismissedEntry(agentService.db, {
          error: dismissal,
          key: key ?? null,
          wakeSentAt: ask.wroteAt ?? clock().toISOString(),
          wakeStart,
        });
        clearScreening();
        trackLiveActivity(agentService.db, ask, entry);
        void postLiveActivities(agentService.db);
        return errorAnswerOf(entry, dismissal, "wake_dismissed");
      }
      return await startAskLife(recheckedStored?.entry, clearScreening);
    })().finally(() => {
      if (key !== undefined && screeningMap.get(key)?.promise === promise) {
        screeningMap.delete(key);
      }
    });
    if (key !== undefined) {
      screeningMap.set(key, { hearers, promise });
    }
    return promise;
  }
  return startAskLife(stored?.entry);
}
