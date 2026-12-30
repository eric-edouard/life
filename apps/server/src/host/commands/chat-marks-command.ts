import { Command } from "commander";

import { listNotificationSounds } from "../../core/notification-sounds";
import { chatFiltersOf } from "../messaging/chat-filter-change";
import {
  ChatMarksChange,
  changeLocalChatState,
  readChatMarks,
} from "../messaging/chat-marks";
import type { ExitSlot } from "./cli-output";
import { printJson, refusingCommand, setExit } from "./cli-output";

// `bun life chat-marks show`: prints current Life-only chat marks, notify levels, mutes, and filters.
// `bun life chat-marks '<change>' --said '…'`: changes Life-only chat marks on his words, run by his own sessions,
// never by a registered agent (`OWNER_WRITES`). The same writer as his tap and Ask Life (`changeLocalChatState`).

/** Builds the `chat-marks` Commander leaf command. */
export function buildChatMarksCommand(slot: ExitSlot): Command {
  return new Command("chat-marks")
    .description("Read (`show`) or change Life-only chat marks on his words")
    .argument("<change>", '"show", or JSON matching change_local_chat_state')
    .option("--said <words>", "his words (required for changes)")
    .action(
      setExit(slot, (arg: string, opts: { said?: string }, cmd: Command) =>
        refusingCommand(async () => {
          if (arg === "show") {
            const marks = readChatMarks();
            return printJson({
              chats: marks.chats,
              filters: chatFiltersOf(marks),
              people: marks.people,
              sounds: listNotificationSounds(),
              sources: marks.sources,
            });
          }
          if (opts.said === undefined || opts.said === "") {
            cmd.outputHelp({ error: true });
            return 2;
          }
          const change = ChatMarksChange.parse(JSON.parse(arg));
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
