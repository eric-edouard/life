import { Database } from "bun:sqlite";
import { expect, onTestFinished, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SourceName } from "../../core/names";
import { readAppleHealth } from "../../sources/apple-health";
import {
  openBridged,
  openGmail,
  openNotes,
  openPhone,
  openScreen,
  openWhatsapp,
} from "../../sources/archive-store";
import {
  incomingArchived,
  matrixArchive,
  openArchive,
} from "../../sources/archived";
import {
  readBridged,
  readEndedBridgedCalls,
} from "../../sources/bridged-reads";
import { readGithub } from "../../sources/github";
import { readGmail, readGmailSentTo } from "../../sources/gmail-archive";
import { incomingImessage, readImessage } from "../../sources/imessage";
// biome-ignore lint/performance/noNamespaceImport: Gmail's own-address read is stubbed, never the owner's Mail store.
import * as mail from "../../sources/mail";
import { NETWORKS, type Network } from "../../sources/networks";
import { readAppleNotes } from "../../sources/notes";
import {
  readEndedPhoneCalls,
  readPhone,
  readPhoneCallsWith,
} from "../../sources/phone";
import { readPhotos } from "../../sources/photos";
import { readScreen } from "../../sources/screen";
import { readEndedWhatsappCalls, readWhatsapp } from "../../sources/whatsapp";
import { lineHomeserver } from "../../test-data/matrix-homeserver-fixture";
import {
  explainedOf,
  queryProblemsOf,
} from "../../test-data/query-plan-fixture";
import {
  IMESSAGE_STORE_SCHEMA,
  MAIL_STORE_SCHEMA,
  PHOTOS_STORE_SCHEMA,
} from "../../test-data/store-fixtures";
import { SOURCES } from "./sources";

