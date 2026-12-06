import { z } from "zod";
import {
  clock,
  HOUR,
  isMeasuredCopy,
  isReplayedCopy,
  MIN,
} from "../core/clock";
import { hold } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { RuntimeName } from "../core/names";
import { off } from "../core/outputs";
import { dayNow } from "../memory/zones";
import { endTurnsCutByRestart } from "./agent-turns/recover-agent-turns";
import { tick } from "./desk-clock";
import { tickOnWrites } from "./desk-ticks";
import { openDoor } from "./door/desk-door";
import { resumeOutsideAsks } from "./main-session/main-session-resume";
import { catchUpHandoffs } from "./one-off-projects";
import { claudeSdkRuntime } from "./runtimes/claude-sdk-runtime";
import { codexAppRuntime } from "./runtimes/codex-app-runtime";
import type { Runtime } from "./runtimes/contract";
import { piRuntime } from "./runtimes/pi-runtime";
import { type Desk, openDesk, postReportLine } from "./store/desk-store";
import {
  stepDecisionTables,
  stepFallbackModel,
  stepFollowsAndStops,
  stepGithubWaits,
  stepMatterIds,
  stepMoves,
  stepRoleCheck,
  stepRoles,
  stepStore,
  stepTurnInput,
  stepTurnModel,
  stepTurnSearchCost,
} from "./store/store-step";

// The desk's helper, `life desk`: its own process (Life.app's supervisor keeps it while `desk` is set), its own lock in
// `MACHINE_DIR`, its own store and its door; never the memory lock. Off, it returns before any of them.

/** The runtimes the desk drives, by name. */
export const RUNTIMES: Record<RuntimeName, Runtime> = {
  claude: claudeSdkRuntime(),
  codex: codexAppRuntime(),
  pi: piRuntime(),
};
/** A tick past this has hung: the helper exits, and the supervisor starts it again. */
const HUNG_AFTER = 5 * MIN;

/** What `life desk report-line` takes: who posts it (a scheduled task, a session), the line, its link, its day (today by default). */
const ReportLinePosted = z
  .object({
    day: z.iso.date().optional(),
    line: z.string().min(1).max(300),
    link: z.string().min(1).optional(),
    source: z.string().min(1).max(60),
  })
  .strict();

/**
 * `life desk`: the helper, kept running by the app; `life desk report-line '<json>'` posts a line for the nightly
 * report's Agents section (one per source per day: a second replaces it).
 */
export async function desk() {
  const why = off("desk");
  if (why) {
    console.log(why);
    return 0;
  }
  const [verb, json] = process.argv.slice(3);
  // A frozen copy's clock never moves, so its deadlines (a turn that never began, a wait) would never come: it runs no
  // desk, only a question case's one ask (`ask-in-copy.ts`). A replayed copy's clock moves: its desk runs.
  if (isMeasuredCopy() && !isReplayedCopy() && verb !== "report-line") {
    console.error("a frozen copy runs no desk");
    return 1;
  }
  if (verb === "report-line") {
    const r = ReportLinePosted.parse(JSON.parse(json ?? ""));
    postReportLine(openDesk(), { ...r, day: r.day ?? dayNow() });
    return 0;
  }
  const d = await openDeskHelper();
  let since = performance.now();
  setInterval(() => {
    if (performance.now() - since > HUNG_AFTER) {
      console.error(`${clock().toISOString()} desk: a tick passed 5 minutes`);
      // A crash like any other, so the crash card counts it.
      log("run.error", { command: "desk", error: "hung", step: "crash" });
      process.exit(1);
    }
  }, MIN);
  // A tick that throws crashes the helper, as the loop did; the supervisor starts it again.
  tickOnWrites((isPollDue) => {
    since = performance.now();
    return tick(d, isPollDue).catch((error: unknown) => {
      console.error(`${clock().toISOString()} desk: ${String(error)}`);
      log("run.error", { ...errorOf(error), command: "desk", step: "crash" });
      process.exit(1);
    });
  });
  return await new Promise<number>(() => undefined);
}

/**
 * The desk opened as its helper opens it, under its lock: the store brought to its shape (each step once), turns a
 * restart cut ended, each one-off project's handoff held, then its door. The helper's loop and the replay's one event
 * (`replay-desk.ts`) both start here.
 */
export async function openDeskHelper(): Promise<Desk> {
  await hold("desk");
  // The store's shape, before anything opens it. A refusal or a failure leaves the desk off, saying why, and the helper
  // idle until the app starts it again (its next start, or a change of his settings): one try per start, never a loop.
  try {
    log("desk.store_step", { done: stepStore() });
    log("desk.store_step", { done: stepRoles(), step: "roles" });
    log("desk.store_step", { done: stepTurnModel(), step: "turn-model" });
    log("desk.store_step", { done: stepMatterIds(), step: "matter ids" });
    log("desk.store_step", { done: stepMoves(), step: "moves" });
    log("desk.store_step", { done: stepRoleCheck(), step: "role check" });
    log("desk.store_step", {
      done: stepTurnSearchCost(),
      step: "turn search cost",
    });
    log("desk.store_step", {
      done: stepFollowsAndStops(),
      step: "follows and stops",
    });
    log("desk.store_step", {
      done: stepGithubWaits(),
      step: "github waits",
    });
    log("desk.store_step", {
      done: stepFallbackModel(),
      step: "fallback model",
    });
    log("desk.store_step", { done: stepTurnInput(), step: "turn input" });
    log("desk.store_step", {
      done: stepDecisionTables(),
      step: "decision tables",
    });
  } catch (error) {
    log("desk.store_step", { ...errorOf(error), ok: false });
    console.error(`${clock().toISOString()} desk: ${String(error)}`);
    await new Promise(() => setInterval(() => undefined, HOUR));
  }
  const d: Desk = { db: openDesk(), runtimes: RUNTIMES };
  endTurnsCutByRestart(d);
  resumeOutsideAsks(d);
  // Before the door opens and any agent wakes: each one-off project's agent holds its handoff.
  await catchUpHandoffs(d).catch((error: unknown) =>
    log("desk.one_off_project", { ...errorOf(error), ok: false })
  );
  openDoor(d);
  return d;
}
