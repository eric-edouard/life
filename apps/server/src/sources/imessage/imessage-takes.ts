import type { AutomationAct } from "../../core/imessage-automation-acts";
import type { ChatTakes } from "../shared/chat-contract";
import { NO_MESSAGE_ACTS } from "../shared/chat-takes";

/** What Messages.app sends by osascript besides text: files, each its own message, then its text; no reply, reaction or mention. */
const TAKES: ChatTakes = {
  ...NO_MESSAGE_ACTS,
  file: true,
  mentions: false,
  reaction: false,
  reply: false,
};
/** Apple's windows: an edit within 15 minutes, 5 times; an unsend within 2 minutes. */
const EDIT_WINDOW = { maxAgeS: 900, maxCount: 5 };
const UNSEND_WINDOW = { maxAgeS: 120 };

/** What an iMessage chat takes with these acts proven: `TAKES`, widened by each, never by name. */
export function automationTakesOf(acts: readonly AutomationAct[]): ChatTakes {
  return {
    ...TAKES,
    edit: acts.includes("edit") && EDIT_WINDOW,
    reaction: acts.includes("reaction"),
    readReceipts: acts.includes("read"),
    reply: acts.includes("reply"),
    typing: acts.includes("typing"),
    unsend: acts.includes("unsend") && UNSEND_WINDOW,
  };
}
