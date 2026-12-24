import { HOUR } from "../../core/clock";
import { FULL_DISK, isFileAbsent, unreadable } from "../../core/file-access";
import type { Descriptor } from "../shared/contract";
import {
  DB,
  handleOf,
  imessageLinkOf,
  imessageOpenOf,
  incomingImessage,
  isImessageGroup,
  newestImessage,
  readImessage,
  readImessageAt,
  readImessageChatPictures,
  readImessageHolding,
  readSharedPictures,
} from "./imessage";
import { messagesAppSend, readImessageTyping } from "./imessage-app";
import { proveAutomation } from "./imessage-automation-proof";
import { imessageMessaging } from "./imessage-chats";

// iMessage and SMS as a source (`Descriptor`): read from Messages' chat.db, sent through Messages.app.

export const imessageSource: Descriptor = {
  appOpenUrl: "messages://",
  capturesOnItsOwn: true,
  chatLinkOf: imessageLinkOf,
  chatOpenOf: imessageOpenOf,
  group: isImessageGroup,
  handleOf,
  hasPhoneHandles: true,
  holding: readImessageHolding,
  incoming: incomingImessage,
  integration: {
    privacy:
      "Read on this computer from the Messages app's store; what Life reads goes to the AI you chose, and turning the source off stops it.",
    requirements: [{ check: "full_disk_access", kind: "permission" }],
    value: {
      answer: "Sam's message from Tuesday: dinner at 8, his place.",
      ask: "What did Sam say about Saturday?",
    },
  },
  kind: "chat",
  label: "iMessage",
  onMap: {
    about: "Your messages, sent and received.",
    group: 0,
    noun: "message",
    order: 2,
  },
  activity: { saved: "iMessage conversation" },
  macOnly: true,
  messageAt: (id) => readImessageAt(id),
  messaging: {
    ...imessageMessaging(),
    hasLiveOnlyChatName: true,
    readTyping: (chat) => readImessageTyping(chat),
  },
  missing: () =>
    unreadable(
      DB,
      FULL_DISK,
      "Open Messages on your computer and sign in with your Apple Account."
    ),
  storeAbsent: () => isFileAbsent(DB),
  name: "imessage",
  newest: newestImessage,
  pictures: () => [...readSharedPictures(), ...readImessageChatPictures()],
  proveAutomation: (ownHandles) => proveAutomation(ownHandles),
  reach: { handles: (d) => [...d.phone, ...d.cardPhones], order: 2 },
  read: readImessage,
  send: messagesAppSend(),
  silentAfter: 24 * HOUR,
};
