import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openWhatsapp } from "../archive/archive-store";
import type { WhatsappRow } from "./whatsapp-window";
import {
  readWhatsappPage,
  whatsappPageSqlOf,
  whatsappReadSqlOf,
} from "./whatsapp-window";

// Regression case: whatsapp-churned-row-reads-fast. The read's version pick was a correlated subquery per row, 51 s over a
// null-chat row copied 13,059 times; it is one window over the pairs in range, the same rows.

/** The read as it was before the window (`whatsapp.ts`, 8 Dec 2026): the reference its rows must equal. */
const OLD_SQL = `with gone as materialized (select chat, at, fromMe from messages where type = 14)
  select m.id, m.chat, m.chatName, m.sender, m.fromMe, m.at, m.type,
    iif(m.type = 8, '', m.text) as text, iif(m.type = 8, m.text, '') as name, iif(m.type = 7, '', m.media) as media,
    exists (select 1 from gone g where g.chat is m.chat and g.at = m.at and g.fromMe = m.fromMe) as deleted,
    iif(m.type = 59, (select c.details from phone_calls c where c.chat is m.chat and c.id = m.id
      order by c.seenAt desc limit 1)) as call
  from messages m
  where m.at >= ? and m.type not in (6, 14)
    and m.chat not like '%@newsletter' and m.chat not like '%@broadcast'
    and m.rowid = (select x.rowid from messages x
      where x.chat is m.chat and x.id = m.id and x.type not in (6, 14)
      order by x.text <> '' or x.media <> '' desc, x.rowid desc limit 1)`;

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const GROUP = "120363000000000001@g.us";
const BEN = "33600000001@s.whatsapp.net";
const BEN_LID = "900000000001@lid";

function archive() {
  const db = openWhatsapp(mkdtempSync(join(tmpdir(), "wa-window-")));
  const add = (
    chat: string | null,
    id: string,
    minutes: number,
    text: string,
    { fromMe = 0, media = "", type = 0 } = {}
  ) =>
    db.run(
      `insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
       values (?, ?, 'Made up', '700000000001@lid', '', ?, ?, ?, ?, ?, ?)`,
      [id, chat, fromMe, at(minutes), type, text, media, at(minutes)]
    );
  return { add, db };
}

/** One of each shape the read must keep: the churned null-chat row, placeholders, edits across `since`, calls. */
function mixed() {
  const { add, db } = archive();
  for (let i = 0; i < 300; i += 1) {
    add(null, "CHURNED", 0, i % 2 ? "" : "photo", {
      media: i % 2 ? "" : "a.jpg",
    });
  }
  add(BEN, "A1", 0, "see you at noon");
  add(BEN, "A1", 0, "see you at one"); // an edit
  add(BEN, "A2", 5, "lunch?");
  add(BEN, "A2", 5, "", { type: 14 }); // a placeholder sharing its id
  add(BEN, "D1", 6, "oops", { fromMe: 1 });
  add(BEN, "X9", 6, "", { fromMe: 1, type: 14 }); // deletes D1 for everyone
  add(BEN, "E1", 40, "before since");
  add(BEN, "E1", 55, "after since"); // its versions sit on both sides of since
  add(BEN, "E2", 55, "early");
  add(BEN, "E2", 40, "", { type: 14 }); // an interleaved placeholder
  add(BEN_LID, "L1", 52, "from the lid key");
  add(GROUP, "G0", 51, '{"author":"x"}', { type: 6 });
  add(GROUP, "G1", 53, "", { media: "b.jpg", type: 1 });
  add(GROUP, "G1", 54, ""); // its file gone: the version with a file wins
  add(BEN, "C1", 56, "", { type: 59 });
  db.run(
    "insert into phone_calls values (?, 'C1', x'01', ?), (?, 'C1', x'02', ?)",
    [BEN, at(56), BEN, at(57)]
  );
  add("status@broadcast", "S1", 56, "a status");
  add("120363000000000009@newsletter", "N1", 56, "a channel post");
  return db;
}

const byKey = (rows: WhatsappRow[]) =>
  rows.toSorted((a, b) =>
    `${a.chat}/${a.id}`.localeCompare(`${b.chat}/${b.id}`)
  );
const oldRead = (db: Database, since: string) =>
  db.query<WhatsappRow, [string]>(OLD_SQL).all(since);
const newRead = (db: Database, since: string) =>
  db.query<WhatsappRow, [string]>(whatsappReadSqlOf(db)).all(since);

