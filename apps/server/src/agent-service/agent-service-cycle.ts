import { basename } from "node:path";
import { sweepAskFiles } from "../agent-service-reads/ask-files";
import { clock, SECOND } from "../core/clock";
import { onFileChange } from "../core/file-trigger";
import { log, logFileOf } from "../core/log";
import { errorOf } from "../core/log-line";
import { isOn } from "../core/outputs";
import { TICK_STEP } from "../host/status/crash-card";
import { INSTRUCTIONS } from "../memory/ledger/instructions";
import { DECISIONS } from "../memory/owner-requests/submitted-request-events";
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
import { tellLiveLifeWork } from "./main-session/life-work-live";
import { applyThreadDeletions } from "./main-session/main-questions";
import { compactMainSession } from "./main-session/main-session";
import { receiveSpokenAndForwardedOwnerAsks } from "./main-session/spoken-and-told-ask-intake";
import {
  applyAgentChanges,
  followRuntimeSettings,
} from "./moves/agent-changes";
import {
  advanceReassignmentsAndRuntimeSwitches,
  writeRuntimeBlocks,
} from "./moves/agent-moves";
import { takeBackMainIfLeft } from "./moves/continue-on-mac";
import { pollAnswers } from "./owner-requests/answer-poll";
import { checkPendingOwnerRequests } from "./owner-requests/gate";
import { recordArrivalHome } from "./owner-requests/later-home";
import type { AgentService } from "./store/agent-service-writes";
import { pollT3Threads } from "./t3/t3-thread";
import {
  pollCalls,
  pollChannels,
  pollMessages,
  readPeopleOnce,
} from "./wakes/agent-service-polls";
import { pollMatterWakes } from "./wakes/arrival-route";
import {
  assignNextMatters,
  closeOverdueAutomaticAssignments,
  openIntentions,
} from "./wakes/assign-next-matters";
import { endAgentsOnOverMatters } from "./wakes/close-over-matter-assignments";
import type { ReadPeople } from "./wakes/event-queue";
import { pollHandBacks } from "./wakes/hand-back";
import { steerRunningTurns } from "./wakes/steer-running-turns";
import { wakeDue } from "./wakes/wake-due";

// The agent service's tick (the agent service spec, sections 6 and 7) and what runs it: one tick polls his answers and the messages its
// agents wait for into their queues, then starts the turns that are due; each turn ends when its run does
// (`Run.ended`). Everything is read from the store each time, so a sleep or a restart loses nothing.

/**
 * The files the agent service's tick finds new work in, all in `memory/` (their writers: the gateway, the watcher, the night,
 * the CLI, the agent tool server); every other input of the tick (paused imports, session records, spending, the home arrival)
 * waits for the fallback.
 */
const AGENT_SERVICE_INPUTS = new Set(
  [MATTER_LOG, CORRECTIONS, DECISIONS, INSTRUCTIONS, LEDGER].map((p) =>
    basename(p)
  )
);

/** How often: the fallback tick, the messages' poll, and how long a write settles before its tick (also the least time between a tick and the next a write starts; a fallback tick for a missed write runs at once). */
export const EVERY = { poll: 30 * SECOND, settle: 250, tick: 5 * SECOND };

/**
 * The agent service's ticks (a trigger, `onFileChange`): one when a write to one of its inputs settles (his answer, an ask, a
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
    named: (n) => AGENT_SERVICE_INPUTS.has(n),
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

/** What a tick hands its phases, read once for all of them: the people (`readPeopleOnce`) and whether the poll is due. */
interface TickInputs {
  readonly isPollDue: boolean;
  readonly people: ReadPeople;
}

/**
 * One phase of the tick: its name (`desk.tick.<name>` in its error line), its run, the phases it must come after,
 * whether it guards the phases after it, and whether it runs only when the poll is due.
 */
interface TickPhase {
  readonly after: readonly string[];
  readonly isGuard?: true;
  readonly isPoll?: true;
  readonly name: string;
  readonly run: (agentService: AgentService, inputs: TickInputs) => unknown;
}

/**
 * Each failing phase's last error and its UTC log day, so a phase that throws every tick logs once a day (the crash card
 * reads only today's log) and once more when it recovers.
 */
const failing = new Map<string, string>();

/**
 * Runs `phases` in table order, a poll phase only when the poll is due. One that throws is logged as a `run.error` of
 * step `desk.tick.<name>` (once per phase, error and day; `desk.step_recovered` once it runs again; the crash card
 * counts it), and the rest still run. A guard's failure ends them instead and rejects (the helper crashes, as it always
 * did): its later phases would undo what it guards.
 */
