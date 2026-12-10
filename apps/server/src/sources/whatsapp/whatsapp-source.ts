import { clock, HOUR } from "../../core/clock";
import { ARCHIVE, incomingArchived } from "../archive/archived";
import { matrixSend } from "../matrix/matrix-send";
import type { Descriptor } from "../shared/contract";
import { networkNamed } from "../shared/networks";
import {
  isWhatsappGroup,
  newestWhatsapp,
  readEndedWhatsappCalls,
  readWhatsapp,
  readWhatsappMessageAt,
  readWhatsappPushName,
} from "./whatsapp";
import {
  whatsappEventOf,
  whatsappGhostOf,
  whatsappHandleOf,
  whatsappIdOf,
  whatsappLinkOf,
  whatsappRoomOf,
} from "./whatsapp-bridge";
import { whatsappMessaging } from "./whatsapp-chats";
import { copyWhatsapp } from "./whatsapp-copy";
import { importWhatsappExports, whatsappExportDoor } from "./whatsapp-export";
import {
  phoneOf,
  readWhatsappLidPhones,
  whatsappChatKeysOf,
} from "./whatsapp-lids";
import { readWhatsappPictures } from "./whatsapp-pictures";

// WhatsApp as a source: read from the archive's copy of its app store, sent through its bridge.

const network = networkNamed("whatsapp");

/** The export copies this process tried, kept to those still on disk (`importWhatsappExports`). */
const drainedExports = new Set<string>();

export const whatsappSource: Descriptor = {
  appOpenUrl: network.appOpenUrl,
  bridge: network,
  capturesOnItsOwn: true,
  chatLinkOf: whatsappLinkOf,
  // A 1:1 on a phone JID opens its thread; an `@lid` or a group, the app (a group's link is an invite).
  chatOpenOf: ({ chat }) => {
    const phone = phoneOf(chat);
    return phone ? `whatsapp://send?phone=${phone.slice(1)}` : undefined;
  },
  exports: {
    ...whatsappExportDoor,
    drainPending: (ctx) => importWhatsappExports(drainedExports, ctx),
  },
  group: isWhatsappGroup,
  handleAliases: () => readWhatsappLidPhones(),
  // A 1:1 chat's handle: its phone, else its `@lid` (read as its phone where the bridge knows it).
  handleOf: (key: string) => phoneOf(key) ?? whatsappHandleOf(key),
  incoming: (from?: number) => incomingArchived("whatsapp", "id", from),
  integration: network.integration,
  kind: "chat",
  label: "WhatsApp",
  macOnly: true,
  messageAt: readWhatsappMessageAt,
  messaging: whatsappMessaging(),
  name: "whatsapp",
  newest: newestWhatsapp,
  pictures: () => readWhatsappPictures(),
  reach: { handles: (d) => d.whatsapp, order: 1 },
  read: readWhatsapp,
  readEnded: (since, through) => readEndedWhatsappCalls(since, through),
  send: {
    ...matrixSend("whatsapp", {
      eventOf: whatsappEventOf,
      ghostOf: whatsappGhostOf,
      handleOf: whatsappHandleOf,
      idOf: whatsappIdOf,
      roomOf: whatsappRoomOf,
    }),
    keysOf: (chat: string) => whatsappChatKeysOf(chat),
    opensHint:
      "a new person's id as <digits>@s.whatsapp.net (a group it never saw can't be opened)",
  },
  shownNameOf: (handle: string) => readWhatsappPushName(handle),
  silentAfter: 24 * HOUR,
  store: {
    app: "WhatsApp",
    copies: "messages",
    copy: copyWhatsapp,
    copyFull: (folder) =>
      copyWhatsapp(folder, ARCHIVE, clock().getTime(), true),
    deleted: { media: "media" },
    fullStoreFile: "ChatStorage.sqlite",
  },
};
