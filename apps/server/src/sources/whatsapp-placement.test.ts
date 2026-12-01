import { expect, test } from "bun:test";
import { exportFixture, line, OTHER, shared } from "./whatsapp-export-fixture";

test("two incoming participants rule out a direct destination despite three shared outgoing lines", () => {
  const f = exportFixture();
  f.seed("12025550101@s.whatsapp.net");
  const copy = f.copy([
    ...shared,
    line("09:04:00", "one speaker", OTHER),
    line("09:05:00", "another speaker", "Kit Fox"),
  ]);
  expect(f.load()).toBe(5);
  expect(
    f.values("select distinct chat from messages where id glob 'export:*'")
  ).toEqual([[`export:${copy.hex}`]]);
});

test("a restarted partial copy stays in its established chat when another chat gains the same three lines", () => {
  const f = exportFixture();
  f.seed("111@g.us");
  f.copy([...shared, line("09:04:00", "private")]);
  expect(f.load()).toBe(1);
  f.seed("222@g.us");
  const rows = f.values("select * from messages order by rowid");
  expect(f.load()).toBe(0);
  expect(f.values("select * from messages order by rowid")).toEqual(rows);
});

test("a recording caption cannot consume a separate text line with the same author, time and words", () => {
  const f = exportFixture();
  f.seed("222@g.us");
  f.archived("voice", "222@g.us", "09:04:00.000", "same words", OTHER, 3);
  f.copy([...shared, line("09:04:00", "same words", OTHER)]);
  expect(f.load()).toBe(1);
  expect(f.ids("same words")).toHaveLength(2);
});

test("an unrelated synthetic prefix cannot redirect coverage away from the copy's established chat", () => {
  const f = exportFixture();
  const prefix = f.copy(shared);
  expect(f.load()).toBe(3);
  const destination = "export:bbbbbbbbbbbb";
  const copy = f.copy([...shared, line("09:04:00", "last")]);
  f.archived(
    `export:${copy.hex}/1741856640000/4`,
    destination,
    "09:04:00.000",
    "last"
  );
  expect(f.load(new Set([prefix.hex]))).toBe(3);
  expect(
    f.values(`select count(*) from messages where chat = '${destination}'`)
  ).toEqual([[4]]);
});
