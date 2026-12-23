import { HOUR } from "../../core/clock";
import { isThere } from "../../core/files";
import { archiveDb } from "../archive/archived";
import { matrixSend } from "../matrix/matrix-send";
import type { Descriptor } from "../shared/contract";
import { networkNamed } from "../shared/networks";
import { withoutForwardedLine } from "../shared/normalize";
import {
  isWhatsappGroup,
  newestWhatsapp,
  readWhatsapp,
  readWhatsappMessageAt,
  readWhatsappPushName,
} from "./whatsapp";
import { adoptWhatsappArchive, askedWhatsappLogin } from "./whatsapp-account";
import {
  incomingWhatsapp,
  isWhatsappBridgeWriting,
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

// WhatsApp as a source: its bridge for live messages, with a separate optional Desktop history import on a Mac.

const network = networkNamed("whatsapp");

/** The export copies this process tried, kept to those still on disk (`importWhatsappExports`). */
const drainedExports = new Set<string>();

// Both hosts read, send and copy through the bridge.
const bridgedWhatsappSource: Descriptor = {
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
  handleOf: (key: string) => phoneOf(key) ?? whatsappHandleOf(key),
  incoming: (from?: number) => incomingWhatsapp(from),
  integration: network.integration,
  kind: "chat",
  label: "WhatsApp",
  onMap: network.onMap,
  activity: { saved: "WhatsApp conversation" },
  messageAt: readWhatsappMessageAt,
  messaging: whatsappMessaging(),
  name: "whatsapp",
  // Linked with no message yet: the archive is made by the first one.
  newest: () =>
    isThere(archiveDb("whatsapp")) ? newestWhatsapp() : { at: null },
  pictures: () => readWhatsappPictures(),
  reach: { handles: (d) => d.whatsapp, order: 1 },
  read: readWhatsapp,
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
  shownTextOf: withoutForwardedLine,
  silentAfter: 24 * HOUR,
};

/** Windows: no Desktop history, and the old text-only link until the bridge writes the archive. */
export const windowsWhatsappSource: Descriptor = {
  ...bridgedWhatsappSource,
  linked: {
    adopt: (login) => adoptWhatsappArchive(login),
    append: (value, archive) => appendLinkedWhatsapp(value, archive),
    askedLogin: () => askedWhatsappLogin(),
    isReplaced: () => isWhatsappBridgeWriting(),
  },
  store: {
    captureIssue: () => readWhatsappCaptureIssue(),
    copies: "messages",
    copy: () =>
      copyWhatsappBridge(undefined, undefined, undefined, undefined, true),
    deleted: { media: "media" },
  },
};

export const whatsappSource: Descriptor = {
  ...bridgedWhatsappSource,
  macOnly: true,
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
