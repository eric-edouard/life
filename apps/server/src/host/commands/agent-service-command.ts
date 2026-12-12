import { Command } from "commander";
import type { ExitSlot } from "./cli-output";
import { setExit } from "./cli-output";
/**
 * Builds `life desk`: the helper kept running by the app, and `life desk report-line '<json>'` which posts a line for
 * the nightly report's Agents section. Zero options on `desk` itself.
 */
export function buildAgentServiceCommand(
  slot: ExitSlot,
  actions: {
    run: () => Promise<number>;
    reportLine: (json: string) => number;
  }
): Command {
  const cmd = new Command("desk").description(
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
  return cmd;
}
