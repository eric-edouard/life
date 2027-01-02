// Every registered source's reads, explained on disposable stores opened by the production openers (the archive's) or
// holding the app's own schema rows (Messages, Mail, Photos): no SCAN of a big table outside BASELINE, which only shrinks.
import { Database } from "bun:sqlite";
import { describe, expect, it, onTestFinished, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { writeJson } from "@life/server/src/core/files";
import type { SourceName } from "@life/server/src/core/source-name";
import { SOURCES } from "@life/server/src/memory/units/sources";
import {
  ARCHIVE_INDEXES,
  matrixArchive,
  openArchive,
  openBridged,
  openGmail,
  openNotes,
  openPhone,
  openScreen,
  openWhatsapp,
} from "@life/server/src/sources/archive/archive-store";
import {
  archiveCheckpointPath,
  archiveDb,
  archivedMessageId,
  incomingArchived,
  readArchivedHolding,
  readArchivedMessageAt,
} from "@life/server/src/sources/archive/archived";
import { bridgedMessaging } from "@life/server/src/sources/bridges/bridged-chats";
import { copyBridged } from "@life/server/src/sources/bridges/bridged-copy";
import {
  readBridged,
  readEndedBridgedCalls,
} from "@life/server/src/sources/bridges/bridged-reads";
import { readGithub } from "@life/server/src/sources/github/github";
import { readAppleHealth } from "@life/server/src/sources/health/apple-health";
import {
  incomingImessage,
  readImessage,
  readImessageAt,
  toAppleNs,
} from "@life/server/src/sources/imessage/imessage";
import { imessageMessaging } from "@life/server/src/sources/imessage/imessage-chats";
import {
  readGmail,
  readGmailSentTo,
} from "@life/server/src/sources/mail/gmail-archive";
import * as mail from "@life/server/src/sources/mail/mail";
import { readMailAt } from "@life/server/src/sources/mail/mail-lookup";
import { readAppleNotes } from "@life/server/src/sources/notes/notes";
import {
  readEndedPhoneCalls,
  readPhone,
  readPhoneCallAt,
  readPhoneCallsWith,
} from "@life/server/src/sources/phone/phone";
import { readPhotos } from "@life/server/src/sources/photos/photos";
import { readScreen } from "@life/server/src/sources/screen/screen";
import type { Descriptor } from "@life/server/src/sources/shared/contract";
import type { Network } from "@life/server/src/sources/shared/networks";
import {
  NETWORKS,
  networkNamed,
} from "@life/server/src/sources/shared/networks";
import { readWhatsapp } from "@life/server/src/sources/whatsapp/whatsapp";
import { incomingWhatsapp } from "@life/server/src/sources/whatsapp/whatsapp-bridge";
import { whatsappMessaging } from "@life/server/src/sources/whatsapp/whatsapp-chats";
import {
  ANA,
  lineHomeserver,
  ME,
  ROOM,
} from "@life/server/src/test-data/matrix-homeserver-fixture";
import {
  explainedOf,
  queryProblemsOf,
  queryReads,
} from "@life/server/src/test-data/query-plan-fixture";
import {
  IMESSAGE_STORE_SCHEMA,
  MAIL_STORE_SCHEMA,
  PHOTOS_STORE_SCHEMA,
} from "@life/server/src/test-data/store-fixtures";

import { testWorkspace } from "../shared/test-workspace";
import {
  METADATA_BASELINE,
  bridgedMetadataPlans,
  metadataRuns,
} from "./source-metadata-query-plans";

const SINCE = new Date("2026-12-01T00:00:00Z");
const BEFORE = new Date("2026-12-02T00:00:00Z");
type Code = (...args: never[]) => unknown;
/** Every Descriptor member that runs code (a function, or an object holding one), over each kind's branch. */
type CodeMembers<T> = T extends unknown
  ? {
      [K in keyof T]-?: NonNullable<T[K]> extends Code | object ? K : never;
    }[keyof T]
  : never;
/**
 * What each member of a source reads: `plan` runs below on a disposable store for every SQLite source holding it
 * (`messaging` runs in the Messaging tests), `no` names why it reads no SQLite store. A new member is a type error here
 * until classified.
 */
const READ_PATHS: Record<
  CodeMembers<Descriptor>,
  "plan" | "messaging" | `no: ${string}`
> = {
  activity: "no: the source's words in Activity",
  appearance: "no: pure, the source's phone appearance",
  backgroundSync: "no: Apple Health's upload sync, a writer",
  bridge: "no: the network's terms",
  callsWith: "plan",
  chatLinkOf: "no: pure, a link from a handle",
  chatOpenOf: "no: pure, a link from a chat",
  exports: "no: an import's export files",
  group: "no: pure, told by the chat id",
  handleAliases: "plan",
  handleOf: "no: pure, told by the chat key",
  holding: "plan",
  incoming: "plan",
  integration: "no: the source's terms",
  junkMail: "no: Mail's skipped-mailbox read, proved in the Mail tests",
  messageAt: "plan",
  messaging: "messaging",
  missing: "no: a permission or a file's presence",
  newest: "plan",
  ownAccounts: "plan",
  photos: "plan",
  pictures: "plan",
  isPortalGroup:
    "no: the bridge's own portals, read whole once its database moved",
  portalHandleOf:
    "no: the bridge's own portals, read whole once its database moved",
  proveAutomation: "no: Messages.app automation, on his tap",
  reach: "no: pure, handles from a directory entry",
  read: "plan",
  readConversation: "no: an import's export files",
  readEnded: "plan",
  readFileBytes: "no: a message's file bytes",
  readProblem: "no: the local voice configuration and file permissions",
  readSentTo: "plan",
  send: "no: a card's send, never a read",
  shownNameOf: "plan",
  shownTextOf: "no: pure, a message's words from its text",
  stints: "no: the screen read, planned as `read`",
  store: "no: the copier's app store, its reads in the copier tests",
  storeAbsent: "no: a local file's ENOENT check",
  sync: "no: plugin source refresh over JSON-RPC, never a SQLite store",
  zoneSamples: "plan",
};
const METHODS = Object.entries(READ_PATHS)
  .filter(([, mode]) => mode === "plan")
  .map(([key]) => key)
  .toSorted();
const BIG_TABLES = [
  "messages",
  "message",
  "versions",
  "calls",
  "events",
  "measurements",
  "ZASSET",
  "phone_calls",
  "ZWACDCALLEVENT",
];
// These sources read files/JSON/git rather than SQLite. Voice has no Descriptor reader (its feed is separate).
const NON_SQLITE: SourceName[] = [
  "agent",
  "chatgpt",
  "claude",
  "git",
  "told-life",
  "voice",
];
const BRIDGED: readonly Network[] = NETWORKS.filter(
  (n) => n.name !== "whatsapp"
);
/** What each bridged network's reads may cost: they share one reader, so one more network is no new row. */
const BRIDGED_BASELINE: Record<string, Record<string, number>> = {
  incoming: { "CORRELATED SCALAR SUBQUERY 1": 1 },
  messageAt: {},
  read: { "CORRELATED SCALAR SUBQUERY 6": 1 },
  readEnded: {},
};
const bridgedPlansOf = ({ callOf, name }: Network) =>
  Object.fromEntries(
    Object.entries(BRIDGED_BASELINE)
      .filter(([member]) => member !== "readEnded" || callOf !== undefined)
      .map(([member, plans]) => [
        `${name}.${member}`,
        Object.fromEntries(
          Object.entries(plans).map(([plan, times]) => [
            `${name}.${member}: ${plan}`,
            times,
          ])
        ),
      ])
  );
const BASELINE: Record<string, Record<string, number>> = {
  "apple-health.read": {},
  "github.messageAt": {},
  "github.read": {
    "github.read: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "gmail.incoming": {
    "gmail.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "gmail.messageAt": {},
  "gmail.read": {},
  "gmail.readSentTo": {},
  "imessage.incoming": {},
  "imessage.messageAt": {},
  "imessage.read": {
    "imessage.read: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "mail.incoming": {
    "mail.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "mail.messageAt": {},
  "mail.read": {
    "mail.read: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "mail.readSentTo": {
    "mail.readSentTo: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "notes.read": {},
  "phone.callsWith": {},
  "phone.read": {},
  "phone.readEnded": {},
  "photos.read": {},
  "screen.read": {},
  "whatsapp.incoming": {
    "whatsapp.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "whatsapp.messageAt": {},
  "whatsapp.read": {},
};

// Parameterized readers only. Calling SOURCES' closures would open the owner's stores.
test("architecture-query-plan-ratchet: every SQLite SOURCES read has a disposable-store plan fixture", async () => {
  const root = mkdtempSync(join(tmpdir(), "source-query-plans-"));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const hs = lineHomeserver();
  onTestFinished(() => {
    hs.hs.close();
    rmSync(dirname(hs.synapse), { force: true, recursive: true });
  });
  const archive = join(root, "archive");
  mkdirSync(archive);
  const open = (name: string) => new Database(join(archive, name));
  const im = open("chat.db");
  im.run(IMESSAGE_STORE_SCHEMA);
  im.close();
  // Every archive store opens through its production opener: no index here that the opener doesn't make.
  openWhatsapp(archive).close();
  // Linked, so an arrival is read under the bridge's own rule, as on the owner's Mac.
  writeJson(archiveCheckpointPath("whatsapp-bridge", archive), {
    baseline: 0,
    linkedAt: SINCE.getTime(),
    login: "1",
  });
  const callHistory = new Database(join(root, "CallHistory.sqlite"));
  callHistory.run(
    "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
  );
  callHistory.run("insert into ZWACDCALLEVENT values ('call', ?, 30)", [
    (SINCE.getTime() - Date.UTC(2001, 0, 1)) / 1000,
  ]);
  callHistory.close();
  const phoneDb = openPhone(archive);
  phoneDb.run(
    "insert into calls (id, at, payload, seenAt) values ('c1', ?, ?, ?)",
    [
      SINCE.toISOString(),
      JSON.stringify({
        address: "+33000000000",
        answered: 1,
        at: (SINCE.getTime() - Date.UTC(2001, 0, 1)) / 1000,
        duration: 30,
        fromMe: 1,
        id: "c1",
        participants: ["+33000000000"],
        provider: "com.apple.Telephony",
        type: 1,
      }),
      SINCE.toISOString(),
    ]
  );
  phoneDb.close();
  openScreen(archive).close();
  openNotes(archive).close();
  const healthDb = new Database(join(root, "apple-health.sqlite"));
  healthDb.run(
    `create table measurements (
      id text primary key, seq integer not null unique, start_at text not null, end_at text not null, body text not null);
     create index measurements_start on measurements(start_at)`
  );
  healthDb.close();
  // GitHub's store is no longer copied: only the final migration reaches it, with the same list.
  openArchive(
    archive,
    "github",
    `${matrixArchive("")}; ${ARCHIVE_INDEXES.bridged}`
  ).close();
  const gmail = openGmail(archive);
  gmail.run("insert into cursors values ('owner@example.com', null, 1)");
  gmail.run(
    `insert into messages (id, eventId, chat, chatName, account, bulk, recipients, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values (1, 'g1', 'th1', 'Subj', 'owner@example.com', 0, 'other@example.com', 'owner@example.com', 'Owner', 1, ?, 'text', 'hi', 0, ?)`,
    [SINCE.toISOString(), SINCE.toISOString()]
  );
  gmail.close();
  const mailRoot = join(root, "mail");
  mkdirSync(join(mailRoot, "MailData"), { recursive: true });
  const mailDb = new Database(join(mailRoot, "MailData", "Envelope Index"));
  mailDb.run(MAIL_STORE_SCHEMA);
  mailDb.close();
  const photosRoot = join(root, "photos");
  mkdirSync(join(photosRoot, "database"), { recursive: true });
  const photos = new Database(join(photosRoot, "Photos.sqlite"), {
    create: true,
  });
  photos.run(PHOTOS_STORE_SCHEMA);
  photos.close();
  const noAddresses = spyOn(mail, "readOwnMailAddresses").mockReturnValue([]);
  const runs: Record<string, () => void> = {
    "apple-health.read": () => {
      readAppleHealth(SINCE, BEFORE, { dir: root });
    },
    "github.messageAt": () => {
      readArchivedMessageAt(
        "github",
        archivedMessageId("github", "c", 1),
        archive
      );
    },
    "github.read": () => {
      readGithub(SINCE, BEFORE, { archive, repos: ["owner/repo"] });
    },
    "gmail.incoming": () => {
      incomingArchived("gmail", "eventId", 1, archive);
    },
    "gmail.messageAt": () => {
      readArchivedMessageAt(
        "gmail",
        archivedMessageId("gmail", "th1", "g1"),
        archive
      );
    },
    "gmail.read": () => {
      readGmail(SINCE, BEFORE, { archive });
    },
    "gmail.readSentTo": () => {
      readGmailSentTo(["other@example.com"], SINCE, archive);
    },
    "imessage.incoming": () => {
      incomingImessage(1, join(archive, "chat.db"));
    },
    "imessage.messageAt": () => {
      readImessageAt("imessage:g1", join(archive, "chat.db"));
    },
    "imessage.read": () => {
      readImessage(SINCE, BEFORE, {
        names: new Map(),
        path: join(archive, "chat.db"),
      });
    },
    "mail.incoming": () => {
      mail.incomingMail(1, mailRoot);
    },
    "mail.messageAt": () => {
      readMailAt("mail:one@example.com", mailRoot);
    },
    "mail.read": () => {
      mail.readMail(SINCE, BEFORE, {
        accountsDb: join(root, "missing"),
        root: mailRoot,
      });
    },
    "mail.readSentTo": () => {
      mail.readMailSentTo(
        ["other@example.com"],
        SINCE,
        mailRoot,
        join(root, "missing")
      );
    },
    "notes.read": () => {
      readAppleNotes(SINCE, BEFORE, { archive });
    },
    "phone.callsWith": () => {
      readPhoneCallsWith(["+33000000000"], SINCE, BEFORE, {
        contacts: new Map(),
        dir: archive,
      });
    },
    "phone.messageAt": () => {
      readPhoneCallAt("phone:+33000000000/c1", archive);
    },
    "phone.read": () => {
      readPhone(SINCE, BEFORE, { contacts: new Map(), dir: archive });
    },
    "phone.readEnded": () => {
      readEndedPhoneCalls(SINCE, BEFORE, archive, new Map());
    },
    "photos.read": () => {
      readPhotos(SINCE, BEFORE, {
        contacts: [],
        descriptions: join(root, "missing.sqlite"),
        library: photosRoot,
      });
    },
    "screen.read": () => {
      readScreen(SINCE, BEFORE, { biome: root, dir: archive });
    },
    "whatsapp.incoming": () => {
      incomingWhatsapp(1, archive);
    },
    "whatsapp.messageAt": () => {
      readArchivedMessageAt(
        "whatsapp",
        archivedMessageId("whatsapp", "c", "S1"),
        archive
      );
    },
    "whatsapp.read": () => {
      readWhatsapp(SINCE, BEFORE, { archive, bridges: root, whatsapp: root });
    },
  };
  const networks: readonly Network[] = NETWORKS;
  for (const network of BRIDGED) {
    openBridged(network.name, archive).close();
    runs[`${network.name}.read`] = () => {
      readBridged(network, SINCE, BEFORE, { archive, synapse: hs.synapse });
    };
    runs[`${network.name}.messageAt`] = () => {
      readArchivedMessageAt(
        network.name,
        archivedMessageId(network.name, "!r", 1),
        archive
      );
    };
    runs[`${network.name}.incoming`] = () => {
      incomingArchived(network.name, "eventId", 1, archive);
    };
    if (network.callOf) {
      runs[`${network.name}.readEnded`] = () => {
        readEndedBridgedCalls(network, SINCE, BEFORE, archive, hs.synapse);
      };
    }
  }
  try {
    expect(
      SOURCES.filter((s) => NON_SQLITE.includes(s.name))
        .map((s) => s.name)
        .toSorted()
    ).toEqual(NON_SQLITE.toSorted());
    const expected = SOURCES.filter((s) => !NON_SQLITE.includes(s.name))
      .flatMap((s) =>
        METHODS.filter(
          (method) =>
            typeof Reflect.get(s, method) === "function" ||
            (method === "photos" && s.photos !== undefined)
        ).map((method) => `${s.name}.${method}`)
      )
      .toSorted();
    Object.assign(
      runs,
      await metadataRuns({
        root,
        archive,
        mailRoot,
        photosRoot,
        since: SINCE,
        before: BEFORE,
      })
    );
    for (const source of SOURCES) {
      const table = source.store?.copies;
      if (table !== undefined && table !== "") {
        runs[`${source.name}.holding`] = (): void => {
          readArchivedHolding(source.name, table, archive);
        };
      }
    }
    expect(Object.keys(runs).toSorted()).toEqual(expected);
    // Messaging's reads run in the tests below: iMessage's, WhatsApp's, and every bridged network's through LINE's.
    expect(
      SOURCES.filter((s) => s.messaging)
        .map((s): string => s.name)
        .toSorted()
    ).toEqual(["imessage", ...networks.map((n) => n.name)].toSorted());
    const problems: typeof BASELINE = {};
    for (const [name, run] of Object.entries(runs)) {
      const queries = explainedOf(run, name);
      expect(queries.length, name).toBeGreaterThan(0);
      problems[name] = queryProblemsOf(queries, BIG_TABLES, {
        flagIndexScans: true,
      });
    }
    expect(problems).toStrictEqual({
      ...Object.fromEntries(Object.keys(runs).map((name) => [name, {}])),
      ...Object.fromEntries(
        BRIDGED.flatMap((n) => Object.entries(bridgedPlansOf(n)))
      ),
      ...BASELINE,
      ...bridgedMetadataPlans(),
      ...METADATA_BASELINE,
    });
  } finally {
    noAddresses.mockRestore();
  }
});

// Every query Messaging's readers send to the archive's message tables uses an index: a chat's page, its list row and
// what changed must stay a seek at ten years of messages, never a scan. Each reader runs on a small made-up store while
// every statement it prepares is explained; a SCAN of a message table (by name or alias) with no index fails.

const MESSAGING_TABLES = [
  "messages",
  "message",
  "reactions",
  "stickers",
  "message_details",
];

const MESSAGING_BASELINE: Record<
  "bridged" | "imessage" | "whatsapp",
  Record<string, number>
> = {
  bridged: {
    "chatList: CORRELATED SCALAR SUBQUERY 1": 2,
    "chatList: CORRELATED SCALAR SUBQUERY 2": 4,
    "chatList: CORRELATED SCALAR SUBQUERY 3": 1,
    "chatList: CORRELATED SCALAR SUBQUERY 5": 1,
    "chatList: CORRELATED SCALAR SUBQUERY 8": 1,
    "chatList: SCAN messages USING COVERING INDEX messages_by_chat_at": 1,
    "chatList: SCAN stickers USING COVERING INDEX stickers_by_chat_at": 1,
    "page.after: CORRELATED SCALAR SUBQUERY 1": 2,
    "page.after: CORRELATED SCALAR SUBQUERY 2": 2,
    "page.after: CORRELATED SCALAR SUBQUERY 3": 1,
    "page.after: CORRELATED SCALAR SUBQUERY 5": 1,
    "page.after: CORRELATED SCALAR SUBQUERY 8": 1,
    "page.around: CORRELATED SCALAR SUBQUERY 1": 4,
    "page.around: CORRELATED SCALAR SUBQUERY 2": 4,
    "page.around: CORRELATED SCALAR SUBQUERY 3": 2,
    "page.around: CORRELATED SCALAR SUBQUERY 5": 2,
    "page.around: CORRELATED SCALAR SUBQUERY 8": 2,
    "page.before: CORRELATED SCALAR SUBQUERY 1": 2,
    "page.before: CORRELATED SCALAR SUBQUERY 2": 2,
    "page.before: CORRELATED SCALAR SUBQUERY 3": 1,
    "page.before: CORRELATED SCALAR SUBQUERY 5": 1,
    "page.before: CORRELATED SCALAR SUBQUERY 8": 1,
    "page.newest: CORRELATED SCALAR SUBQUERY 1": 2,
    "page.newest: CORRELATED SCALAR SUBQUERY 2": 2,
    "page.newest: CORRELATED SCALAR SUBQUERY 3": 1,
    "page.newest: CORRELATED SCALAR SUBQUERY 5": 1,
    "page.newest: CORRELATED SCALAR SUBQUERY 8": 1,
    "readThrough: CORRELATED SCALAR SUBQUERY 2": 1,
  },
  imessage: {
    "chatList: CORRELATED SCALAR SUBQUERY 1": 1,
    "page.after: CORRELATED SCALAR SUBQUERY 1": 1,
    "page.around: CORRELATED SCALAR SUBQUERY 1": 2,
    "page.before: CORRELATED SCALAR SUBQUERY 1": 1,
    "page.newest: CORRELATED SCALAR SUBQUERY 1": 1,
    "versions: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  whatsapp: {},
};
function expectIndexed(
  name: keyof typeof MESSAGING_BASELINE,
  run: (read: ReturnType<typeof queryReads>["read"]) => void
) {
  const reader = queryReads();
  run((label, fn) => reader.read(label, fn));
  expect(
    queryProblemsOf(reader.queries, MESSAGING_TABLES, { flagIndexScans: true })
  ).toEqual(MESSAGING_BASELINE[name]);
}

test("bridged reads: the list, a page each way, a message's versions, read through, changed and a message's instant seek by index", () => {
  const hs = lineHomeserver();
  onTestFinished(() => {
    hs.hs.close();
    rmSync(dirname(hs.synapse), { force: true, recursive: true });
  });
  const archive = mkdtempSync(join(tmpdir(), "plans-archive-"));
  onTestFinished(() => rmSync(archive, { force: true, recursive: true }));
  const text = (body: string, sender = ANA) =>
    hs.event("m.room.message", sender, { body, msgtype: "m.text" });
  const hi = text("hi");
  hs.event("m.reaction", ME, {
    "m.relates_to": { event_id: hi, key: "👍", rel_type: "m.annotation" },
  });
  hs.event("m.room.message", ANA, {
    body: "* hey",
    "m.new_content": { body: "hey", msgtype: "m.text" },
    "m.relates_to": { event_id: hi, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  hs.event("m.sticker", ANA, {
    body: "😺",
    info: { mimetype: "image/webp" },
    url: "mxc://life.local/s",
  });
  text("you there?", ME);
  copyBridged("line", archive, BEFORE.getTime(), hs.synapse);
  const reads = bridgedMessaging(networkNamed("line"), {
    archive,
    synapse: hs.synapse,
  });
  expectIndexed("bridged", (read) => {
    const [newest] = read("page.newest", () => reads.page(ROOM, {}, 2));
    if (!newest) {
      throw new Error("expected newest bridged message");
    }
    const cursor = { at: newest.at, id: newest.id };
    read("page.before", () => reads.page(ROOM, { before: cursor }, 2));
    read("page.after", () => reads.page(ROOM, { after: cursor }, 2));
    read("page.around", () => reads.page(ROOM, { around: cursor.id }, 2));
    read("chatList", () => reads.chatList(new Date(0)));
    read("versions", () => reads.versions(ROOM, cursor.id));
    read("readThrough", () => reads.readThrough([ROOM]));
    read("changed", () => reads.changed({}));
    expect(
      read("messageAt", () => readArchivedMessageAt("line", cursor.id, archive))
    ).toBeDefined();
  });
});

test("WhatsApp reads: the list, a page each way, versions, changed and a message's instant seek by index", () => {
  const dir = mkdtempSync(join(tmpdir(), "plans-wa-"));
  const archive = join(dir, "archive");
  const whatsapp = join(dir, "app");
  mkdirSync(whatsapp, { recursive: true });
  const db = openWhatsapp(archive);
  const chat = "33600000001@s.whatsapp.net";
  for (const [stanza, minutes, type] of [
    ["S1", 1, 0],
    ["S2", 2, 1],
    ["S3", 3, 0],
  ] as const) {
    const instant = new Date(Date.UTC(2026, 11, 1, 10, minutes)).toISOString();
    db.run(
      `insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
       values (?, ?, 'Ben', ?, '', 0, ?, ?, ?, '', ?)`,
      [stanza, chat, chat, instant, type, `m${minutes}`, instant]
    );
  }
  onTestFinished(() => {
    db.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const reads = whatsappMessaging({
    archive,
    bridges: join(dir, "bridges"),
    now: () => BEFORE.getTime(),
    whatsapp,
  });
  expectIndexed("whatsapp", (read) => {
    const [newest] = read("page.newest", () => reads.page(chat, {}, 2));
    if (!newest) {
      throw new Error("expected newest whatsapp message");
    }
    const cursor = { at: newest.at, id: newest.id };
    read("page.before", () => reads.page(chat, { before: cursor }, 2));
    read("page.after", () => reads.page(chat, { after: cursor }, 2));
    read("page.around", () => reads.page(chat, { around: cursor.id }, 2));
    read("chatList", () => reads.chatList(new Date(0)));
    read("versions", () => reads.versions(chat, cursor.id));
    read("changed", () => reads.changed({}));
    expect(
      read("messageAt", () =>
        readArchivedMessageAt("whatsapp", cursor.id, archive)
      )
    ).toBeDefined();
  });
});

test("capture-windowed-query-plans: iMessage messaging reads explain all queries under flagIndexScans", () => {
  const dir = mkdtempSync(join(tmpdir(), "plans-im-"));
  const path = join(dir, "chat.db");
  const db = new Database(path);
  db.run(IMESSAGE_STORE_SCHEMA);
  const chat = "+33600000001";
  db.run("insert into handle (ROWID, id) values (1, ?)", [chat]);
  db.run(
    "insert into chat (ROWID, chat_identifier, display_name) values (1, ?, 'Ben')",
    [chat]
  );
  for (const [rowid, guid, minutes] of [
    [1, "g1", 1],
    [2, "g2", 2],
    [3, "g3", 3],
  ] as const) {
    const date = toAppleNs(new Date(Date.UTC(2026, 11, 1, 10, minutes)));
    db.run(
      `insert into message (ROWID, guid, text, handle_id, is_from_me, date, item_type, associated_message_type)
       values (?, ?, ?, 1, 0, ?, 0, 0)`,
      [rowid, guid, `m${minutes}`, date]
    );
    db.run(
      "insert into chat_message_join (chat_id, message_id, message_date) values (1, ?, ?)",
      [rowid, date]
    );
  }
  onTestFinished(() => {
    db.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const reads = imessageMessaging({
    now: () => Date.UTC(2026, 11, 1, 12, 0),
    path,
  });
  expectIndexed("imessage", (read) => {
    const [newest] = read("page.newest", () => reads.page(chat, {}, 2));
    expect(newest).toBeDefined();
    if (!newest) {
      throw new Error("expected newest imessage message");
    }
    const cursor = { at: newest.at, id: newest.id };
    read("page.before", () => reads.page(chat, { before: cursor }, 2));
    read("page.after", () => reads.page(chat, { after: cursor }, 2));
    read("page.around", () => reads.page(chat, { around: cursor.id }, 2));
    read("chatList", () => reads.chatList(new Date(0)));
    read("versions", () => reads.versions(chat, cursor.id));
    read("readThrough", () => reads.readThrough([chat]));
    read("changed", () => reads.changed({}));
  });
});

test("capture-archive-at-index-gate: an archive missing its (at) index is caught scanning messages", () => {
  const archive = mkdtempSync(join(tmpdir(), "plans-no-at-"));
  onTestFinished(() => rmSync(archive, { force: true, recursive: true }));
  openWhatsapp(archive).close();
  const db = new Database(archiveDb("whatsapp", archive));
  db.run("drop index messages_by_at");
  db.close();
  const queries = explainedOf(
    () =>
      readWhatsapp(SINCE, BEFORE, {
        archive,
        bridges: archive,
        whatsapp: archive,
      }),
    "whatsapp.read"
  );
  expect(
    Object.keys(queryProblemsOf(queries, BIG_TABLES, { flagIndexScans: true }))
  ).toContain("whatsapp.read: SCAN messages");
});

test("capture-read-paths-typed: a Descriptor member left out of READ_PATHS does not compile", () => {
  const { read: _read, ...withoutRead } = READ_PATHS;
  // @ts-expect-error `read` is a Descriptor member, so READ_PATHS must classify it
  const unclassified: typeof READ_PATHS = withoutRead;
  expect(unclassified).not.toHaveProperty("read");
});

describe("phone end query", () => {
  it("capture-phone-end-window: a recovery query must seek within a bounded time range", () => {
    using ws = testWorkspace();
    const root = ws.path;
    openPhone(root).close();
    const plans = explainedOf(() => {
      readEndedPhoneCalls(SINCE, BEFORE, root, new Map());
    });
    expect(
      plans.some((q) =>
        q.plan.some(
          (line) =>
            line.includes("calls_by_at") && line.includes("at>? AND at<?")
        )
      )
    ).toBe(true);
  });
});
