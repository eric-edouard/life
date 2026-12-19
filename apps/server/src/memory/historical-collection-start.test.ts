import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { archiveDb, readArchivedHolding } from "../sources/archive/archived";
import { readImessageHolding, toAppleNs } from "../sources/imessage/imessage";
import { readMailHolding } from "../sources/mail/mail";
import { hasReader, SOURCES } from "./units/sources";

test("every source with a reader says what it holds, without reading events", () => {
  for (const source of SOURCES) {
    expect(typeof source.holding).toBe(
      hasReader(source) ? "function" : "undefined"
    );
  }
});

test("what a source holds uses metadata only, ignores insertion order and leaves empty sources empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-history-start-"));
  const early = "2008-03-01T10:00:00.000Z";
  const late = "2019-05-20T09:00:00.000Z";
  const path = join(dir, "messages.sqlite");
  const messages = new Database(path);
  messages.run("create table message (date integer, item_type integer)");
  expect(readImessageHolding(path)).toEqual({
    count: 0,
    earliest: null,
    noun: "messages",
  });
  messages
    .query("insert into message values (?, ?)")
    .run(toAppleNs(new Date(late)), 0);
  messages
    .query("insert into message values (?, ?)")
    .run(toAppleNs(new Date(early)), 0);
  messages
    .query("insert into message values (?, ?)")
    .run(toAppleNs(new Date("2001-01-01T00:00:00Z")), 1);
  expect(readImessageHolding(path)).toMatchObject({
    count: 2,
    earliest: early,
  });
  messages.close();

  mkdirSync(join(dir, "MailData"));
  const mail = new Database(join(dir, "MailData", "Envelope Index"));
  mail.run("create table messages (date_received real)");
  expect(readMailHolding(dir)).toMatchObject({ count: 0, earliest: null });
  mail
    .query("insert into messages values (?), (?)")
    .run(Date.parse(late) / 1000, Date.parse(early) / 1000);
  expect(readMailHolding(dir)).toMatchObject({ count: 2, earliest: early });
  mail.close();

  for (const [name, table] of [
    ["whatsapp", "messages"],
    ["notes", "versions"],
    ["screen", "events"],
  ] as const) {
    const archive = new Database(archiveDb(name, dir));
    archive.run(`create table ${table} (at text)`);
    expect(readArchivedHolding(name, table, dir)).toMatchObject({
      count: 0,
      earliest: null,
    });
    archive.query(`insert into ${table} values (?), (?)`).run(late, early);
    expect(readArchivedHolding(name, table, dir)).toMatchObject({
      count: 2,
      earliest: early,
    });
    archive.close();
  }
});
