import { Command } from "commander";
import { z } from "zod";
import {
  clock,
  HOUR,
  isMeasuredCopy,
  isReplayedCopy,
  MIN,
} from "../core/clock";
import { writeJson } from "../core/files";
import { hold } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { off } from "../core/outputs";
import { DESK_PARKED } from "../core/paths";
import type { RuntimeName } from "../core/runtimes";
import type { ExitSlot } from "../host/commands/cli-output";
import { setExit } from "../host/commands/cli-output";
import { dayNow } from "../memory/time/zone-store";
import { endTurnsCutByRestart } from "./agent-turns/recover-agent-turns";
import { tickIfOn, tickOnWrites } from "./desk-tick";
import { openDoor } from "./door/desk-door";
import { claudeSdkRuntime } from "./runtimes/claude/claude-sdk-runtime";
import { codexAppRuntime } from "./runtimes/codex/codex-app-runtime";
import type { Runtime } from "./runtimes/contract";
import { piRuntime } from "./runtimes/pi/pi-runtime";
import type { Desk } from "./store/desk-writes";
import { openDesk, postReportLine } from "./store/desk-writes";
import { runStoreSteps } from "./store/store-step";

// The desk's helper, `life desk`: its own process (Life.app's supervisor keeps it while `desk` is set), its own lock in
// `MACHINE_DIR`, its own store and its door; never the memory lock. Off, it returns before any of them.

/** The runtimes the desk drives, by name. */
export const RUNTIMES: Record<RuntimeName, Runtime> = {
  claude: claudeSdkRuntime(),
  codex: codexAppRuntime(),
  pi: piRuntime(),
};

/** The runtime map for frozen question-case runs (`ask-in-copy.ts`): Claude alone, whose requests route through the replay proxy. */
export const replayRuntimes = (): Record<string, Runtime> => ({
  claude: RUNTIMES.claude,
});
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

async function runDeskDaemon(): Promise<number> {
  const why = off("desk");
  if (why) {
    console.log(why);
    return 0;
  }
  // A frozen copy's clock never moves, so its deadlines (a turn that never began, a wait) would never come: it runs no
  // desk, only a question case's one ask (`ask-in-copy.ts`). A replayed copy's clock moves: its desk runs.
  if (isMeasuredCopy() && !isReplayedCopy()) {
    console.error("a frozen copy runs no desk");
    return 1;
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
  // A tick that throws (a guard step, `runSteps`) crashes the helper; the supervisor starts it again.
  tickOnWrites((isPollDue) => {
    since = performance.now();
    return tickIfOn(d, isPollDue).catch((error: unknown) => {
      console.error(`${clock().toISOString()} desk: ${String(error)}`);
      log("run.error", { ...errorOf(error), command: "desk", step: "crash" });
      process.exit(1);
    });
  });
  return await new Promise<number>(() => undefined);
}

/**
 * Builds `life desk`: the helper kept running by the app, and `life desk report-line '<json>'` which posts a line for
 * the nightly report's Agents section. Zero options on `desk` itself.
 */
export function buildDeskCommand(slot: ExitSlot): Command {
  const cmd = new Command("desk").description(
    "The desk helper and report-line posting"
  );
  cmd
    .command("run", { hidden: true, isDefault: true })
    .description("Run the desk helper loop")
    .action(setExit(slot, () => runDeskDaemon()));
  cmd
    .command("report-line")
    .description("Post a line for the nightly report's Agents section")
    .argument("<json>", "ReportLinePosted JSON")
    .action(
      setExit(slot, (json: string) => {
        const why = off("desk");
        if (why) {
          console.log(why);
          return 0;
        }
        const r = ReportLinePosted.parse(JSON.parse(json));
        postReportLine(openDesk(), { ...r, day: r.day ?? dayNow() });
        return 0;
      })
    );
  return cmd;
}

/**
 * The desk opened as its helper opens it, under its lock: the store brought to its shape (`runStoreSteps`), turns a
 * restart cut ended, then its door. The
 * helper's loop and the replay's one event (`replay-desk.ts`) both start here.
 */
export async function openDeskHelper(): Promise<Desk> {
  await hold("desk");
  // The store's shape, before anything opens it. A failure leaves the desk parked, saying why, and the helper idle until
  // the app starts it again (its next start, or a change of his settings): one try per start, never a loop.
  try {
    runStoreSteps();
  } catch (error) {
    // The Agents status card turns red on it for as long as this helper parks (`desk-card.ts`), and the nightly report
    // mails it.
    writeJson(DESK_PARKED, { at: clock().toISOString(), error: String(error) });
    log("run.error", {
      ...errorOf(error),
      command: "desk",
      step: "store_step",
    });
    console.error(`${clock().toISOString()} desk: ${String(error)}`);
    await new Promise(() => setInterval(() => undefined, HOUR));
  }
  const d: Desk = { db: openDesk(), runtimes: RUNTIMES };
  endTurnsCutByRestart(d);
  openDoor(d);
  return d;
}
