import { Command } from "commander";
import { changeImessageAutomation } from "../../core/imessage-automation";
import {
  automationCheckAnswerOf,
  printImessageAutomationState,
  startMessagesAutomationCheck,
} from "../setup/mac-access";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";
/** Builds `bun life imessage-automation` (`[status]|check|off`). Zero options on `imessage-automation` itself. */
export function buildImessageAutomationCommand(slot: ExitSlot): Command {
  const cmd = new Command("imessage-automation");
  addSub(cmd, "status", slot, () => printImessageAutomationState(), {
    cmd: { hidden: true, isDefault: true },
  });
  addSub(cmd, "check", slot, async () => {
    try {
      const started = await startMessagesAutomationCheck();
      console.log(
        JSON.stringify(
          automationCheckAnswerOf(
            "proof" in started ? { proof: await started.proof } : started
          )
        )
      );
      return 0;
    } catch (e) {
      console.error((e as Error).message);
      return 1;
    }
  });
  addSub(cmd, "off", slot, () => {
    changeImessageAutomation({ acts: [], provenFor: "" });
    return printImessageAutomationState();
  });
  return cmd;
}
