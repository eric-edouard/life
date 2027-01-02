import { basename } from "node:path";

import { sweepAskFiles } from "../agent-service-reads/ask-files";
import { clock, SECOND } from "../core/clock";
import { onFileChange } from "../core/file-trigger";
import { checkHostTakeover } from "../core/host-lease";
import { log, logFileOf } from "../core/log";
import { errorOf } from "../core/log-line";
import { isOn } from "../core/outputs";
import { measureLaps, recordSpan } from "../core/trace";
import { TICK_STEP } from "../host/health/crash-card";
import { fireDueScheduledSends } from "../host/owner-requests/scheduled-sends";
import { INSTRUCTIONS } from "../memory/matters/instructions";
import { OWNER_REQUESTS } from "../memory/owner-requests/submitted-request-events";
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
import { standUp } from "./assignments/role-agents";
import { checkAndTriggerHostUpdated } from "./main-session/host-updated-turn";
import { postLiveActivities } from "./main-session/live-activities";
import { applyThreadDeletions } from "./main-session/main-questions";
import {
  announceHostUpdateInThread,
  refreshMainSessionHealth,
} from "./main-session/main-session-health";
import { ringDueReminders } from "./main-session/reminders";
import { receiveSpokenAndForwardedOwnerAsks } from "./main-session/spoken-and-told-ask-intake";
import { tellNow } from "./main-session/tell-now";
import {
  applyAgentChanges,
  followRuntimeSettings,
} from "./moves/agent-changes";
import {
  advanceReassignmentsAndRuntimeSwitches,
  writeRuntimeBlocks,
} from "./moves/agent-moves";
import { pollAnswers } from "./owner-requests/answer-poll";
import { checkPendingOwnerRequests } from "./owner-requests/gate";
import { recordArrivalHome } from "./owner-requests/later-home";
import { drainPeerInbox } from "./peer-inbox";
import type { AgentService } from "./store/agent-service-writes";
import {
  pollCalls,
  pollChannels,
  pollMessages,
  readPeopleOnce,
} from "./wakes/agent-service-polls";
import { pollMatterWakes } from "./wakes/arrival-route";
import { endAgentsOnOverMatters } from "./wakes/close-over-matter-assignments";
import type { ReadPeople } from "./wakes/event-queue";
import { pollHandBacks } from "./wakes/hand-back";
import { pollMeaningHits } from "./wakes/meaning-hits-poll";
import { steerRunningTurns } from "./wakes/steer-running-turns";
import { wakeDue } from "./wakes/wake-due";

// The agent service's tick (the agent service spec, sections 6 and 7) and what runs it: one tick polls his answers and the messages its
// agents wait for into their queues, then starts the turns that are due; each turn ends when its run does
// (`Run.ended`). Everything is read from the store each time, so a sleep or a restart loses nothing.

/**
 * The files the agent service's tick finds new work in, all in `memory/` (their writers: the gateway, the watcher, the night,
 * the CLI, the agent tool server); every other input of the tick (paused imports, spending, the home arrival)
 * waits for the fallback.
 */
const AGENT_SERVICE_INPUTS = new Set(
  [MATTER_LOG, CORRECTIONS, OWNER_REQUESTS, INSTRUCTIONS, LEDGER].map((p) =>
    basename(p)
  )
);

/** How often: the fallback tick, the messages' poll, and how long a write settles before its tick (also the least time between a tick and the next a write starts; a fallback tick for a missed write runs at once). */
export const EVERY = { poll: 30 * SECOND, settle: 50, tick: 5 * SECOND };

/**
 * The agent service's ticks (a trigger, `onFileChange`): one when a write to one of its inputs settles (his answer, an ask, a
 * correction…, by any process), one every 5 s anyway (the fallback, counting what the trigger missed), one at start;
 * never two at once. `isPollDue` once 30 s passed since the last poll tick, whatever woke it (monotonic time, `now`).
 * A ledger write heard while a tick runs (a poll tick can take seconds) runs `intakeOnce` at once, so his spoken ask
 * never waits for the rest of that tick; once no tick runs, the tick's own trigger takes it. Returns its stop.
 */
