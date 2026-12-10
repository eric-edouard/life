import { HOUR } from "../core/clock";
import { FULL_DISK, unreadable } from "../core/files";
import type { Descriptor } from "./contract";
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
import { imessageMessaging } from "./imessage-chats";
import { messagesAppSend } from "./messages-app";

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
  macOnly: true,
  messageAt: (id) => readImessageAt(id),
  messaging: imessageMessaging(),
  missing: () => unreadable(DB, FULL_DISK),
  name: "imessage",
  newest: newestImessage,
  pictures: () => [...readSharedPictures(), ...readImessageChatPictures()],
  reach: { handles: (d) => [...d.phone, ...d.cardPhones], order: 2 },
  read: readImessage,
  send: messagesAppSend(),
  silentAfter: 24 * HOUR,
};
