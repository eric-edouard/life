import { join } from "node:path";

import { clock, HOUR } from "../../core/clock";
import {
  hasFullDiskAccessFor,
  isFileAbsent,
  unreadable,
} from "../../core/file-access";
import { settings } from "../../core/settings";
import { ARCHIVE, archiveDb, incomingArchived } from "../archive/archived";
import { matrixSend } from "../matrix/matrix-send";
import type { Descriptor } from "../shared/contract";
import { networkNamed, WAITING_FOR_WHATSAPP } from "../shared/networks";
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
import { copyWhatsapp, isWhatsappFirstCopyInProgress } from "./whatsapp-copy";
import { importWhatsappExports, whatsappExportDoor } from "./whatsapp-export";
import {
  phoneOf,
  readWhatsappLidPhones,
  WHATSAPP,
  whatsappChatKeysOf,
} from "./whatsapp-lids";
import { appendLinkedWhatsapp } from "./whatsapp-linked";
import { readWhatsappPictures } from "./whatsapp-pictures";

// WhatsApp as a source: read from the archive's copy of its app store, sent through its bridge.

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

/** Whether the Mac WhatsApp Desktop chat store is absent (`ENOENT`), probed only when WhatsApp is enabled and Full Disk Access allows touching it. */
export function isWhatsappStoreAbsent(
  source = WHATSAPP,
  opts?: { enabled?: boolean; fullDiskAccess?: boolean }
): boolean {
  if (!(opts?.enabled ?? settings().sources.includes("whatsapp"))) {
    return false;
  }
  const file = join(source, "ChatStorage.sqlite");
  if (!(opts?.fullDiskAccess ?? hasFullDiskAccessFor(file))) {
    return false;
  }
  return isFileAbsent(file);
}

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
  isFirstCopyInProgress: () => isWhatsappFirstCopyInProgress(),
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
  storeAbsent: () => isWhatsappStoreAbsent(),
};