export function tickOnWrites(
  tickOnce: (isPollDue: boolean) => Promise<void>,
  every = EVERY,
  dir = MEMORY,
  now = () => performance.now(),
  intakeOnce: () => Promise<void> = () => Promise.resolve()
) {
  let lastPoll = Number.NEGATIVE_INFINITY;
  // The intake runs alone only after the first tick ended (after its stand-up), and only while another tick runs.
  let hasTicked = false;
  let ticking = false;
  const stopIntake = onFileChange({
    debounceMs: every.settle,
    dir,
    fallbackMs: every.tick,
    job: "agent-service.asks",
    named: (n) => n === basename(LEDGER),
    run: () => (hasTicked && ticking ? intakeOnce() : undefined),
  });
  const stopTicks = onFileChange({
    debounceMs: every.settle,
    dir,
    fallbackMs: every.tick,
    job: "agent-service",
    named: (n) => AGENT_SERVICE_INPUTS.has(n),
    run: () => {
      const at = now();
      const isPollDue = at - lastPoll >= every.poll;
      if (isPollDue) {
        lastPoll = at;
      }
      ticking = true;
      return tickOnce(isPollDue).finally(() => {
        ticking = false;
        hasTicked = true;
      });
    },
  });
  return () => {
    stopIntake();
    stopTicks();
  };
}

/** What a tick hands its phases, read once for all of them: the people (`readPeopleOnce`) and whether the poll is due. */
interface TickInputs {
  readonly isPollDue: boolean;
  readonly people: ReadPeople;
}

/**
 * One phase of the tick: its name (`agent-service.tick.<name>` in its error line), its run, the phases it must come after,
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

/** A phase this long is logged (`runPhases`). */
const SLOW_PHASE_MS = SECOND;
const BEAT_MS = 100;
/** The shortest part of a slow phase its line names (`lap`). */
const LAP_MS = 50;

/** What the process has used so far; nothing where the system can't say, so measuring never stops a phase. */
const readUsage = () => {
  try {
    const { majorPageFault, systemCPUTime, userCPUTime } =
      process.resourceUsage();
    return { cpuMs: (userCPUTime + systemCPUTime) / 1000, majorPageFault };
  } catch {
    return null;
  }
};

/** Times a phase from here: its length, and its longest freeze (`lateMs`: how late a timer came at worst, the process answering nobody meanwhile). */
function timePhase() {
  const start = performance.now();
  let last = start;
  let lateMs = 0;
  const before = readUsage();
  const beat = () => {
    const at = performance.now();
    lateMs = Math.max(lateMs, at - last - BEAT_MS);
    last = at;
  };
  const beats = setInterval(beat, BEAT_MS);
  return () => {
    clearInterval(beats);
    beat();
    const used = readUsage();
    return {
      ...(before && used
        ? {
            cpuMs: Math.round(used.cpuMs - before.cpuMs),
            pageFaults: used.majorPageFault - before.majorPageFault,
          }
        : {}),
      lateMs: Math.round(lateMs),
      ms: last - start,
    };
  };
}

/**
 * Runs `phases` in table order, a poll phase only when the poll is due. One that throws is logged as a `run.error` of
 * step `agent-service.tick.<name>` (once per phase, error and day; `agent-service.step_recovered` once it runs again; the crash card
 * counts it), and the rest still run. A guard's failure ends them instead and rejects (the helper crashes, as it always
 * did): its later phases would undo what it guards. One over a second is a `perf.span` of the same step: its length, and
 * its longest single freeze of the process (`lateMs`), never their sum; the processor time the process used meanwhile
 * (`cpuMs`: far under its length, it waited for the disk, a lock or its turn) and its reads from disk of memory swapped
 * out (`pageFaults`); and its parts that took the longest (`lap`).
 */
