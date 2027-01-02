import { Command } from "commander";

import {
  automationBuildNow,
  changeImessageAutomation,
  readImessageAutomation,
} from "../../core/imessage-automation";
import {
  automationCheckAnswerOf,
  automationReadOf,
  readAccessNow,
  startMessagesAutomationCheck,
} from "../platform/mac-access";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";

async function printImessageAutomationState(): Promise<number> {
  const { statuses } = await readAccessNow();
  const proven = readImessageAutomation();
  const build = proven.provenFor === "" ? "" : automationBuildNow();
  process.stdout.write(
    `${JSON.stringify(automationReadOf(statuses, proven, build))}\n`
  );
  return 0;
}

export function buildImessageAutomationCommand(slot: ExitSlot): Command {
  const cmd = new Command("imessage-automation");
  addSub(cmd, "status", slot, () => printImessageAutomationState(), {
    cmd: { hidden: true, isDefault: true },
  });
  addSub(cmd, "check", slot, async () => {
    try {
      const started = await startMessagesAutomationCheck();
      process.stdout.write(
        `${JSON.stringify(
          automationCheckAnswerOf(
            "proof" in started ? { proof: await started.proof } : started
          )
        )}\n`
      );
      return 0;
    } catch (e) {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      return 1;
    }
  });
  addSub(cmd, "off", slot, () => {
    changeImessageAutomation({ acts: [], provenFor: "" });
    return printImessageAutomationState();
  });
  return cmd;
}
