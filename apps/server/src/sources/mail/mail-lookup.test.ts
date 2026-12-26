import { Database } from "bun:sqlite";
import { describe, expect, test as it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { StoreShapeError } from "../../core/sqlite";
import { isMailStoreAbsent, readMailAt, readSkippedMail } from "./mail-lookup";

describe("mail lookups", () => {
  it("source-shape-drift: both readers validate global data and only the date lookup needs date_received", async () => {
    const root = await mkdtemp(join(tmpdir(), "mail-"));
    try {
      await mkdir(join(root, "MailData"));
      using db = new Database(join(root, "MailData", "Envelope Index"));
      db.run(
        "create table messages (ROWID integer primary key, global_message_id integer, mailbox integer, deleted integer default 0)"
      );
      db.run("create table mailboxes (ROWID integer primary key, url text)");
      const id = "mail:scam@parcel.test";
      const drift = new StoreShapeError(
        "mail",
        "missing table message_global_data"
      );
      expect(() => readSkippedMail([id], root)).toThrow(drift);
      expect(() => readMailAt(id, root)).toThrow(drift);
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
      const quote = "mail:quote@shop.test";
      const ids = [id, quote, "mail:12", "mail:gone@shop.test", "gmail:t/x"];
      expect(readSkippedMail(ids, root)).toStrictEqual(
        new Set([id, "mail:12"])
      );
      db.run("update messages set mailbox = 2 where ROWID = 2");
      expect(readSkippedMail([quote], root)).toStrictEqual(new Set([quote]));
      db.run("update messages set mailbox = 1 where ROWID = 2");
      expect(readSkippedMail([quote], root).size).toBe(0);
      expect(readSkippedMail([], root).size).toBe(0);
      expect(() => readMailAt(id, root)).toThrow(StoreShapeError);
      db.run(
        "alter table messages add column date_received integer default 1800000000"
      );
      const at = "2027-01-15T08:00:00.000Z";
      expect(readMailAt(id, root)).toStrictEqual({ first: at, last: at });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("isMailStoreAbsent distinguishes missing Mail store from an initialized Envelope Index", async () => {
    const base = await mkdtemp(join(tmpdir(), "mail-absent-"));
    try {
      expect(isMailStoreAbsent(join(base, "nonexistent"))).toBe(true);
      expect(isMailStoreAbsent(base)).toBe(true);
      await mkdir(join(base, "V10", "MailData"), { recursive: true });
      expect(isMailStoreAbsent(base)).toBe(true);
      using db = new Database(join(base, "V10", "MailData", "Envelope Index"));
      db.run("create table t (id integer)");
      expect(isMailStoreAbsent(base)).toBe(false);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