export async function runPhases(
  phases: readonly TickPhase[],
  agentService: AgentService,
  inputs: TickInputs
) {
  const due = phases.filter((p) => !p.isPoll || inputs.isPollDue);
  for (const { name, run, isGuard } of due) {
    const timed = timePhase();
    const laps = measureLaps(LAP_MS);
    let ok = false;
    try {
      await laps.run(() => run(agentService, inputs));
      ok = true;
      if (failing.delete(name)) {
        log("agent-service.step_recovered", { step: `${TICK_STEP}${name}` });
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
          command: "agent-service",
          step: `${TICK_STEP}${name}`,
        });
      }
    } finally {
      const { ms, ...cost } = timed();
      if (ms > SLOW_PHASE_MS) {
        recordSpan(`${TICK_STEP}${name}`, ms, {
          counters: { ...cost, ...laps.counters() },
          ok,
        });
      }
    }
  }
}

/** One steer pass at a time: the tick's own phases and the mid-tick intake (`intakeIfOn`) never overlap. */
let steerDone: Promise<unknown> = Promise.resolve();
const steerTurns = (agentService: AgentService) => {
  const run = steerDone.then(() => steerRunningTurns(agentService));
  steerDone = Promise.allSettled([run]);
  return run;
};

/** One intake at a time: the tick's own phase and the one a ledger write heard mid-tick runs (`tickOnWrites`). */
let intakeDone: Promise<unknown> = Promise.resolve();
const receiveAsks = (agentService: AgentService) => {
  const run = intakeDone.then(() =>
    receiveSpokenAndForwardedOwnerAsks(agentService)
  );
  // Its caller hears a failure; the next intake only waits for it to settle.
  intakeDone = Promise.allSettled([run]);
  return run;
};

