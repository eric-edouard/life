import { clock, HOUR } from "../../core/clock";
import { unreadable } from "../../core/file-access";
import { ARCHIVE, archiveDb, incomingArchived } from "../archive/archived";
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
import { appendLinkedWhatsapp } from "./whatsapp-linked";
import { readWhatsappPictures } from "./whatsapp-pictures";

// WhatsApp as a source: read from the archive's copy of its app store, sent through its bridge.

const network = networkNamed("whatsapp");

/** The export copies this process tried, kept to those still on disk (`importWhatsappExports`). */
const drainedExports = new Set<string>();

export const WAITING_FOR_WHATSAPP =
  "Waiting for the first copy of WhatsApp chats from this Mac.";

// Both hosts read the archive. Only the Mac has the app store, messaging and send bridge.
export const linkedWhatsappSource: Descriptor = {
  capturesOnItsOwn: true,
  exports: {
    ...whatsappExportDoor,
    drainPending: (ctx) => importWhatsappExports(drainedExports, ctx),
  },
  group: isWhatsappGroup,
  handleOf: (key: string) => phoneOf(key) ?? whatsappHandleOf(key),
  incoming: (from?: number) => incomingArchived("whatsapp", "id", from),
  kind: "chat",
  label: "WhatsApp",
  linked: {
    append: (value, archive) => appendLinkedWhatsapp(value, archive),
    keepExport: (path, ctx) =>
      whatsappExportDoor.keep(path, ctx, { requireMessages: true }),
  },
  messageAt: readWhatsappMessageAt,
  name: "whatsapp",
  newest: newestWhatsapp,
  read: readWhatsapp,
  silentAfter: 24 * HOUR,
  store: { copies: "messages", deleted: { media: "media" } },
};

export const whatsappSource: Descriptor = {
  ...linkedWhatsappSource,
  appOpenUrl: network.appOpenUrl,
  bridge: network,
  chatLinkOf: whatsappLinkOf,
  // A 1:1 on a phone JID opens its thread; an `@lid` or a group, the app (a group's link is an invite).
  chatOpenOf: ({ chat }) => {
    const phone = phoneOf(chat);
    return phone ? `whatsapp://send?phone=${phone.slice(1)}` : undefined;
  },
  handleAliases: () => readWhatsappLidPhones(),
  integration: network.integration,
  macOnly: true,
  messaging: whatsappMessaging(),
  missing: () =>
    unreadable(
      archiveDb("whatsapp"),
      "Life can’t read the WhatsApp archive.",
      WAITING_FOR_WHATSAPP
    ),
  pictures: () => readWhatsappPictures(),
  reach: { handles: (d) => d.whatsapp, order: 1 },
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
