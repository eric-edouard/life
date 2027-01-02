import { runtimeOf } from "../../agent-service-reads/agent-selection-read";
import { MOVE_REASONS } from "../../agent-service-reads/move-read";
import {
  isQuestionAskKey,
  isQuestionClosedTo,
} from "../../agent-service-reads/open-questions";
import {
  askKeySpentAt,
  isEntryOpen,
} from "../../agent-service-reads/thread-history-reads";
import { clock } from "../../core/clock";
import {
  durationBucketOf,
  reportToDeveloper,
} from "../../core/developer-reporting";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { settings } from "../../core/settings";
import { askIdOf } from "../../host/acts/asks";
import type {
  MainSessionAnswer,
  MainSessionLine,
} from "../../wire/main-session-wire";
import {
  COULD_NOT_FINISH,
  errorAnswerOf,
  ownerPressWordsOf,
  presentPrePromptRefusal,
  QUESTION_CLOSED,
  WAKE_ALREADY_ASKED,
} from "../../wire/main-session-wire";
import { settingDefinitionOf } from "../../wire/settings/setting-definitions";
import { standingAgentOf } from "../assignments/role-agents";
import {
  NO_AGENT_CHOICE,
  runtimeFor,
  runtimeRefusalOf,
} from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import {
  markFromNotification,
  markRequestClosed,
  recordThreadEntryProgress,
  replaceUnclaimedPress,
  spendAskKey,
} from "../store/thread-writes";
import type { ActiveAsk, Heard } from "./ask-registry";
import {
  asksOf,
  currentAskOf,
  isStoppedAhead,
  rememberHeardAsk,
  replayKnownAsk,
  screeningLiveOf,
  stopPhaseOf,
} from "./ask-registry";
import { postLiveActivities, trackLiveActivity } from "./live-activities";
import { warmRunningMatters } from "./main-session-digest";
import { isIsolatedAccess } from "./main-session-fresh";
import type { Ask } from "./main-session-prompt";
import { MAIN_STOPPED, runMainAsk } from "./main-session-run";
import { steerIntoTurn } from "./main-session-steer";
import { askFailures, COULD_NOT_START, STOPPED } from "./main-turn-end";
import { storedAnswerOf } from "./stored-ask-answers";
import {
  askEntryOf,
  cancelWakeEntry,
  dropWakeRest,
  endEntryWith,
  openEntry,
  questionWrittenAt,
  react,
  wakeEntryOf,
} from "./thread-entries";
import { startThreadPushRetries } from "./thread-pushes";
import { screenLiveWake, shouldScreenLiveWakeAsk } from "./wake-intake";

export { isAsking, owePushIfAway, sayOnAsk } from "./ask-registry";
export { answerNow } from "./main-session-run";
export { storedAnswerOf } from "./stored-ask-answers";
export { wakeDismissalLineOf } from "./wake-intake";

// Ask Life wakes only on the owner's words. Each ask gets a thread entry. New asks steer an opening or running turn.
// One native session carries the conversation across asks, its runtime compacting it when it must. A missing session, or one
// whose brief or history no longer stands (`sessionForAsk`), starts fresh with the current brief and the conversation as data.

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

/** Why a Stop did nothing: its ask had already ended. */
export const ALREADY_ENDED = "Life is not answering anything now.";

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
  if (
    shouldScreenLiveWakeAsk(ask, stored !== undefined) &&
    ask.wakeStart !== undefined
  ) {
    return screenLiveWake(
      agentService,
      ask,
      ask.wakeStart,
      hearers,
      startAskLife
    );
  }
  return startAskLife(stored?.entry);
}
