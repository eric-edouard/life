import { Database } from "bun:sqlite";
import { expect, onTestFinished, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SourceName } from "../core/names";
import {
  incomingArchived,
  matrixArchive,
  openArchive,
} from "../sources/archived";
import {
  openBridged,
  readBridged,
  readEndedBridgedCalls,
} from "../sources/bridged";
import { readGmail, readGmailSentTo } from "../sources/gmail-archive";
import { incomingImessage, readImessage } from "../sources/imessage";
// biome-ignore lint/performance/noNamespaceImport: Gmail's own-address read is stubbed, never the owner's Mail store.
import * as mail from "../sources/mail";
import { NETWORKS, type Network } from "../sources/networks";
import { openNotes, readAppleNotes } from "../sources/notes";
import {
  openPhone,
  readEndedPhoneCalls,
  readPhone,
  readPhoneCallsWith,
} from "../sources/phone";
import { readPhotos } from "../sources/photos";
import { openScreen, readScreen } from "../sources/screen";
import {
  openWhatsapp,
  readEndedWhatsappCalls,
  readWhatsapp,
} from "../sources/whatsapp";
import { lineHomeserver } from "../test-data/matrix-homeserver-fixture";
import { explainedOf, queryProblemsOf } from "../test-data/query-plan-fixture";
import {
  IMESSAGE_STORE_SCHEMA,
  MAIL_STORE_SCHEMA,
  PHOTOS_STORE_SCHEMA,
} from "../test-data/store-fixtures";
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
  "ZASSET",
  "phone_calls",
  "ZWACDCALLEVENT",
];
// These sources read files/JSON/git rather than SQLite. Voice has no Descriptor reader (its feed is separate).
const NON_SQLITE: SourceName[] = [
  "agent",
  "apple-health",
  "chatgpt",
  "claude",
  "git",
  "github",
  "told-life",
  "voice",
];
const BASELINE: Record<string, Record<string, number>> = {
  "gmail.incoming": {
    "gmail.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "gmail.read": {
    "gmail.read: SCAN messages": 1,
  },
  "gmail.readSentTo": {
    "gmail.readSentTo: SCAN messages": 1,
  },
  "imessage.incoming": {},
  "imessage.read": {
    "imessage.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "imessage.read: SCAN m": 1,
  },
  "instagram.incoming": {
    "instagram.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "instagram.read": {
    "instagram.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "instagram.read: CORRELATED SCALAR SUBQUERY 2": 1,
    "instagram.read: CORRELATED SCALAR SUBQUERY 3": 1,
    "instagram.read: CORRELATED SCALAR SUBQUERY 5": 1,
    "instagram.read: CORRELATED SCALAR SUBQUERY 9": 1,
    "instagram.read: SCAN m": 1,
  },
  "instagram.readEnded": {
    "instagram.readEnded: SCAN messages": 1,
  },
  "line.incoming": {
    "line.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "line.read": {
    "line.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "line.read: CORRELATED SCALAR SUBQUERY 2": 1,
    "line.read: CORRELATED SCALAR SUBQUERY 3": 1,
    "line.read: CORRELATED SCALAR SUBQUERY 5": 1,
    "line.read: CORRELATED SCALAR SUBQUERY 9": 1,
    "line.read: SCAN m": 1,
  },
  "line.readEnded": {
    "line.readEnded: SCAN messages": 1,
  },
  "linkedin.incoming": {
    "linkedin.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "linkedin.read": {
    "linkedin.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "linkedin.read: CORRELATED SCALAR SUBQUERY 2": 1,
    "linkedin.read: CORRELATED SCALAR SUBQUERY 3": 1,
    "linkedin.read: CORRELATED SCALAR SUBQUERY 5": 1,
    "linkedin.read: CORRELATED SCALAR SUBQUERY 9": 1,
    "linkedin.read: SCAN m": 1,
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
    "messenger.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "messenger.read: CORRELATED SCALAR SUBQUERY 2": 1,
    "messenger.read: CORRELATED SCALAR SUBQUERY 3": 1,
    "messenger.read: CORRELATED SCALAR SUBQUERY 5": 1,
    "messenger.read: CORRELATED SCALAR SUBQUERY 9": 1,
    "messenger.read: SCAN m": 1,
  },
  "messenger.readEnded": {
    "messenger.readEnded: SCAN messages": 1,
  },
  "notes.read": {
    "notes.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "notes.read: CORRELATED SCALAR SUBQUERY 2": 1,
    "notes.read: SCAN v": 1,
  },
  "phone.callsWith": {
    "phone.callsWith: CORRELATED SCALAR SUBQUERY 2": 1,
    "phone.callsWith: SCAN calls": 1,
  },
  "phone.read": {
    "phone.read: CORRELATED SCALAR SUBQUERY 2": 1,
    "phone.read: SCAN calls": 1,
  },
  "phone.readEnded": {
    "phone.readEnded: CORRELATED SCALAR SUBQUERY 2": 1,
    "phone.readEnded: SCAN calls": 1,
  },
  "photos.read": {
    "photos.read: SCAN a": 1,
  },
  "screen.read": {
    "screen.read: SCAN events": 1,
  },
  "telegram.incoming": {
    "telegram.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "telegram.read": {
    "telegram.read: CORRELATED SCALAR SUBQUERY 1": 1,
    "telegram.read: CORRELATED SCALAR SUBQUERY 2": 1,
    "telegram.read: CORRELATED SCALAR SUBQUERY 3": 1,
    "telegram.read: CORRELATED SCALAR SUBQUERY 5": 1,
    "telegram.read: CORRELATED SCALAR SUBQUERY 9": 1,
    "telegram.read: SCAN m": 1,
  },
  "whatsapp.incoming": {
    "whatsapp.incoming: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  "whatsapp.read": {},
  "whatsapp.readEnded": {
    "whatsapp.readEnded: CORRELATED SCALAR SUBQUERY 6": 1,
    "whatsapp.readEnded: CORRELATED SCALAR SUBQUERY 9": 1,
    "whatsapp.readEnded: CORRELATED SCALAR SUBQUERY 11": 1,
    "whatsapp.readEnded: SCAN messages": 1,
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
  openWhatsapp(archive).close();
  const callHistory = new Database(join(root, "CallHistory.sqlite"));
  callHistory.run(
    "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
  );
  callHistory.run("insert into ZWACDCALLEVENT values ('call', ?, 30)", [
    (SINCE.getTime() - Date.UTC(2001, 0, 1)) / 1000,
  ]);
  callHistory.close();
  openPhone(archive).close();
  openScreen(archive).close();
  openNotes(archive).close();
  const gmail = openArchive(
    archive,
    "gmail",
    `${matrixArchive("account text not null, bulk integer not null default 0, recipients text,")}; create table cursors (account text primary key, page text, done integer not null)`
  );
  gmail.run("insert into cursors values ('owner@example.com', null, 1)");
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
    openBridged(network.name, archive).close();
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
      const expectedCount = QUERY_COUNTS[name];
      if (expectedCount === undefined) {
        throw new Error(`No query count for ${name}`);
      }
      expect(queries.length, name).toBe(expectedCount);
      problems[name] = queryProblemsOf(queries, BIG_TABLES);
    }
    expect(problems).toEqual(BASELINE);
  } finally {
    noAddresses.mockRestore();
  }
});

const QUERY_COUNTS: Record<string, number> = {
  "gmail.incoming": 2,
  "gmail.read": 1,
  "gmail.readSentTo": 1,
  "imessage.incoming": 2,
  "imessage.read": 1,
  "instagram.incoming": 2,
  "instagram.read": 2,
  "instagram.readEnded": 1,
  "line.incoming": 2,
  "line.read": 2,
  "line.readEnded": 1,
  "linkedin.incoming": 2,
  "linkedin.read": 2,
  "mail.incoming": 2,
  "mail.read": 4,
  "mail.readSentTo": 4,
  "messenger.incoming": 2,
  "messenger.read": 2,
  "messenger.readEnded": 1,
  "notes.read": 1,
  "phone.callsWith": 1,
  "phone.read": 1,
  "phone.readEnded": 1,
  "photos.read": 3,
  "screen.read": 1,
  "telegram.incoming": 2,
  "telegram.read": 2,
  "whatsapp.incoming": 2,
  "whatsapp.read": 2,
  "whatsapp.readEnded": 3,
};
