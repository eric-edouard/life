import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openIncrementalStore,
  openReadOnly,
  openWritable,
  readOnlyKept,
  readStoreStamp,
} from "./sqlite";

test("a store opened to read waits for a writer and never writes", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-sqlite-")), "s.sqlite");
  new Database(path).run("create table t (x)");
  const db = openReadOnly(path);
  expect(db.query("pragma busy_timeout").get()).toEqual({ timeout: 5000 });
  expect(() => db.run("insert into t values (1)")).toThrow();
});

test("a writer opened while another connection holds a write lock waits instead of failing", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-sqlite-")), "w.sqlite");
  const holder = openWritable(path);
  holder.run("create table t (x)");
  holder.close();
  // A child holds an immediate transaction for 1 s; the writer's first statements must outwait it.
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { Database } = require("bun:sqlite");
       const db = new Database(${JSON.stringify(path)});
       db.run("begin immediate"); console.log("held");
       setTimeout(() => { db.run("commit"); process.exit(0); }, 1000);`,
    ],
    { stdout: "pipe" }
  );
  await child.stdout.getReader().read();
  const db = openWritable(path);
  expect(() => db.run("insert into t values (1)")).not.toThrow();
  expect(db.query("pragma busy_timeout").get()).toEqual({ timeout: 5000 });
  db.close();
  await child.exited;
});

// The chat list read a bridge's and the homeserver's store per chat row, opening each again every time: ~900 ms a list.
test("a store kept open is opened once, again when its file is replaced, and none once it is gone", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-sqlite-"));
  const path = join(dir, "k.sqlite");
  const w = openWritable(path);
  w.run("create table t (x)");
  const first = readOnlyKept(path);
  expect(readOnlyKept(path)).toBe(first);
  w.run("insert into t values (1)");
  expect(first?.query("select count(*) as n from t").get()).toEqual({ n: 1 });
  w.close();
  const other = join(dir, "other.sqlite");
  new Database(other).run("create table u (y)");
  for (const side of ["-wal", "-shm"]) {
    rmSync(`${path}${side}`, { force: true });
  }
  renameSync(other, path);
  const again = readOnlyKept(path);
  expect(again).not.toBe(first);
  expect(again?.query("select name from sqlite_master").all()).toEqual([
    { name: "u" },
  ]);
  rmSync(path);
  expect(readOnlyKept(path)).toBeUndefined();
});

test("a kept store's stamp moves on another connection's commit and on a reopen, never on a read", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-sqlite-"));
  const path = join(dir, "s.sqlite");
  const w = openWritable(path);
  w.run("create table t (x)");
  const first = readStoreStamp(path);
  expect(readStoreStamp(path)).toBe(first);
  w.run("insert into t values (1)");
  const written = readStoreStamp(path);
  expect(written).not.toBe(first);
  w.run("create table u (y)");
  expect(readStoreStamp(path)).not.toBe(written);
  w.close();
  rmSync(path);
  expect(readStoreStamp(path)).toBe("");
});

test("h2-bounded-cache-evict: keptOpen evicts cold handles while keeping the held handle queryable", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-sqlite-evict-"));
  const paths = Array.from({ length: 36 }, (_, i) => {
    const p = join(dir, `db-${i}.sqlite`);
    const db = new Database(p);
    db.run("create table t (x integer)");
    db.run("insert into t values (?)", [i]);
    db.close();
    return p;
  });
  const first = readOnlyKept(paths[0] as string);
  const held = readOnlyKept(paths[35] as string);
  // Open 34 intermediate DBs, keeping `held` refreshed so `first` is evicted and closed, never `held`.
  for (let i = 1; i < 35; i += 1) {
    readOnlyKept(paths[i] as string);
    expect(readOnlyKept(paths[35] as string)).toBe(held);
  }
  expect(held?.query("select x from t").get()).toEqual({ x: 35 });
  // `first` was evicted and closed, so re-requesting it opens a fresh handle.
  const reopened = readOnlyKept(paths[0] as string);
  expect(reopened).not.toBe(first);
  expect(reopened?.query("select x from t").get()).toEqual({ x: 0 });
});

test("openIncrementalStore builds schema, rebuilds on any user_version mismatch, and recovers corrupt DB", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-inc-store-"));
  const path = join(dir, "idx.sqlite");
  const schema = "create table items (id text primary key);";

  const s1 = openIncrementalStore(path, 1, schema);
  expect(s1.rebuilt).toBe(true);
  s1.db.run("insert into items values ('a')");
  s1.db.close();

  const s2 = openIncrementalStore(path, 1, schema);
  expect(s2.rebuilt).toBe(false);
  expect(s2.db.query("select id from items").all()).toEqual([{ id: "a" }]);
  s2.db.close();

  // Any version mismatch (older or newer under rebuild ruling) drops and rebuilds.
  const s3 = openIncrementalStore(path, 2, schema);
  expect(s3.rebuilt).toBe(true);
  expect(s3.db.query("select id from items").all()).toEqual([]);
  s3.db.close();

  const s4 = openIncrementalStore(path, 1, schema);
  expect(s4.rebuilt).toBe(true);
  s4.db.close();

  // Corrupt DB file is deleted and rebuilt cleanly.
  writeFileSync(path, "not a sqlite database");
  const s5 = openIncrementalStore(path, 1, schema);
  expect(s5.rebuilt).toBe(true);
  s5.db.run("insert into items values ('recovered')");
  expect(s5.db.query("select id from items").all()).toEqual([
    { id: "recovered" },
  ]);
  s5.db.close();
});
