import { Command } from "commander";

import { ChatMarksChange, changeLocalChatState } from "../messaging/chat-marks";
import type { ExitSlot } from "./cli-output";
import { printJson, refusingCommand, setExit } from "./cli-output";

// `bun life chat-marks '<change>' --said '…'`: his Life-only chat marks from a shell, run by his own sessions on his
// words, never by a registered agent (`host/cli.ts` refuses it under the agents' mark (`UNDER_AGENT_ENV`), and the send guard does in an agent's
// shell: `OWNER_WRITES`). The same writer as his tap and Ask Life (`changeLocalChatState`), the change as
// `change_local_chat_state` takes it.

/** Builds the `chat-marks` Commander leaf command. */
export function buildChatMarksCommand(slot: ExitSlot): Command {
  return new Command("chat-marks")
    .description("Change Life-only chat marks on his words")
    .argument("<change>", "JSON matching change_local_chat_state")
    .requiredOption("--said <words>", "his words")
    .action(
      setExit(slot, (json: string, opts: { said: string }) =>
        refusingCommand(async () => {
          const change = ChatMarksChange.parse(JSON.parse(json));
          return printJson(
            await changeLocalChatState(change, {
              from: "terminal",
              said: opts.said,
            })
          );
        })
      )
    );
}
