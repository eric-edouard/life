import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWritable } from "../core/sqlite";
import { withReadOnlyDb } from "./chat-reads";

const SCHEMA =
  "create table if not exists a (x); create table if not exists b (y)";
const countOf = (path: string, table: string) =>
  withReadOnlyDb(
    path,
    (db) =>
      db.query<{ n: number }, []>(`select count(*) as n from ${table}`).get()
        ?.n,
    -1,
    SCHEMA
  );

const storeOf = () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-chat-reads-")), "s.db");
  const w = openWritable(path);
  w.run("create table a (x)");
  return { path, w };
};

test("a table made after the kept open is read, never hidden by its empty stand-in", () => {
  const { path, w } = storeOf();
  expect(countOf(path, "b")).toBe(0);
  w.run("create table b (y)");
  w.run("insert into b values (1)");
  expect(countOf(path, "b")).toBe(1);
  w.close();
});

test("a kept read leaves no transaction open: a truncating checkpoint runs between two reads", () => {
  const { path, w } = storeOf();
  w.run("insert into a values (1)");
  expect(countOf(path, "a")).toBe(1);
  w.run("insert into a values (2)");
  expect(
    w.query<{ busy: number }, []>("pragma wal_checkpoint(truncate)").get()
  ).toMatchObject({ busy: 0 });
  expect(countOf(path, "a")).toBe(2);
  w.close();
});

test("an absent store reads as none", () => {
  expect(countOf(join(tmpdir(), "life-no-such-store.db"), "a")).toBe(-1);
});
