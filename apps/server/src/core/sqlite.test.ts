import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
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