export async function runPhases(
  phases: readonly TickPhase[],
  agentService: AgentService,
  inputs: TickInputs
) {
  const due = phases.filter((p) => !p.isPoll || inputs.isPollDue);
  for (const { name, run, isGuard } of due) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the tick's phases run in order
      await run(agentService, inputs);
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
 * The agent service's tick, its phases in order (`runPhases`: a failing phase is logged and the rest run):
 * 1. his word about his agents (`applyAgentChanges`, a guard: his Stop before any wake), a changed runtime setting of a
 *    standing role (`followRuntimeSettings`), and each move one step on (`advanceReassignmentsAndRuntimeSwitches`);
 * 2. the standing main session and caretaker (`standUp`), the main session taken back from his Mac, and compacted;
 * 3. his complaints and paused imports for the caretaker, and his spoken asks for the main session (before the
 *    hand-out may take the last place);
 * 4. his intentions (`openIntentions`), then `assignNextMatters` fills available assignment slots every 10 minutes without starting agents;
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
export const TICK_PHASES: readonly TickPhase[] = [
  { after: [], isGuard: true, name: "agent_changes", run: applyAgentChanges },
  {
    after: ["agent_changes"],
    name: "runtime_settings",
    run: followRuntimeSettings,
  },
  {
    after: ["agent_changes"],
    name: "moves",
    run: advanceReassignmentsAndRuntimeSwitches,
  },
  {
    after: ["agent_changes"],
    name: "stand_up",
    run: (agentService) => {
      standUp(agentService, "main", readMainBrief());
      standUp(agentService, "caretaker", caretakerBriefOf());
    },
  },
  // Ask Life may come at any moment: the main session is taken back from his Mac whenever he left it, no wake needed.
  { after: ["stand_up"], name: "take_back_main", run: takeBackMainIfLeft },
  // A big, quiet main session shrinks while he is away; nothing waits on it.
  {
    after: ["take_back_main"],
    name: "compact_main",
    run: (agentService) => compactMainSession(agentService),
  },
  { after: ["stand_up"], name: "complaints", run: receiveComplaints },
  { after: ["stand_up"], name: "paused_imports", run: receivePausedImports },
  {
    after: ["stand_up"],
    name: "spoken_asks",
    run: receiveSpokenAndForwardedOwnerAsks,
  },
  { after: [], name: "intentions", run: openIntentions },
  {
    after: ["complaints", "paused_imports", "spoken_asks", "intentions"],
    name: "hand_out",
    run: (agentService) => assignNextMatters(agentService),
  },
  {
    after: [],
    name: "thread_deletions",
    run: (agentService) => applyThreadDeletions(agentService.db),
  },
  {
    after: [],
    isPoll: true,
    name: "ask_files",
    run: (agentService) => sweepAskFiles(agentService.db),
  },
  // His Undo (or Undo + rapid re-answer) stops any unbegun turn on the superseded answer before new answers queue.
  {
    after: ["agent_changes"],
    isGuard: true,
    name: "withdrawn",
    run: (agentService) => stopWithdrawn(agentService),
  },
  {
    after: ["withdrawn"],
    name: "answers",
    run: pollAnswers,
  },
  {
    after: ["withdrawn"],
    name: "hand_backs",
    run: (agentService) => pollHandBacks(agentService),
  },
  { after: ["withdrawn"], name: "unbegun_turns", run: endUnbegunTurns },
  // What came for a running worker turn reaches it now, not at its next wake.
  { after: ["answers", "hand_backs"], name: "steer", run: steerRunningTurns },
  {
    after: ["moves", "stand_up", "hand_out", "unbegun_turns", "steer"],
    name: "wake_due",
    run: wakeDue,
  },
  // His Laters that wait for home end at his arrival there, kept before the gate reads them (`laterUntilOf`).
  { after: [], name: "later_home", run: () => recordArrivalHome(clock()) },
  {
    after: ["wake_due", "later_home"],
    name: "gate",
    run: (agentService) => checkPendingOwnerRequests(agentService),
  },
  { after: [], isPoll: true, name: "runtime_blocks", run: writeRuntimeBlocks },
  // The messages are queued before news wakes route: their `alreadySeen` reads what was queued.
  {
    after: [],
    isPoll: true,
    name: "messages",
    run: async (agentService, { people }) => {
      if (await pollMessages(agentService, people)) {
        await pollMatterWakes(agentService, people);
      }
    },
  },
  {
    after: ["messages"],
    isPoll: true,
    name: "calls",
    run: (agentService, { people }) => pollCalls(agentService, people),
  },
  {
    after: [],
    isPoll: true,
    name: "channels",
    run: (agentService, { people }) => pollChannels(agentService, people),
  },
  {
    after: [],
    isPoll: true,
    name: "t3",
    run: (agentService) => pollT3Threads(agentService),
  },
  {
    after: [],
    isPoll: true,
    name: "life_work",
    run: (agentService) => tellLiveLifeWork(agentService),
  },
  {
    after: [],
    isPoll: true,
    name: "over_matters",
    run: endAgentsOnOverMatters,
  },
  {
    after: [],
    isPoll: true,
    name: "without_decision",
    run: closeOverdueAutomaticAssignments,
  },
  { after: ["wake_due"], isPoll: true, name: "lost_turns", run: endLostTurns },
  // What the polls brought for a running turn reaches it this tick.
  {
    after: ["messages", "calls", "channels", "t3", "life_work", "lost_turns"],
    isPoll: true,
    name: "steer_after_polls",
    run: steerRunningTurns,
  },
];

export function tick(agentService: AgentService, isPollDue = true) {
  // Read after his agent changes and Undo; the message poll reads again after turns may send.
  // agentQuestionsNow reuses the fold until its files or clock window change.
  return runPhases(TICK_PHASES, agentService, {
    isPollDue,
    people: readPeopleOnce(),
  });
}

/** The live helper respects pause; replay and isolated ticks still run their explicit work. */
export function tickIfOn(agentService: AgentService, isPollDue = true) {
  return isOn("desk") ? tick(agentService, isPollDue) : Promise.resolve();
}
