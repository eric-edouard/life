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
import { AGENT_SERVICE_PARKED } from "../core/paths";
import type { RuntimeName } from "../core/runtimes";
import { dayNow } from "../memory/time/zone-store";
import { tickIfOn, tickOnWrites } from "./agent-service-cycle";
import { reconcileAgentService } from "./agent-turns/recover-agent-turns";
import { startAgentToolServer } from "./registered-agent-tools/agent-tool-server";
import { claudeSdkRuntime } from "./runtimes/claude/claude-sdk-runtime";
import { codexAppRuntime } from "./runtimes/codex/codex-app-runtime";
import type { Runtime } from "./runtimes/contract";
import { piRuntime } from "./runtimes/pi/pi-runtime";
import type { AgentService } from "./store/agent-service-writes";
import {
  openAgentServiceStore,
  postReportLine,
} from "./store/agent-service-writes";
import { runStoreSteps } from "./store/store-step";

// The agent service's helper, `life desk`: its own process (Life.app's supervisor keeps it while `desk` is set), its own lock in
// `MACHINE_DIR`, its own store and its agent tool server; never the memory lock. Off, it returns before any of them.

/** The runtimes the agent service drives, by name. */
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

export async function runAgentService(): Promise<number> {
  const why = off("desk");
  if (why) {
    console.log(why);
    return 0;
  }
  // A frozen copy's clock never moves, so its deadlines (a turn that never began, a wait) would never come: it runs no
  // agent service, only a question case's one ask (`ask-in-copy.ts`). A replayed copy's clock moves: its agent service runs.
  if (isMeasuredCopy() && !isReplayedCopy()) {
    console.error("a frozen copy runs no agent service");
    return 1;
  }
  const d = await openAgentService();
  let since = performance.now();
  setInterval(() => {
    if (performance.now() - since > HUNG_AFTER) {
      console.error(
        `${clock().toISOString()} agent service: a tick passed 5 minutes`
      );
      // A crash like any other, so the crash card counts it.
      log("run.error", { command: "desk", error: "hung", step: "crash" });
      process.exit(1);
    }
  }, MIN);
  // A tick that throws (a guard step, `runSteps`) crashes the helper; the supervisor starts it again.
  tickOnWrites((isPollDue) => {
    since = performance.now();
    return tickIfOn(d, isPollDue).catch((error: unknown) => {
      console.error(`${clock().toISOString()} agent service: ${String(error)}`);
      log("run.error", { ...errorOf(error), command: "desk", step: "crash" });
      process.exit(1);
    });
  });
  return await new Promise<number>(() => undefined);
}

/** Posts a validated report line for the nightly, unless the agent service is off. */
export const postAgentServiceReportLine = (json: string): 0 => {
  const why = off("desk");
  if (why) {
    console.log(why);
    return 0;
  }
  const r = ReportLinePosted.parse(JSON.parse(json));
  postReportLine(openAgentServiceStore(), { ...r, day: r.day ?? dayNow() });
  return 0;
};

/**
 * The agent service opened as its helper opens it, under its lock: the store brought to its shape (`runStoreSteps`), what a
 * restart or a crash left reconciled once (`reconcileAgentService`), then its agent tool server. The
 * helper's loop and the replay's one event (`replay-agent-service.ts`) both start here.
 */
export async function openAgentService(): Promise<AgentService> {
  await hold("desk");
  // The store's shape, then its open (a store it can't open parks too). A failure leaves the agent service parked, saying why, and the helper idle until
  // the app starts it again (its next start, or a change of his settings): one try per start, never a loop.
  let db: AgentService["db"];
  try {
    runStoreSteps();
    db = openAgentServiceStore();
  } catch (error) {
    // The Agents status card turns red on it for as long as this helper parks (`agent-service-status.ts`), and the nightly report
    // mails it.
    writeJson(AGENT_SERVICE_PARKED, {
      at: clock().toISOString(),
      error: String(error),
    });
    log("run.error", {
      ...errorOf(error),
      command: "desk",
      step: "store_step",
    });
    console.error(`${clock().toISOString()} agent service: ${String(error)}`);
    return await new Promise<never>(() => setInterval(() => undefined, HOUR));
  }
  const d: AgentService = { db, runtimes: RUNTIMES };
  await reconcileAgentService(d);
  startAgentToolServer(d);
  return d;
}
