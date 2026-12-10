import { basename } from "node:path";
import { clock, SECOND } from "../core/clock";
import { onFileChange } from "../core/file-trigger";
import { log, logFileOf } from "../core/log";
import { errorOf } from "../core/log-line";
import { isOn } from "../core/outputs";
import { sweepAskFiles } from "../desk-store/ask-files";
import { TICK_STEP } from "../host/status/crash-card";
import { DECISIONS } from "../memory/decisions/agent-question-lines";
import { INSTRUCTIONS } from "../memory/ledger/instructions";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
  MEMORY,
} from "../memory/store/memory-paths";
import {
  endLostTurns,
  endUnbegunTurns,
  stopWithdrawn,
} from "./agent-turns/recover-agent-turns";
import { readMainBrief } from "./assignments/agent-packet";
import { caretakerBriefOf, standUp } from "./assignments/role-agents";
import {
  receiveComplaints,
  receivePausedImports,
} from "./caretaker/complaint-intake";
import { pollAnswers } from "./decisions/answer-poll";
import { gateDecisions } from "./decisions/gate";
import { recordArrivalHome } from "./decisions/later-home";
import { tellLiveLifeWork } from "./main-session/life-work-live";
import { applyThreadDeletions } from "./main-session/main-questions";
import { compactMainSession } from "./main-session/main-session";
import { receiveSpokenAndToldAsks } from "./main-session/spoken-and-told-ask-intake";
import {
  applyAgentChanges,
  followRuntimeSettings,
} from "./moves/agent-changes";
import { advanceMoves, writeRuntimeBlocks } from "./moves/agent-moves";
import { takeBackMainIfLeft } from "./moves/continue-on-mac";
import type { Desk } from "./store/desk-writes";
import { pollT3Threads } from "./t3/t3-thread";
import { pollMatterWakes } from "./wakes/arrival-route";
import {
  pollCalls,
  pollChannels,
  pollMessages,
  readPeopleOnce,
} from "./wakes/desk-polls";
import { pollHandBacks } from "./wakes/hand-back";
import {
  endAgentsWithoutDecision,
  handOutNext,
  openIntentions,
} from "./wakes/hand-out-tick";
import { endAgentsOnOverMatters } from "./wakes/matter-net";
import { steerRunningTurns } from "./wakes/steer-running-turns";
import { wakeDue } from "./wakes/wake-due";

// The desk's tick (the desk spec, sections 6 and 7) and what runs it: one tick polls his answers and the messages its
// agents wait for into their queues, then starts the turns that are due; each turn ends when its run does
// (`Run.ended`). Everything is read from the store each time, so a sleep or a restart loses nothing.

/**
 * The files the desk's tick finds new work in, all in `memory/` (their writers: the gateway, the watcher, the night,
 * the CLI, the door); every other input of the tick (paused imports, session records, spending, the home arrival)
 * waits for the fallback.
 */
const DESK_INPUTS = new Set(
  [MATTER_LOG, CORRECTIONS, DECISIONS, INSTRUCTIONS, LEDGER].map((p) =>
    basename(p)
  )
);

/** How often: the fallback tick, the messages' poll, and how long a write settles before its tick (also the least time between a tick and the next a write starts; a fallback tick for a missed write runs at once). */
export const EVERY = { poll: 30 * SECOND, settle: 250, tick: 5 * SECOND };

/**
 * The desk's ticks (a trigger, `onFileChange`): one when a write to one of its inputs settles (his answer, an ask, a
 * correction…, by any process), one every 5 s anyway (the fallback, counting what the trigger missed), one at start;
 * never two at once. `isPollDue` once 30 s passed since the last poll tick, whatever woke it (monotonic time, `now`).
 * Returns its stop.
 */
export function tickOnWrites(
  tickOnce: (isPollDue: boolean) => Promise<void>,
  every = EVERY,
  dir = MEMORY,
  now = () => performance.now()
) {
  let lastPoll = Number.NEGATIVE_INFINITY;
  return onFileChange({
    debounceMs: every.settle,
    dir,
    fallbackMs: every.tick,
    job: "desk",
    named: (n) => DESK_INPUTS.has(n),
    run: () => {
      const at = now();
      const isPollDue = at - lastPoll >= every.poll;
      if (isPollDue) {
        lastPoll = at;
      }
      return tickOnce(isPollDue);
    },
  });
}

/** One step of the tick: its name (`desk.tick.<name>` in its error line), its run, and whether it guards the steps after it. */
type TickStep = readonly [name: string, run: () => unknown, isGuard?: boolean];

/**
 * Each failing step's last error and its UTC log day, so a step that throws every tick logs once a day (the crash card
 * reads only today's log) and once more when it recovers.
 */
const failing = new Map<string, string>();

/**
 * Runs `steps` in order. One that throws is logged as a `run.error` of step `desk.tick.<name>` (once per step, error and day;
 * `desk.step_recovered` once it runs again; the crash card counts it), and the rest still run. A guard's failure ends
 * them instead and rejects (the helper crashes, as it always did): its later steps would undo what it guards.
 */
