import { basename } from "node:path";
import { SECOND } from "../core/clock";
import { onFileChange } from "../core/file-trigger";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { sweepAskFiles } from "../desk-store/ask-files";
import { DECISIONS } from "../memory/decisions/agent-question-lines";
import { INSTRUCTIONS } from "../memory/instructions";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
  MEMORY,
} from "../memory/memory-files";
import {
  endLostTurns,
  endUnbegunTurns,
  stopWithdrawn,
} from "./agent-turns/recover-agent-turns";
import { caretakerBriefOf, standUp } from "./assignments/role-agents";
import {
  receiveComplaints,
  receivePausedImports,
} from "./caretaker/complaint-intake";
import { pollAnswers } from "./decisions/answer-poll";
import { gateDecisions } from "./decisions/gate";
import { applyAgentChanges, followRuntimeSettings } from "./door/agent-changes";
import { tellLiveLifeWork } from "./main-session/life-work-live";
import { compactMainSession } from "./main-session/main-session";
import { readMainBrief } from "./main-session/main-session-prompt";
import { receiveSpokenAsks } from "./main-session/spoken-ask-intake";
import { blankDeletedThreadEntries } from "./main-session/thread-deletions";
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

/**
 * One tick of the desk, its steps in order:
 * 1. his word about his agents (`applyAgentChanges`), a changed runtime setting of a standing role (`followRuntimeSettings`),
 *    and each move one step on (`advanceMoves`);
 * 2. the standing main session and caretaker (`standUp`), the main session taken back from his Mac, and compacted;
 * 3. his complaints and paused imports for the caretaker, and his spoken asks for the main session (before the
 *    hand-out may take the last place);
 * 4. his intentions (`openIntentions`), then the hand-out (`handOutNext`: at most one start, a look every 10 minutes);
 * 5. his deleted thread entries blanked, and, when the poll is due, the ask files swept;
 * 6. his Undo (`stopWithdrawn`), his answers (`pollAnswers`) and hand-backs (`pollHandBacks`), the turns that never
 *    began (`endUnbegunTurns`), and what came for the running turns (`steerRunningTurns`);
 * 7. the turns due (`wakeDue`: a new agent's first turn never waits behind the polls), then the gate on the cards left;
 * 8. when the poll is due: each runtime's block, the messages (then the matter wakes, once caught up), the calls that
 *    ended (after the messages, so a chat's messages and its call are one burst), the event channels a wait names,
 *    the T3 threads, Life work he asked to hear about, the assignments whose matter is over for them, the hand-outs
 *    with no card in time, the turns lost to a restart (what they queue is woken next tick), and what the polls
 *    brought for the running turns.
 */
export async function tick(desk: Desk, isPollDue = true) {
  await applyAgentChanges(desk);
  await followRuntimeSettings(desk);
  await advanceMoves(desk);
  standUp(desk, "main", readMainBrief());
  standUp(desk, "caretaker", caretakerBriefOf());
  // Ask Life may come at any moment: the main session is taken back from his Mac whenever he left it, no wake needed.
  await takeBackMainIfLeft(desk);
  // A big, quiet main session shrinks while he is away; nothing waits on it.
  compactMainSession(desk);
  await receiveComplaints(desk);
  await receivePausedImports(desk);
  const people = readPeopleOnce();
  // A failure here never holds his answers or the turns due.
  await receiveSpokenAsks(desk).catch((error: unknown) =>
    log("desk.asks", { ...errorOf(error), ok: false })
  );
  await openIntentions(desk);
  await handOutNext(desk);
  blankDeletedThreadEntries(desk.db);
  if (isPollDue) {
    sweepAskFiles(desk.db);
  }
  // His Undo (or Undo + rapid re-answer) stops any unbegun turn on the superseded answer before new answers queue.
  await stopWithdrawn(desk);
  pollAnswers(desk);
  pollHandBacks(desk);
  await endUnbegunTurns(desk);
  // What came for a running worker turn reaches it now, not at its next wake.
  await steerRunningTurns(desk);
  await wakeDue(desk);
  await gateDecisions(desk).catch((error: unknown) =>
    log("desk.gate", { ...errorOf(error), ok: false })
  );
  if (isPollDue) {
    await writeRuntimeBlocks(desk);
    // A message a wait wants gets its `message.received` before watch/news wakes route to leased workers.
    if (await pollMessages(desk, people)) {
      await pollMatterWakes(desk, people);
    }
    await pollCalls(desk, people);
    await pollChannels(desk, people);
    // Each `t3` call is bounded (`t3-seat.ts`); a failure never holds the tick.
    await pollT3Threads(desk).catch((error: unknown) =>
      log("desk.t3", { ...errorOf(error), ok: false })
    );
    // Life work he asked to hear about, once it runs where it changed; a failure never holds the tick.
    await tellLiveLifeWork(desk).catch((error: unknown) =>
      log("desk.life_work", { ...errorOf(error), ok: false })
    );
    await endAgentsOnOverMatters(desk, people);
    await endAgentsWithoutDecision(desk);
    await endLostTurns(desk);
    // What the polls brought for a running turn reaches it this tick.
    await steerRunningTurns(desk);
  }
}
