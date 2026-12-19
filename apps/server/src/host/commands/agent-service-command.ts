import { Command } from "commander";

import type { ExitSlot } from "./cli-output";
import { setExit } from "./cli-output";
/**
 * Builds `life agent-service`: the helper kept running by the app, `life agent-service report-line '<json>'` which posts a line for
 * the nightly report's Agents section, and `life agent-service t3-pair`, his own T3 app's pairing credential
 * for the embedded T3 server. Zero options on `agent-service` itself.
 */
export function buildAgentServiceCommand(
  slot: ExitSlot,
  actions: {
    providers: () => Promise<number>;
    run: () => Promise<number>;
    reportLine: (json: string) => number;
    t3Pair: () => Promise<number>;
  }
): Command {
  const cmd = new Command("agent-service").description(
    "The agent service helper and report-line posting"
  );
  cmd
    .command("run", { hidden: true, isDefault: true })
    .description("Run the agent service helper loop")
    .action(setExit(slot, actions.run));
  cmd
    .command("report-line")
    .description("Post a line for the nightly report's Agents section")
    .argument("<json>", "ReportLinePosted JSON")
    .action(setExit(slot, actions.reportLine));
  cmd
    .command("providers", { hidden: true })
    .description(
      "One ask of setup's agent accounts on the embedded T3 (JSON on stdin: list, enable, disable, install, sign-in, sign-in-state, finish-sign-in, cancel-sign-in, sign-out, update)"
    )
    .action(setExit(slot, actions.providers));
  cmd
    .command("t3-pair")
    .description(
      "A one-use pairing credential for your own T3 app on Life's embedded T3 server: reads and operates its threads (loopback only)"
    )
    .action(setExit(slot, actions.t3Pair));
  return cmd;
}
