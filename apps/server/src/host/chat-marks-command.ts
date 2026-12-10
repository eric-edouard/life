import { Command } from "commander";
import { ChatMarksChange } from "../records/chat-mark";
import { changeChatMarks } from "./chat-marks";
import {
  type ExitSlot,
  printJson,
  refusingCommand,
  runCommander,
  setExit,
} from "./cli-output";

// `bun life chat-marks '<change>' --said '…'`: his Life-only chat marks from a shell, run by his own sessions on his
// words, never by a desk agent (`host/cli.ts` refuses it under `LIFE_DESK_AGENT`, and the send guard does in an agent's
// shell: `OWNER_WRITES`). The same writer as his tap and Ask Life (`changeChatMarks`), the change as
// `change_chat_marks` takes it.

/** Builds the `chat-marks` Commander leaf command. */
export function buildChatMarksCommand(slot: ExitSlot): Command {
  return new Command("chat-marks")
    .description("Change Life-only chat marks on his words")
    .argument("<change>", "JSON matching change_chat_marks")
    .requiredOption("--said <words>", "his words")
    .action(
      setExit(slot, (json: string, opts: { said: string }) =>
        refusingCommand(async () => {
          const change = ChatMarksChange.parse(JSON.parse(json));
          return printJson(
            await changeChatMarks(change, {
              from: "terminal",
              said: opts.said,
            })
          );
        })
      )
    );
}

/** Runs `bun life chat-marks …`; a usage mistake or refusal exits 2. */
export const chatMarksCommand = (args: string[]) =>
  runCommander(buildChatMarksCommand, args);
