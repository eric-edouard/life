import { Database } from "bun:sqlite";
import { describe, expect, test as it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAIL_STORE_SCHEMA } from "../../test-data/store-fixtures";
import {
  incomingMail,
  mailAccounts,
  readMail,
  readMailSentTo,
  readSentMailDates,
} from "./mail";
import { mailRoot } from "./mail-lookup";
import { emlxPart, ownWordsOf, parseEmlx } from "./mail-mime";

const emlx = (message: string) => {
  const bytes = Buffer.from(message.replaceAll("\n", "\r\n"), "utf8");
  return Buffer.concat([
    Buffer.from(`${bytes.length}\n`),
    bytes,
    Buffer.from('<?xml version="1.0"?><plist><dict/></plist>'),
  ]);
};

const ALTERNATIVE = `From: Ana <ana@example.com>
Subject: Devis
Content-Type: multipart/alternative; boundary="b1"

--b1
Content-Type: text/plain; charset="utf-8"
Content-Transfer-Encoding: quoted-printable

Bonjour, voici le devis pour la cuisine. Ca co=C3=BBte 1 200 =E2=82=AC, livr=
=C3=A9 lundi.
--b1
Content-Type: text/html; charset="utf-8"

<p>HTML version</p>
--b1--
`;

const HTML_ONLY = `Subject: Receipt
Content-Type: multipart/mixed; boundary=outer

--outer
Content-Type: multipart/alternative; boundary=inner

--inner
Content-Type: TEXT/PLAIN
Content-Transfer-Encoding: BASE64

--inner
Content-Type: TEXT/HTML; charset=utf-8
Content-Transfer-Encoding: BASE64

${Buffer.from("<html><head><style>p{color:red}</style></head><body><p>Paid&nbsp;&amp; done</p><p>Thanks</p></body></html>").toString("base64")}
--inner--
--outer
Content-Type: application/zip
Content-Disposition: attachment; filename=a.zip
Content-Transfer-Encoding: base64

UEsDBA==
--outer--
`;

// A PDF inside the .emlx, a photo whose name is RFC 2047-encoded that a partial .emlx left out (Mail keeps it in its
// Attachments folder), and two names RFC 2231 wrote: percent-encoded, and split in two.
const WITH_FILES = `Subject: Plans
Content-Type: multipart/mixed; boundary="m"

--m
Content-Type: text/plain; charset="utf-8"

Les plans.
--m
Content-Type: application/pdf; name="plan.pdf"
Content-Disposition: attachment; filename="plan.pdf"
Content-Transfer-Encoding: base64

JVBERi0=
--m
Content-Type: image/jpeg; name="=?UTF-8?Q?vue_=C3=A9t=C3=A9.jpg?="
Content-Disposition: inline; filename="=?UTF-8?Q?vue_=C3=A9t=C3=A9.jpg?="
Content-Transfer-Encoding: base64

--m
Content-Type: application/octet-stream
Content-Disposition: attachment; filename*=utf-8''R%C3%A9cap%20Commande.pdf

%PDF
--m
Content-Type: application/pdf
Content-Disposition: attachment; filename*0="Devis_cuisine_";
 filename*1="final.pdf"

%PDF
--m--
`;