const SINCE = new Date("2026-12-01T00:00:00Z");
const BEFORE = new Date("2026-12-02T00:00:00Z");
const METHODS = [
  "read",
  "readEnded",
  "callsWith",
  "incoming",
  "readSentTo",
] as const;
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
const BASELINE: Record<string, Record<string, number>> = {
  "apple-health.read": {},
  "github.read": {
    "github.read: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "gmail.incoming": {
    "gmail.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "gmail.read": {},
  "gmail.readSentTo": {},
  "imessage.incoming": {},
  "imessage.read": {
    "imessage.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "imessage.read: SCAN m": 1,
  },
  "instagram.incoming": {
    "instagram.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "instagram.read": {
    "instagram.read: CORRELATED SCALAR SUBQUERY 6": 1,
  },
  "instagram.readEnded": {},
  "line.incoming": {
    "line.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "line.read": {
    "line.read: CORRELATED SCALAR SUBQUERY 6": 1,
  },
  "line.readEnded": {},
  "linkedin.incoming": {
    "linkedin.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "linkedin.read": {
    "linkedin.read: CORRELATED SCALAR SUBQUERY 6": 1,
  },
  "mail.incoming": {
    "mail.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "mail.read": {
    "mail.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "mail.read: SCAN m": 2,
  },
  "mail.readSentTo": {
    "mail.readSentTo: CORRELATED SCALAR SUBQUERY 1": 1,
    "mail.readSentTo: SCAN m": 2,
  },
  "messenger.incoming": {
    "messenger.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "messenger.read": {
    "messenger.read: CORRELATED SCALAR SUBQUERY 6": 1,
  },
  "messenger.readEnded": {},
  "notes.read": {},
  "phone.callsWith": {},
  "phone.read": {},
  "phone.readEnded": {},
  "photos.read": {
    "photos.read: SCAN a": 1,
  },
  "screen.read": {},
  "telegram.incoming": {
    "telegram.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "telegram.read": {
    "telegram.read: CORRELATED SCALAR SUBQUERY 6": 1,
  },
  "telegram.readEnded": {},
  "whatsapp.incoming": {
    "whatsapp.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "whatsapp.read": {},
  "whatsapp.readEnded": {
    "whatsapp.readEnded: CORRELATED SCALAR SUBQUERY 6": 1,
    "whatsapp.readEnded: CORRELATED SCALAR SUBQUERY 9": 1,
    "whatsapp.readEnded: CORRELATED SCALAR SUBQUERY 11": 1,
    "whatsapp.readEnded: SCAN messages": 1,
    "whatsapp.readEnded: SCAN phone_calls USING COVERING INDEX sqlite_autoindex_phone_calls_1": 1,
    "whatsapp.readEnded: SCAN ZWACDCALLEVENT": 2,
  },
};

// Parameterized readers only. Calling SOURCES' closures would open the owner's stores.
test("architecture-query-plan-ratchet: every SQLite SOURCES read has a disposable-store plan fixture", () => {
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
  // Disposable stores apply the planned final-migration `(at)` indexes listed in
  // `docs/plans/2026-12-10-rebuild-data-changes.md` (live openers keep `main`'s DDL).
  const waDb = openWhatsapp(archive);
  waDb.run("create index if not exists messages_by_at on messages (at)");
  waDb.close();
  const callHistory = new Database(join(root, "CallHistory.sqlite"));
  callHistory.run(
    "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
  );
  callHistory.run("insert into ZWACDCALLEVENT values ('call', ?, 30)", [
    (SINCE.getTime() - Date.UTC(2001, 0, 1)) / 1000,
  ]);
  callHistory.close();
  const phoneDb = openPhone(archive);
  phoneDb.run("create index if not exists calls_by_at on calls (at)");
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
  const screenDb = openScreen(archive);
  screenDb.run("create index if not exists events_by_at on events (at)");
  screenDb.close();
  const notesDb = openNotes(archive);
  notesDb.run(
    "create index if not exists versions_by_at on versions (at); create index if not exists versions_by_seenAt on versions (seenAt)"
  );
  notesDb.close();
  const healthDb = new Database(join(root, "apple-health.sqlite"));
  healthDb.run(
    `create table measurements (
      id text primary key, seq integer not null unique, start_at text not null, end_at text not null, body text not null);
     create index measurements_start on measurements(start_at)`
  );
  healthDb.close();
  const githubDb = openArchive(archive, "github", matrixArchive(""));
  githubDb.run("create index if not exists messages_by_at on messages (at)");
  githubDb.close();
  const gmail = openGmail(archive);
  gmail.run(
    "drop index if exists messages_at; create index if not exists messages_by_at on messages (at)"
  );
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
    "github.read": () => {
      readGithub(SINCE, BEFORE, { archive, repos: ["owner/repo"] });
    },
    "gmail.incoming": () => {
      incomingArchived("gmail", "eventId", 1, archive);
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
    "imessage.read": () => {
      readImessage(SINCE, BEFORE, {
        names: new Map(),
        path: join(archive, "chat.db"),
      });
    },
    "mail.incoming": () => {
      mail.incomingMail(1, mailRoot);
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
      incomingArchived("whatsapp", "id", 1, archive);
    },
    "whatsapp.read": () => {
      readWhatsapp(SINCE, BEFORE, { archive, bridges: root, whatsapp: root });
    },
    "whatsapp.readEnded": () => {
      readEndedWhatsappCalls(SINCE, BEFORE, archive, root, root);
    },
  };
  const networks: readonly Network[] = NETWORKS;
  for (const network of networks.filter((n) => !n.readByItsApp)) {
    const bridgedDb = openBridged(network.name, archive);
    bridgedDb.run("create index if not exists messages_by_at on messages (at)");
    bridgedDb.close();
    runs[`${network.name}.read`] = () => {
      readBridged(network, SINCE, BEFORE, { archive, synapse: hs.synapse });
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
          (method) => typeof Reflect.get(s, method) === "function"
        ).map((method) => `${s.name}.${method}`)
      )
      .toSorted();
    expect(Object.keys(runs).toSorted()).toEqual(expected);
    const problems: typeof BASELINE = {};
    for (const [name, run] of Object.entries(runs)) {
      const queries = explainedOf(run, name);
      expect(queries.length, name).toBeGreaterThan(0);
      problems[name] = queryProblemsOf(queries, BIG_TABLES, {
        flagIndexScans: true,
      });
    }
    expect(problems).toEqual(BASELINE);
  } finally {
    noAddresses.mockRestore();
  }
});
