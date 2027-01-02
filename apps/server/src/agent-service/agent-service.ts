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
import { hostChatPlugins } from "../host/commands/agent-service-command";
import {
  AGENT_TOOL_PORT,
  T3_OWNER_PAIRING_PATH,
} from "../host/connector/connector-http";
import { localKey } from "../host/connector/local-key";
import { callProviderSetup } from "../host/connector/provider-setup-call";
import { convertInstructionsAtStart } from "../memory/matters/convert-instructions-v2";
import { dayNow } from "../memory/time/zone-store";
import { intakeIfOn, tickIfOn, tickOnWrites } from "./agent-service-cycle";
import { startAgentToolServer } from "./agent-tool-port";
import { reconcileAgentService } from "./agent-turns/recover-agent-turns";
import { readComputerNow } from "./computer-now";
import type { ChatPluginReader } from "./contracts/contract";
import { startPluginChat } from "./main-session/plugin-chat";
import { resetHelperActivity } from "./runtimes/t3/t3-helper-activity";
import { T3_RUNTIMES } from "./runtimes/t3/t3-runtime";
import type { AgentService } from "./store/agent-service-writes";
import {
  openAgentServiceStore,
  postReportLine,
} from "./store/agent-service-writes";
import { runStoreSteps } from "./store/store-step";

// The agent service's helper, `life agent-service`: its own process (Life.app's supervisor keeps it while `agentService` is set), its own lock in
// `MACHINE_DIR`, its own store and its agent tool server; never the memory lock. Off, it returns before any of them.

/** A tick past this has hung: the helper exits, and the supervisor starts it again. */
const HUNG_AFTER = 5 * MIN;

/** What `life agent-service report-line` takes: who posts it (a scheduled task, a session), the line, its link, its day (today by default). */
const ReportLinePosted = z
  .object({
    day: z.iso.date().optional(),
    line: z.string().min(1).max(300),
    link: z.string().min(1).optional(),
    source: z.string().min(1).max(60),
  })
  .strict();

export async function runAgentService(): Promise<number> {
  // A frozen copy's clock never moves, so its deadlines (a turn that never began, a wait) would never come: it runs no
  // agent service, whatever its switch says. A replayed copy's clock moves: its agent service runs when on.
  if (isMeasuredCopy() && !isReplayedCopy()) {
    process.stderr.write("a frozen copy runs no agent service\n");
    return 1;
  }
  const why = off("agentService");
  if (why !== undefined && why !== "") {
    process.stdout.write(`${why}\n`);
    return 0;
  }
  const d = await openAgentService();
  let since = performance.now();
  setInterval(() => {
    if (performance.now() - since > HUNG_AFTER) {
      process.stderr.write(
        `${clock().toISOString()} agent service: a tick passed 5 minutes\n`
      );
      // A crash like any other, so the crash card counts it.
      log("run.error", {
        command: "agent-service",
        error: "hung",
        step: "crash",
      });
      process.exit(1);
    }
  }, MIN);
  // A tick that throws (a guard step, `runSteps`) crashes the helper; the supervisor starts it again.
  tickOnWrites(
    (isPollDue) => {
      since = performance.now();
      return tickIfOn(d, isPollDue).catch((error: unknown) => {
        process.stderr.write(
          `${clock().toISOString()} agent service: ${String(error)}\n`
        );
        log("run.error", {
          ...errorOf(error),
          command: "agent-service",
          step: "crash",
        });
        process.exit(1);
      });
    },
    undefined,
    undefined,
    undefined,
    () => intakeIfOn(d)
  );
  return await new Promise<number>(() => {
    // Intentionally never resolves; the helper stays running.
  });
}

/** Posts a validated report line for the nightly, unless the agent service is off. */
export const postAgentServiceReportLine = (json: string): 0 => {
  const why = off("agentService");
  if (why !== undefined && why !== "") {
    process.stdout.write(`${why}\n`);
    return 0;
  }
  const r = ReportLinePosted.parse(JSON.parse(json));
  postReportLine(openAgentServiceStore(), { ...r, day: r.day ?? dayNow() });
  return 0;
};

/**
 * The agent service opened as its helper opens it, under its lock: his instructions converted
 * (`convertInstructionsAtStart`), the store brought to its shape (`runStoreSteps`), what a
 * restart or a crash left reconciled once (`reconcileAgentService`), then its agent tool server. The
 * helper's loop starts here.
 */
export async function openAgentService(
  chatPlugins: ChatPluginReader = hostChatPlugins
): Promise<AgentService> {
  await hold("agent-service");
  // His instructions converted (one-time, 17 Dec 2026), the store's shape, then its open (a store it can't open parks too). A failure leaves the agent service parked, saying why, and the helper idle until
  // the app starts it again (its next start, or a change of his settings): one try per start, never a loop.
  let db: AgentService["db"];
  try {
    await convertInstructionsAtStart();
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
      command: "agent-service",
      step: "store_step",
    });
    process.stderr.write(
      `${clock().toISOString()} agent service: ${String(error)}\n`
    );
    return await new Promise<never>(() => {
      setInterval(() => undefined, HOUR);
    });
  }
  const d: AgentService = {
    chatPlugins,
    computerNow: readComputerNow,
    db,
    // Any instance id runs on the embedded T3; one its catalog doesn't list refuses (`block`, each turn's check).
    instances: T3_RUNTIMES,
    runtimes: {},
  };
  resetHelperActivity();
  await reconcileAgentService(d);
  void startPluginChat(d.chatPlugins).catch(() =>
    log("agent-service.runtime", { what: "plugin_chat.unavailable" })
  );
  startAgentToolServer(d);
  return d;
}

/**
 * `life agent-service t3-pair`: a one-use pairing credential for his own T3 app on the embedded server
 * (`T3_OWNER_PAIRING_SCOPES`: T3's full-access level), on loopback: asked of the running helper's agent tool server by the local key, printed once
 * for him to paste, never stored. 1 when the helper doesn't run or the server can't pair.
 */
export async function printT3OwnerPairingCredential(): Promise<number> {
  const r = await fetch(
    `http://127.0.0.1:${AGENT_TOOL_PORT}${T3_OWNER_PAIRING_PATH}`,
    {
      headers: { authorization: `Bearer ${localKey()}` },
      method: "POST",
      signal: AbortSignal.timeout(90_000),
    }
  ).catch((error: unknown) => errorOf(error).error);
  if (typeof r === "string" || !r.ok) {
    const why =
      typeof r === "string"
        ? `the agent service doesn't run, so there is no embedded T3 server to pair with (${r})`
        : await r.text();
    process.stderr.write(`${why}\n`);
    return 1;
  }
  process.stdout.write(`${JSON.stringify(await r.json())}\n`);
  return 0;
}

/**
 * `life agent-service providers`: one provider setup ask of setup's pages (`ProviderSetupAsk`, JSON on stdin: a key he
 * types never goes on a command line), asked of the running helper's agent tool server by the local key; prints T3's
 * answer as JSON. 1 with the reason on stderr when the helper doesn't run or T3 refuses.
 */
export async function runProviderSetupAsk(): Promise<number> {
  const reply = await callProviderSetup(await Bun.stdin.text());
  if (reply.kind !== "done") {
    process.stderr.write(`${reply.why}\n`);
    return 1;
  }
  process.stdout.write(`${JSON.stringify(reply.json)}\n`);
  return 0;
}
