import { HOUR } from "../../core/clock";
import { FULL_DISK, unreadable } from "../../core/file-access";
import { incomingArchived, readArchivedMessageAt } from "../archive/archived";
import type { Descriptor } from "../shared/contract";
import {
  accountsGmailBackfilled,
  accountsGmailKnown,
  gmailMessageIds,
  isGmailFileRef,
  newestGmail,
  readGmail,
  readGmailFileBytes,
  readGmailSentTo,
  readSkippedGmail,
} from "./gmail-archive";
import { copyGmail, hasCopiedGmail } from "./gmail-copy";
import { gmailSend } from "./gmail-send";
import {
  incomingMail,
  newestMail,
  readMail,
  readMailAccountsOrNone,
  readMailHolding,
  readMailSentTo,
  readOwnMailAddresses,
  readSentMailDates,
} from "./mail";
import { eitherMailSend, mailAppSend } from "./mail-app-send";
import {
  isMailStoreAbsent,
  mailIndexFileOf,
  mailRoot,
  readMailAt,
  readSkippedMail,
} from "./mail-lookup";
import { emlxPart } from "./mail-mime";

// Mail's two sources: the Mail app's store, read in place, and Gmail, archived from its API. A Google address sends through Gmail, any other by the Mail app.

export const mailSource: Descriptor = {
  capturesOnItsOwn: true,
  chatLinkOf: (handle) =>
    handle.includes("@") ? `mailto:${handle}` : undefined,
  holding: readMailHolding,
  incoming: incomingMail,
  integration: {
    privacy:
      "Read on this computer from Mail's own store; what Life reads goes to the AI you chose, and turning the source off stops it.",
    requirements: [{ check: "full_disk_access", kind: "permission" }],
    value: {
      answer:
        "Ana asked on Monday whether it went out; you said it would that week.",
      ask: "What did Ana ask me about the invoice?",
    },
  },
  junkMail: {
    // A mail's stored message is already its id (`mail:<Message-ID>`).
    idOfMessage: (message) => message,
    readSkipped: (ids) => readSkippedMail(ids),
  },
  kind: "mail",
  label: "Mail",
  onMap: {
    about: "The accounts in Apple Mail.",
    group: 1,
    noun: "email",
    order: 2,
  },
  settingsLabel: "Apple Mail",
  activity: { saved: "Mail conversation" },
  macOnly: true,
  messageAt: (id) => readMailAt(id),
  missing: (): string | undefined => {
    if (isMailStoreAbsent()) {
      return "Open Mail once";
    }
    try {
      return unreadable(
        mailIndexFileOf(mailRoot()),
        FULL_DISK,
        "Open Mail once"
      );
    } catch {
      return FULL_DISK;
    }
  },
  name: "mail",
  newest: newestMail,
  storeAbsent: () => isMailStoreAbsent(),
  ownAccounts: () => ({
    accounts: readMailAccountsOrNone().map((a) => ({
      address: a.address,
      addresses: a.addresses,
    })),
    active: [],
    allOwnAddresses: readOwnMailAddresses(),
  }),
  reach: { handles: (d) => [...d.email, ...d.cardMails], order: 4 },
  read: (since, before) =>
    readMail(since, before, {
      gmailReads: accountsGmailBackfilled(),
      skipMessageIds: gmailMessageIds(since, before),
    }),
  readFileBytes: {
    read: ({ path, ref }) =>
      path?.endsWith(".emlx") === true ? emlxPart(path, ref) : undefined,
  },
  readSentTo: (addresses, since) => readMailSentTo(addresses, since),
  send: eitherMailSend(gmailSend(), mailAppSend()),
  silentAfter: 12 * HOUR,
  zoneSamples: (since, before) =>
    readSentMailDates(since, before).map((s) => ({
      date: s.date,
      kind: "mail" as const,
    })),
};

export const gmailSource: Descriptor = {
  capturesOnItsOwn: true,
  chatLinkOf: (handle) =>
    handle.includes("@") ? `mailto:${handle}` : undefined,
  googleAccount: true,
  incoming: (from?: number) => incomingArchived("gmail", "eventId", from),
  integration: {
    privacy:
      "Read from Gmail by this computer with your own Google sign-in; Google Contacts' names come with it; what Life reads goes to the AI you chose, and turning the source off stops both.",
    requirements: [{ kind: "sign_in", with: "google" }],
    value: {
      answer:
        "Ana wrote on Monday about the invoice; you said you would send it that week.",
      ask: "What did Ana write me about the invoice?",
    },
  },
  junkMail: {
    // A Gmail message's stored message is `gmail:<thread>/<Message-ID>`.
    idOfMessage: (message) => message,
    readSkipped: (ids) => readSkippedGmail(ids),
  },
  kind: "mail",
  label: "Gmail",
  onMap: {
    about: "Your Gmail accounts, sent and received.",
    group: 1,
    noun: "email",
    order: 1,
  },
  activity: { saved: "Gmail conversation" },
  messageAt: (id) => readArchivedMessageAt("gmail", id),
  name: "gmail",
  newest: newestGmail,
  ownAccounts: () => {
    const active = accountsGmailKnown();
    return {
      accounts: active.map((a) => ({ address: a, addresses: [a] })),
      active,
      allOwnAddresses: active,
    };
  },
  read: readGmail,
  readFileBytes: {
    canRead: ({ path, ref }) =>
      (path === undefined || path === "") && isGmailFileRef(ref),
    read: ({ path, ref }) =>
      (path === undefined || path === "") && isGmailFileRef(ref)
        ? readGmailFileBytes(ref)
        : undefined,
  },
  readSentTo: (addresses, since) => readGmailSentTo(addresses, since),
  send: gmailSend(),
  setupBy: "google",
  silentAfter: 12 * HOUR,
  store: {
    copies: "messages",
    copy: async () => ({ chatRows: 0, messages: await copyGmail() }),
    hasFirstCopy: () => hasCopiedGmail(),
  },
};