/** The page the old query gives: its chosen versions in `keys` before the cursor, newest first. */
const oldPage = (
  db: Database,
  keys: string[],
  limit: number,
  before?: { at: string; id: string }
) =>
  db
    .query<WhatsappRow, (string | number)[]>(
      `select * from (${OLD_SQL}) where chat in (select value from json_each(?))
       and (? = '' or at < ? or (at = ? and id < ?)) order by at desc, id desc limit ?`
    )
    .all(
      "",
      JSON.stringify(keys),
      before?.at ?? "",
      before?.at ?? "",
      before?.at ?? "",
      before?.id ?? "",
      limit
    );

const plan = (db: Database, sql: string, ...bindings: (string | number)[]) =>
  db
    .query<{ detail: string }, (string | number)[]>(`explain query plan ${sql}`)
    .all(...bindings)
    .map((r) => r.detail);

test("the window reads the old query's rows: the whole read, a 10-minute since and a page (whatsapp-churned-row-reads-fast)", () => {
  const db = mixed();
  for (const since of [at(-60), at(50)]) {
    const rows = newRead(db, since);
    expect(byKey(rows)).toEqual(byKey(oldRead(db, since)));
    expect(rows.length).toBeGreaterThan(0);
  }
  expect(newRead(db, at(50)).find((r) => r.id === "C1")?.call).toEqual(
    new Uint8Array([2])
  );
  expect(newRead(db, at(-60)).find((r) => r.id === "D1")?.deleted).toBe(1);
  const keys = [BEN, BEN_LID];
  for (const [limit, before] of [
    [3, undefined],
    [2, { at: at(55), id: "E2" }],
    [10, { at: at(52), id: "L1" }],
  ] as const) {
    expect(
      readWhatsappPage(db, keys, limit, {
        cursor: before,
        direction: "before",
      })
    ).toEqual(oldPage(db, keys, limit, before));
  }
});

test("the read's plan has no correlated subquery and searches its pairs by index (whatsapp-churned-row-reads-fast)", () => {
  const db = mixed();
  const steps = plan(db, whatsappReadSqlOf(db), at(50));
  expect(steps.join("\n")).not.toContain("CORRELATED");
  expect(steps.some((s) => s.includes("messages_by_id"))).toBe(true);
  const bounded = plan(
    db,
    whatsappReadSqlOf(db, { hasBefore: true, hasChats: false }),
    at(50),
    at(60)
  );
  expect(bounded.some((s) => s.includes("at>?") && s.includes("at<?"))).toBe(
    true
  );
});

test("a before page in a big group ranks only the rows above its lower bound, and still fills when versions crowd", () => {
  const { add, db } = archive();
  // One transaction: 10,100 autocommit inserts each sync the file, and a slow runner's disk timed the test out.
  db.transaction(() => {
    for (let i = 0; i < 10_000; i += 1) {
      add(GROUP, `M${String(i).padStart(5, "0")}`, i, `message ${i}`);
    }
    // Just below the cursor, one message edited 100 times: its versions fill the first probe's 3 × limit rows.
    for (let v = 0; v < 100; v += 1) {
      add(GROUP, "M09989", 9989, `edit ${v}`);
    }
  })();
  const before = { at: at(9990), id: "M09990" };
  const steps = plan(
    db,
    whatsappPageSqlOf(db, { cursor: before, direction: "before" }),
    at(9900),
    GROUP,
    before.at,
    before.id,
    20
  );
  expect(steps.join("\n")).not.toContain("CORRELATED");
  expect(steps.join("\n")).toContain(
    "messages_by_chat_at (chat=? AND at>? AND at<?)"
  );
  const page = readWhatsappPage(db, [GROUP], 20, {
    cursor: before,
    direction: "before",
  });
  expect(page).toHaveLength(20);
  expect(page).toEqual(oldPage(db, [GROUP], 20, before));
  expect(page[0]).toMatchObject({ id: "M09989", text: "edit 99" });
});

test("page-merge-binary-order: mixed-case ids tied across WhatsApp keys page in SQLite order", () => {
  const { add, db } = archive();
  add(BEN, "Z", 0, "upper");
  add(BEN_LID, "a", 0, "lower");
  add(BEN, "B", 0, "earlier upper");
  const seen: string[] = [];
  let cursor: { at: string; id: string } | undefined;
  for (let i = 0; i < 3; i += 1) {
    const [row] = readWhatsappPage(db, [BEN, BEN_LID], 1, {
      cursor,
      direction: "before",
    });
    if (!row) {
      throw new Error("missing page row");
    }
    seen.push(String(row.id));
    cursor = { at: row.at, id: String(row.id) };
  }
  expect(seen).toEqual(["a", "Z", "B"]);
});