export async function runSteps(steps: readonly TickStep[]) {
  for (const [name, run, isGuard] of steps) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the tick's steps run in order
      await run();
      if (failing.delete(name)) {
        log("desk.step_recovered", { step: `${TICK_STEP}${name}` });
      }
    } catch (error) {
      if (isGuard) {
        throw error;
      }
      const e = errorOf(error);
      const seen = `${logFileOf(clock().toISOString())} ${e.error}`;
      if (failing.get(name) !== seen) {
        failing.set(name, seen);
        log("run.error", {
          ...e,
          command: "desk",
          step: `${TICK_STEP}${name}`,
        });
      }
    }
  }
}

/**
 * One tick of the desk, its steps in order (`runSteps`: a failing step is logged and the rest run):
 * 1. his word about his agents (`applyAgentChanges`, a guard: his Stop before any wake), a changed runtime setting of a
 *    standing role (`followRuntimeSettings`), and each move one step on (`advanceMoves`);
 * 2. the standing main session and caretaker (`standUp`), the main session taken back from his Mac, and compacted;
 * 3. his complaints and paused imports for the caretaker, and his spoken asks for the main session (before the
 *    hand-out may take the last place);
 * 4. his intentions (`openIntentions`), then the hand-out (`handOutNext`: at most one start, a look every 10 minutes);
 * 5. his deleted thread entries blanked, and, when the poll is due, the ask files swept;
 * 6. his Undo (`stopWithdrawn`, a guard: what he took back is never queued nor woken), his answers (`pollAnswers`)
 *    and hand-backs (`pollHandBacks`), the turns that never began (`endUnbegunTurns`), and what came for the running
 *    turns (`steerRunningTurns`);
 * 7. the turns due (`wakeDue`: a new agent's first turn never waits behind the polls), then his arrival home (a Later
 *    waiting for it) and the gate on the cards left;
 * 8. when the poll is due: each runtime's block, the messages (then the matter wakes, once caught up), the calls that
 *    ended (after the messages, so a chat's messages and its call are one burst), the event channels a wait names,
 *    the T3 threads, Life work he asked to hear about, the assignments whose matter is over for them, the hand-outs
 *    with no card in time, the turns lost to a restart (what they queue is woken next tick), and what the polls
 *    brought for the running turns.
 */
export async function tick(desk: Desk, isPollDue = true) {
  const people = readPeopleOnce();
  const polls: TickStep[] = [
    ["runtime_blocks", () => writeRuntimeBlocks(desk)],
    // The messages are queued before news wakes route: their `alreadySeen` reads what was queued.
    [
      "messages",
      async () => {
        if (await pollMessages(desk, people)) {
          await pollMatterWakes(desk, people);
        }
      },
    ],
    ["calls", () => pollCalls(desk, people)],
    ["channels", () => pollChannels(desk, people)],
    ["t3", () => pollT3Threads(desk)],
    ["life_work", () => tellLiveLifeWork(desk)],
    ["over_matters", () => endAgentsOnOverMatters(desk)],
    ["without_decision", () => endAgentsWithoutDecision(desk)],
    ["lost_turns", () => endLostTurns(desk)],
    // What the polls brought for a running turn reaches it this tick.
    ["steer_after_polls", () => steerRunningTurns(desk)],
  ];
  await runSteps([
    ["agent_changes", () => applyAgentChanges(desk), true],
    ["runtime_settings", () => followRuntimeSettings(desk)],
    ["moves", () => advanceMoves(desk)],
    [
      "stand_up",
      () => {
        standUp(desk, "main", readMainBrief());
        standUp(desk, "caretaker", caretakerBriefOf());
      },
    ],
    // Ask Life may come at any moment: the main session is taken back from his Mac whenever he left it, no wake needed.
    ["take_back_main", () => takeBackMainIfLeft(desk)],
    // A big, quiet main session shrinks while he is away; nothing waits on it.
    ["compact_main", () => compactMainSession(desk)],
    ["complaints", () => receiveComplaints(desk)],
    ["paused_imports", () => receivePausedImports(desk)],
    ["spoken_asks", () => receiveSpokenAndToldAsks(desk)],
    ["intentions", () => openIntentions(desk)],
    ["hand_out", () => handOutNext(desk)],
    ["thread_deletions", () => applyThreadDeletions(desk.db)],
    ...(isPollDue
      ? [["ask_files", () => sweepAskFiles(desk.db)] as const]
      : []),
    // His Undo (or Undo + rapid re-answer) stops any unbegun turn on the superseded answer before new answers queue.
    ["withdrawn", () => stopWithdrawn(desk), true],
    ["answers", () => pollAnswers(desk)],
    ["hand_backs", () => pollHandBacks(desk)],
    ["unbegun_turns", () => endUnbegunTurns(desk)],
    // What came for a running worker turn reaches it now, not at its next wake.
    ["steer", () => steerRunningTurns(desk)],
    ["wake_due", () => wakeDue(desk)],
    // His Laters that wait for home end at his arrival there, kept before the gate reads them (`laterUntilOf`).
    ["later_home", () => recordArrivalHome(clock())],
    ["gate", () => gateDecisions(desk)],
    ...(isPollDue ? polls : []),
  ]);
}

/** The live helper respects pause; replay and isolated ticks still run their explicit work. */
export function tickIfOn(desk: Desk, isPollDue = true) {
  return isOn("desk") ? tick(desk, isPollDue) : Promise.resolve();
}