describe("mail-draft-is-not-a-send", () => {
  it("requires Sent on a mailbox or label and excludes a labeled draft in All Mail", async () => {
    const root = await mkdtemp(join(tmpdir(), "mail-proof-"));
    try {
      await mkdir(join(root, "MailData"));
      using db = new Database(join(root, "MailData", "Envelope Index"));
      db.run(MAIL_STORE_SCHEMA);
      db.run(`insert into mailboxes values (1,'imap://acct/All%20Mail'), (2,'imap://acct/Sent'),
          (3,'imap://acct/Drafts'), (4,'imap://acct/Outbox');
        insert into addresses values (1,'me@mine.test',''), (2,'kit@example.test','');
        insert into messages (ROWID,global_message_id,sender,date_received,mailbox) values
          (1,1,1,101,1), (2,2,1,102,1), (3,3,1,103,1), (4,4,1,104,2), (5,5,1,105,4);
        insert into labels values (1,3), (1,2), (3,2);
        insert into recipients select ROWID,ROWID,2,0,0 from messages;`);
      const sent = readMailSentTo(
        ["kit@example.test"],
        new Date(0),
        root,
        join(root, "none")
      );
      expect(sent.map((m) => m.id)).toStrictEqual(["mail:3", "mail:4"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

it("nightly-report-by-email: the Apple Mail read leaves out Life's own report alone, with no body on disk", () => {
  const base = mkdtempSync(join(tmpdir(), "mail-report-"));
  const root = join(base, "V10");
  mkdirSync(join(root, "MailData"), { recursive: true });
  using db = new Database(join(root, "MailData", "Envelope Index"));
  db.run(MAIL_STORE_SCHEMA);
  const t = Date.parse("2026-12-28T05:32:00Z") / 1000;
  const report = "Life · Nightly report · 28 Dec 2026";
  db.run(`insert into mailboxes values (1, 'imap://acct/Sent')`);
  db.run(`insert into subjects values (1, '${report}'), (2, 'Life · ideas')`);
  db.run(
    "insert into addresses values (1, 'me@mine.test', ''), (2, 'kit@example.test', '')"
  );
  // The report, his reply to it, the same subject to someone else, and his own note, all in one thread.
  db.run(`insert into messages (ROWID, global_message_id, sender, subject_prefix, subject, date_received, mailbox, conversation_id)
    values (1, 1, 1, null, 1, ${t}, 1, 7), (2, 2, 1, 'Re: ', 1, ${t + 1}, 1, 7),
           (3, 3, 1, null, 1, ${t + 2}, 1, 7), (4, 4, 1, null, 2, ${t + 3}, 1, 7)`);
  db.run(
    "insert into recipients values (1, 1, 1, 0, 0), (2, 2, 1, 0, 0), (3, 3, 2, 0, 0), (4, 4, 1, 0, 0)"
  );
  const events = readMail(new Date("2026-12-28T00:00:00Z"), undefined, {
    accountsDb: join(base, "none.sqlite"),
    root,
  });
  expect(events.map((e) => e.id)).toEqual(["mail:2", "mail:3", "mail:4"]);
});

// Also: text/plain is preferred and quoted-printable decoded (Devis); an empty text/plain falls back to stripped base64 HTML.
it("readMail reads every account, dedupes, skips junk and drafts, and knows the owner", () => {
  const base = mkdtempSync(join(tmpdir(), "mail-"));
  const root = join(base, "V10");
  mkdirSync(join(root, "MailData"), { recursive: true });
  const db = new Database(join(root, "MailData", "Envelope Index"));
  db.run(MAIL_STORE_SCHEMA);
  // His reply goes to his other address only: a mail to himself.
  db.run("insert into recipients values (1, 1003, 3, 0, 0)");
  const acct = "AAAA-1111";
  db.run(`insert into mailboxes values (1, 'imap://${acct}/INBOX'),
            (2, 'imap://${acct}/%5BGmail%5D/Sent%20Mail'), (3, 'imap://${acct}/Junk'),
            (4, 'imap://${acct}/%5BGmail%5D/All%20Mail'), (5, 'imap://${acct}/%5BGmail%5D/Brouillons'),
            (6, 'imap://${acct}/Consent%20forms'), (7, 'imap://${acct}/Messages%20envoy%C3%A9s'),
            (8, 'imap://${acct}/%C3%80%20envoyer')`);
  db.run("insert into subjects values (1, 'Devis'), (2, 'Big prize')");
  db.run(
    `insert into addresses values (1, 'Ana@Example.com', 'Ana'), (2, 'Me@Mine.test', ''),
      (3, 'Me@Other.test', ''), (4, 'Bo@Example.com', 'Bo')`
  );
  db.run(
    "insert into message_global_data values (10, '<abc@example.com>', 1), (11, null, null), (14, '<files@example.com>', 3)"
  );
  const t = Date.parse("2026-10-09T08:00:00Z") / 1000;
  db.run(`insert into messages values
            (1001, 10, 1, null, 1, ${t}, 1, 0, 7, 0, null),
            (1002, 10, 1, null, 1, ${t}, 4, 0, 7, 0, null),
            (1003, 11, 2, 'Re: ', 1, ${t + 60}, 4, 0, 7, 0, 2),
            (1004, 12, 1, null, 2, ${t + 120}, 3, 0, 8, 0, null),
            (5, 13, 1, null, 1, ${t - 864_000}, 1, 0, 9, 0, null),
            (1006, 14, 1, null, 2, ${t + 180}, 1, 0, 10, 0, null),
            (1007, 15, 1, null, 2, ${t + 240}, 1, 0, 11, 0, null),
            (1008, 16, 2, null, 1, ${t + 300}, 5, 0, 12, 0, null),
            (1009, 16, 2, null, 1, ${t + 300}, 4, 0, 12, 0, null),
            (6, 17, 1, null, 1, ${t - 864_000}, 6, 0, 13, 0, null),
            (7, 18, 3, null, 1, ${t - 864_000}, 7, 0, 14, 0, null),
            (8, 19, 4, null, 1, ${t - 864_000}, 8, 0, 15, 0, null)`);
  db.run("insert into labels values (1003, 2)");
  db.close();
  const dir = join(root, acct, "INBOX.mbox", "STORE", "Data", "1", "Messages");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "1001.emlx"), emlx(ALTERNATIVE));
  const sentDir = join(
    root,
    acct,
    "[Gmail].mbox",
    "All Mail.mbox",
    "STORE",
    "Data",
    "1",
    "Messages"
  );
  mkdirSync(sentDir, { recursive: true });
  writeFileSync(
    join(sentDir, "1003.emlx"),
    emlx("Date: Fri, 9 Oct 2026 15:01:00 +0700\n\n")
  );

  writeFileSync(join(dir, "1006.emlx"), emlx(WITH_FILES));
  writeFileSync(join(dir, "1007.partial.emlx"), emlx(HTML_ONLY));
  const saved = join(dir, "..", "Attachments", "1006", "3");
  mkdirSync(saved, { recursive: true });
  writeFileSync(join(saved, "vue été.jpg"), "bytes");

  expect(mailRoot(base)).toBe(root);
  // A sent box by a whole word of its name, accented or not: "Consent forms" and "À envoyer" are not.
  expect(mailAccounts(root, join(base, "none.sqlite"))).toEqual([
    {
      address: "me@mine.test",
      addresses: ["me@mine.test", "me@other.test"],
      id: acct,
      name: acct,
    },
  ]);
  // Signed in with an address it never sends from (iCloud's Apple ID): known by the first it sends from.
  const signedIn = (username: string) => {
    const path = join(base, `${username}.sqlite`);
    const accounts = new Database(path);
    accounts.run(
      "create table ZACCOUNT (Z_PK integer primary key, ZIDENTIFIER text, ZACCOUNTDESCRIPTION text, ZUSERNAME text, ZPARENTACCOUNT integer)"
    );
    accounts.run("insert into ZACCOUNT values (1, ?, 'Mine', ?, null)", [
      acct,
      username,
    ]);
    accounts.close();
    return mailAccounts(root, path)[0]?.address;
  };
  expect(signedIn("me@appleid.test")).toBe("me@mine.test");
  expect(signedIn("Me@Other.test")).toBe("me@other.test");
  // A sender his Contacts hold is marked.
  const events = readMail(new Date("2026-10-08T00:00:00Z"), undefined, {
    accountsDb: join(base, "none.sqlite"),
    root,
  });
  expect(events.at(-1)?.text).toBe("Big prize\nPaid & done\nThanks");
  expect(
    readMail(
      new Date("2026-10-08T00:00:00Z"),
      new Date("2026-10-09T08:03:00Z"),
      { accountsDb: join(base, "none.sqlite"), root }
    )
  ).toHaveLength(2);
  // An account gog reads is left to Gmail.
  expect(
    readMail(new Date("2026-10-08T00:00:00Z"), undefined, {
      accountsDb: join(base, "none.sqlite"),
      gmailReads: ["me@mine.test"],
      root,
    }).filter((e) => e.account === "me@mine.test")
  ).toEqual([]);
  expect(
    readSentMailDates(
      new Date("2026-10-08T00:00:00Z"),
      new Date("2026-10-09T08:03:00Z"),
      root,
      join(base, "none.sqlite")
    )
  ).toEqual([{ date: "Fri, 9 Oct 2026 15:01:00 +0700" }]);
  // His own mail by whom it went to, case aside: his reply went to his other address only.
  const sentTo = (to: string) =>
    readMailSentTo(
      [to],
      new Date("2026-10-08T00:00:00Z"),
      root,
      join(base, "none.sqlite")
    ).map((m) => m.at);
  expect(sentTo("ME@other.test")).toHaveLength(1);
  expect(sentTo("ana@example.com")).toEqual([]);
  writeFileSync(
    join(sentDir, "1003.emlx"),
    emlx("Date: Fri, 9 Oct 2026 10:01:00 +0200\n\n")
  );
  expect(
    readSentMailDates(
      new Date("2026-10-08T00:00:00Z"),
      new Date("2026-10-09T08:03:00Z"),
      root,
      join(base, "none.sqlite")
    )[0]?.date
  ).toBe("Fri, 9 Oct 2026 15:01:00 +0700");

  expect(events.slice(0, -1)).toEqual([
    {
      account: "me@mine.test",
      at: "2026-10-09T08:00:00.000Z",
      bulk: false,
      chat: "mail:7",
      chatName: "Devis",
      files: [],
      fromMe: false,
      id: "mail:abc@example.com",
      sender: "ana@example.com",
      source: "mail",
      text: "Devis\nBonjour, voici le devis pour la cuisine. Ca coûte 1 200 €, livré lundi.",
      transaction: true,
    },
    {
      account: "me@mine.test",
      at: "2026-10-09T08:01:00.000Z",
      bulk: true,
      chat: "mail:7",
      chatName: "Devis",
      files: [],
      fromMe: true,
      id: "mail:11",
      marked: true,
      recipients: ["me@other.test"],
      sender: "me",
      source: "mail",
      text: "Re: Devis",
    },
    {
      account: "me@mine.test",
      at: "2026-10-09T08:03:00.000Z",
      bulk: false,
      chat: "mail:10",
      chatName: "Big prize",
      files: [
        {
          mime: "application/pdf",
          name: "plan.pdf",
          path: join(dir, "1006.emlx"),
          ref: "mail:files@example.com#2",
        },
        {
          mime: "image/jpeg",
          name: "vue été.jpg",
          path: join(saved, "vue été.jpg"),
          ref: "mail:files@example.com#3",
        },
        {
          mime: "application/pdf",
          name: "Récap Commande.pdf",
          path: join(dir, "1006.emlx"),
          ref: "mail:files@example.com#4",
        },
        {
          mime: "application/pdf",
          name: "Devis_cuisine_final.pdf",
          path: join(dir, "1006.emlx"),
          ref: "mail:files@example.com#5",
        },
      ],
      fromMe: false,
      id: "mail:files@example.com",
      sender: "ana@example.com",
      source: "mail",
      text: "Big prize\nLes plans.",
    },
  ]);
  // Copied to anyone else, it is no longer a mail to himself.
  const again = new Database(join(root, "MailData", "Envelope Index"));
  again.run("insert into recipients values (2, 1003, 1, 1, 0)");
  again.close();
  expect(
    readMail(new Date("2026-10-08T00:00:00Z"), undefined, {
      accountsDb: join(base, "none.sqlite"),
      root,
    }).find((e) => e.id === "mail:11")?.marked
  ).toBeUndefined();
  // A file inside the .emlx is read back by its part number; a part that is not there is nothing.
  expect(
    emlxPart(join(dir, "1006.emlx"), "mail:files@example.com#2")?.toString()
  ).toBe("%PDF-");
  expect(
    emlxPart(join(dir, "1006.emlx"), "mail:files@example.com#9")
  ).toBeUndefined();
  // Each file is read once; a partial message is read again once Mail has it whole, under its own name.
  writeFileSync(join(dir, "1007.emlx"), emlx(ALTERNATIVE));
  expect(
    readMail(new Date("2026-10-08T00:00:00Z"), undefined, {
      accountsDb: join(base, "none.sqlite"),
      root,
    }).at(-1)?.text
  ).toBe(
    "Big prize\nBonjour, voici le devis pour la cuisine. Ca coûte 1 200 €, livré lundi."
  );
  // A Mac that doesn't sort mail has no category: nothing is a transaction.
  const unsorted = new Database(join(root, "MailData", "Envelope Index"));
  unsorted.run("alter table message_global_data drop column model_category");
  unsorted.close();
  const plain = readMail(new Date("2026-10-08T00:00:00Z"), undefined, {
    accountsDb: join(base, "none.sqlite"),
    root,
  });
  expect(plain.length).toBeGreaterThan(0);
  expect(plain.filter((e) => e.transaction)).toEqual([]);
  // What is new from a row on: a copy in another mailbox (All Mail) is the same message; ids are readMail's.
  const fresh = incomingMail(1001, root);
  expect(fresh.end).toBe(1010);
  expect(fresh.rows.map((r) => r.row)).toEqual([
    1001, 1003, 1004, 1006, 1007, 1008,
  ]);
  expect(events.some((e) => e.id === fresh.rows[0]?.id)).toBe(true);
});

it("a mail is its own words, whole: the history a reply quotes is left out, a forward kept", () => {
  const long = "word ".repeat(1000).trim();
  expect(ownWordsOf(long)).toBe(long);
  expect(
    ownWordsOf(
      "Yes, Tuesday works.\nOn Mon, 3 Nov 2026, Ana wrote:\nCan we meet?\n> earlier"
    )
  ).toBe("Yes, Tuesday works.");
  expect(
    ownWordsOf("Oui.\nLe lun. 3 nov. 2026, Ana a écrit :\nOn se voit ?")
  ).toBe("Oui.");
  expect(ownWordsOf("See below\n> quoted\nthanks")).toBe("See below\nthanks");
  const forward =
    "FYI\n---------- Forwarded message ---------\nFrom: Ana <ana@example.com>\nThe plan";
  expect(ownWordsOf(forward)).toBe(forward);
});

describe("mail-emlx-lru", () => {
  const limit = 2000;
  it("a hit survives eviction of the least recently used file", async () => {
    const root = await mkdtemp(join(tmpdir(), "mail-lru-"));
    try {
      const bytes = emlx("Subject: Note\n\nHello");
      const paths = Array.from({ length: limit + 1 }, (_, i) =>
        join(root, `${i}.emlx`)
      );
      await Array.fromAsync(paths, (path) => Bun.write(path, bytes));
      const read = (i: number): ReturnType<typeof parseEmlx> =>
        parseEmlx(join(root, `${i}.emlx`), String(i));
      const first = read(0);
      const second = read(1);
      for (let i = 2; i < limit; i += 1) {
        read(i);
      }
      expect(read(0)).toBe(first);
      read(limit);
      expect(read(0)).toBe(first);
      expect(read(1)).not.toBe(second);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
