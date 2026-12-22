import { HOUR } from "../../core/clock";
import { isThere } from "../../core/files";
import { archiveDb } from "../archive/archived";
import { matrixSend } from "../matrix/matrix-send";
import type { Descriptor } from "../shared/contract";
import { networkNamed } from "../shared/networks";
import {
  isWhatsappGroup,
  newestWhatsapp,
  readWhatsapp,
  readWhatsappMessageAt,
  readWhatsappPushName,
} from "./whatsapp";
import {
  incomingWhatsapp,
  readWhatsappCaptureIssue,
  whatsappEventOf,
  whatsappGhostOf,
  whatsappHandleOf,
  whatsappNewChatHandleOf,
  whatsappIdOf,
  whatsappLinkOf,
  whatsappRoomOf,
} from "./whatsapp-bridge";
import { copyWhatsappBridge } from "./whatsapp-bridge-copy";
import { whatsappMessaging } from "./whatsapp-chats";
import { importWhatsappExports, whatsappExportDoor } from "./whatsapp-export";
import {
  copyRequestedWhatsappHistory,
  whatsappHistory,
} from "./whatsapp-history";
import {
  phoneOf,
  readWhatsappLidPhones,
  whatsappChatKeysOf,
} from "./whatsapp-lids";
import { appendLinkedWhatsapp } from "./whatsapp-linked";
import { readWhatsappPictures } from "./whatsapp-pictures";

// WhatsApp as a source: linked for live messages, with a separate optional Desktop history import.

const network = networkNamed("whatsapp");

/** The export copies this process tried, kept to those still on disk (`importWhatsappExports`). */
const drainedExports = new Set<string>();

// Both hosts read the archive. Only the Mac has the app store, messaging and send bridge.
export const linkedWhatsappSource: Descriptor = {
  capturesOnItsOwn: true,
  exports: {
    ...whatsappExportDoor,
    drainPending: (ctx) => importWhatsappExports(drainedExports, ctx),
  },
  group: isWhatsappGroup,
  handleOf: (key: string) => phoneOf(key) ?? whatsappHandleOf(key),
  incoming: (from?: number) => incomingWhatsapp(from),
  integration: {
    ...network.integration,
    privacy:
      "Link WhatsApp once so Life can read new messages. What Life reads goes to the AI you chose.",
  },
  kind: "chat",
  label: "WhatsApp",
  linked: {
    append: (value, archive) => appendLinkedWhatsapp(value, archive),
    keepExport: (path, ctx) =>
      whatsappExportDoor.keep(path, ctx, { requireMessages: true }),
  },
  messageAt: readWhatsappMessageAt,
  name: "whatsapp",
  // Linked with no message yet: the archive is made by the first one.
  newest: () =>
    isThere(archiveDb("whatsapp")) ? newestWhatsapp() : { at: null },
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
  pictures: () => readWhatsappPictures(),
  reach: { handles: (d) => d.whatsapp, order: 1 },
  send: {
    ...matrixSend("whatsapp", {
      eventOf: whatsappEventOf,
      ghostOf: whatsappGhostOf,
      handleOf: whatsappNewChatHandleOf,
      idOf: whatsappIdOf,
      roomOf: whatsappRoomOf,
    }),
    keysOf: (chat: string) => whatsappChatKeysOf(chat),
    opensHint:
      "a new person's id as <digits>@s.whatsapp.net (a group it never saw can't be opened)",
  },
  shownNameOf: (handle: string) => readWhatsappPushName(handle),
  store: {
    captureIssue: () => readWhatsappCaptureIssue(),
    copies: "messages",
    copy: () => {
      const live = copyWhatsappBridge();
      // Historical rows refresh chats, never the incoming message trigger.
      return {
        messages: live.messages,
        chatRows: live.chatRows + copyRequestedWhatsappHistory(),
      };
    },
    deleted: { media: "media" },
    historyImport: (action) => whatsappHistory(action),
  },
};