/**
 * The agent service's tick, its phases in order (`runPhases`: a failing phase is logged and the rest run):
 * 1. his word about his agents (`applyAgentChanges`, a guard: his Stop before any wake), a changed runtime setting of a
 *    standing role (`followRuntimeSettings`), and each move one step on (`advanceReassignmentsAndRuntimeSwitches`);
 * 2. the standing main session (`standUp`);
 * 3. his spoken and forwarded asks for the main session and workers;
 * 4. his deleted thread entries blanked, his reminders that are due rung (`ringDueReminders`), his Live Activity told what changed, and, when the poll is due, the ask files swept;
 * 6. his Undo (`stopWithdrawn`, a guard: what he took back is never queued nor woken), his answers (`pollAnswers`)
 *    and hand-backs (`pollHandBacks`), the turns that never began (`endUnbegunTurns`), and what came for the running
 *    turns (`steerRunningTurns`);
 * 7. the turns due (`wakeDue`: a new agent's first turn never waits behind the polls), then his arrival home (a Later
 *    waiting for it) and the gate on the cards left;
 * 8. when the poll is due: each runtime's block, the messages (then the matter wakes, once caught up), the calls that
 *    ended (after the messages, so a chat's messages and its call are one burst), the event channels a wait names,
 *    the assignments whose matter is over for them, automatic assignments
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
    run: (agentService: AgentService): void => {
      standUp(agentService, "main", readMainBrief());
    },
  },
  {
    after: ["stand_up"],
    name: "spoken_asks",
    run: receiveAsks,
  },
  {
    after: [],
    name: "thread_deletions",
    run: (agentService) => applyThreadDeletions(agentService.db),
  },
  // By code alone, whatever the AI, the budget or requests-only mode say: he asked for it.
  { after: ["thread_deletions"], name: "reminders", run: ringDueReminders },
  {
    after: [],
    isPoll: true,
    name: "ask_files",
    run: (agentService) => sweepAskFiles(agentService.db),
  },
  // After his asks are in: what he just asked about needs no telling.
  // Under requests-only too: it is Life's word to him, no agent's work, and his interruption level rules it.
  { after: ["reminders"], name: "tell_now", run: tellNow },
  {
    after: ["stand_up", "thread_deletions"],
    name: "host_updated",
    run: (agentService): void => {
      checkAndTriggerHostUpdated(agentService);
    },
  },
  // Not waited for: a slow push never holds the tick.
  {
    after: ["spoken_asks", "thread_deletions"],
    name: "live_activities",
    run: (agentService): void => {
      void postLiveActivities(agentService.db);
    },
  },
  // His Undo (or Undo + rapid re-answer) stops any unbegun turn on the superseded answer before new answers queue.
  {
    after: ["agent_changes"],
    isGuard: true,
    name: "withdrawn",
    run: (agentService) => stopWithdrawn(agentService),
  },
  // By code alone, un-awaited: never holds or fails the tick.
  {
    after: ["agent_changes", "withdrawn"],
    name: "scheduled_sends",
    run: (): void => {
      fireDueScheduledSends();
    },
  },
  {
    after: ["withdrawn"],
    name: "answers",
    run: pollAnswers,
  },
  {
    after: ["stand_up", "answers"],
    name: "peer_inbox",
    run: async (agentService) => {
      await drainPeerInbox(agentService);
    },
  },
  {
    after: ["withdrawn"],
    name: "hand_backs",
    run: (agentService) => pollHandBacks(agentService),
  },
  { after: ["withdrawn"], name: "unbegun_turns", run: endUnbegunTurns },
  // What came for a running worker turn reaches it now, not at its next wake.
  { after: ["answers", "hand_backs"], name: "steer", run: steerTurns },
  {
    after: ["moves", "stand_up", "spoken_asks", "unbegun_turns", "steer"],
    name: "wake_due",
    run: wakeDue,
  },
  // His Laters that wait for home end at his arrival there, kept before the gate reads them (`laterUntilOf`).
  { after: [], name: "later_home", run: () => recordArrivalHome(clock()) },
  // Close over matters and withdraw their stale cards before the gate reads and delivers cards.
  {
    after: [],
    isPoll: true,
    name: "over_matters",
    run: endAgentsOnOverMatters,
  },
  {
    after: ["wake_due", "later_home"],
    name: "gate",
    run: (agentService) => checkPendingOwnerRequests(agentService),
  },
  {
    after: [],
    isPoll: true,
    name: "runtime_blocks",
    run: (service) => {
      refreshMainSessionHealth();
      announceHostUpdateInThread(service.db);
      return writeRuntimeBlocks(service);
    },
  },
  // The messages are queued before news wakes route: their `alreadySeen` reads what was queued.
  {
    after: [],
    isPoll: true,
    name: "messages",
    run: async (agentService, { people }) => {
      if (await pollMessages(agentService, people)) {
        await pollMatterWakes(agentService, people);
      }
      await pollMeaningHits(agentService, people);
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
  { after: ["wake_due"], isPoll: true, name: "lost_turns", run: endLostTurns },
  // Not waited for: his thread list never holds the tick.
  {
    after: ["over_matters", "lost_turns"],
    isPoll: true,
    name: "thread_list",
    run: (agentService): void => {
      agentService.instances
        ?.tidyThreads(agentService.db)
        .catch((error: unknown) => {
          log("agent-service.runtime", {
            runtime: "t3",
            what: "t3.thread_list_untidied",
            ...errorOf(error),
          });
        });
    },
  },
  // What the polls brought for a running turn reaches it this tick.
  {
    after: ["messages", "calls", "channels", "lost_turns"],
    isPoll: true,
    name: "steer_after_polls",
    run: steerTurns,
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

const INTAKE = TICK_PHASES.filter(
  (p) => p.name === "spoken_asks" || p.name === "steer"
);

/** His asks taken in and steered into running turns while a tick runs (`tickOnWrites`); off while the agent service is paused or taken over. */
export const intakeIfOn = (agentService: AgentService) =>
  isOn("agentService") && !checkHostTakeover().stopped
    ? runPhases(INTAKE, agentService, {
        isPollDue: false,
        people: readPeopleOnce(),
      })
    : Promise.resolve();

/** The live helper respects pause and host takeover; replay and isolated ticks still run their explicit work. */
export function tickIfOn(agentService: AgentService, isPollDue = true) {
  return isOn("agentService") && !checkHostTakeover().stopped
    ? tick(agentService, isPollDue)
    : Promise.resolve();
}
