import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSkippedMail } from "./mail-lookup";

// Made-up mail store: one mail moved to Junk, one in the inbox, one Mail knows only by its global id, in Trash.
test("readSkippedMail names the mail Mail keeps in junk or trash", () => {
  const root = join(mkdtempSync(join(tmpdir(), "mail-")), "V10");
  mkdirSync(join(root, "MailData"), { recursive: true });
  const db = new Database(join(root, "MailData", "Envelope Index"));
  db.run(
    "create table messages (ROWID integer primary key, global_message_id integer, mailbox integer, deleted integer default 0)"
  );
  db.run("create table mailboxes (ROWID integer primary key, url text)");
  db.run(
    "create table message_global_data (ROWID integer primary key, message_id_header text)"
  );
  db.run(`insert into mailboxes values (1, 'imap://A/INBOX'), (2, 'imap://A/Junk'),
            (3, 'imap://A/Corbeille')`);
  db.run(
    "insert into message_global_data values (10, '<scam@parcel.test>'), (11, '<quote@shop.test>')"
  );
  db.run(
    "insert into messages values (1, 10, 2, 0), (2, 11, 1, 0), (3, 12, 3, 0)"
  );
  db.close();
  expect(
    readSkippedMail(
      [
        "mail:scam@parcel.test",
        "mail:quote@shop.test",
        "mail:12",
        "mail:gone@shop.test",
        "gmail:t/x",
      ],
      root
    )
  ).toEqual(new Set(["mail:scam@parcel.test", "mail:12"]));
  expect(readSkippedMail([], root).size).toBe(0);
});
