import { Database } from "bun:sqlite";
import { describe, expect, it, test } from "bun:test";
import { copyFileSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { parseJsonWith } from "./json";
import {
  copyDb,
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

test("a WAL-mode file copied by hand without its WAL is copied whole, not refused (backup staging)", () => {
  const dir = mkdtempSync(join(tmpdir(), "life copy db "));
  try {
    const live = join(dir, "store.sqlite");
    const db = openWritable(live);
    db.run("create table t (x)");
    db.run("insert into t values (1), (2)");
    db.run("pragma wal_checkpoint(truncate)");
    const byHand = join(dir, "store-before-change.sqlite");
    copyFileSync(live, byHand);
    db.close();
    const to = join(dir, "copy.sqlite");
    copyDb(byHand, to);
    const copy = openReadOnly(to);
    expect(copy.query("select count(*) as n from t").get()).toEqual({ n: 2 });
    copy.close();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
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
  const firstPath = paths[0];
  const lastPath = paths[35];
  if (firstPath === undefined || lastPath === undefined) {
    throw new Error("missing sqlite paths");
  }
  const first = readOnlyKept(firstPath);
  const held = readOnlyKept(lastPath);
  // Open 34 intermediate DBs, keeping `held` refreshed so `first` is evicted and closed, never `held`.
  for (let i = 1; i < 35; i += 1) {
    const p = paths[i];
    if (p === undefined) {
      throw new Error(`missing sqlite path ${i}`);
    }
    readOnlyKept(p);
    expect(readOnlyKept(lastPath)).toBe(held);
  }
  expect(held?.query("select x from t").get()).toEqual({ x: 35 });
  // `first` was evicted and closed, so re-requesting it opens a fresh handle.
  const reopened = readOnlyKept(firstPath);
  expect(reopened).not.toBe(first);
  expect(reopened?.query("select x from t").get()).toEqual({ x: 0 });
});

const ProcessStoreReadSchema = z.object({
  repeated: z.string(),
  rows: z.array(z.object({ x: z.number() })),
  stamp: z.string(),
});
type ProcessStoreRead = z.infer<typeof ProcessStoreReadSchema>;
const readProcessStamp = async (path: string): Promise<ProcessStoreRead> => {
  const child = Bun.spawn([
    process.execPath,
    "-e",
    `import { readStoreStamp, openReadOnly } from ${JSON.stringify(new URL("sqlite.ts", import.meta.url).href)};
     const path = ${JSON.stringify(path)};
     const stamp = readStoreStamp(path);
     const db = openReadOnly(path);
     console.log(JSON.stringify({stamp, repeated: readStoreStamp(path), rows: db.query("select x from t order by x").all()}));
     db.close();`,
  ]);
  const result = parseJsonWith(
    await new Response(child.stdout).text(),
    ProcessStoreReadSchema,
    "process store stamp"
  );
  if ((await child.exited) !== 0) {
    throw new Error("stamp reader failed");
  }
  return result;
};

const stampStore = async (): Promise<{
  db: Database;
  path: string;
  dir: string;
}> => {
  const dir = await mkdtemp(join(tmpdir(), "life-restart-stamp-"));
  const path = join(dir, "s.sqlite");
  const db = openWritable(path);
  db.run("create table t (x); insert into t values (1)");
  return { db, dir, path };
};

describe("process-scoped store stamps", () => {
  it("capture-restart-stamp-downtime-edit: a new process cannot skip a store using the previous process's stamp", async () => {
    const { db, dir, path } = await stampStore();
    try {
      const before = await readProcessStamp(path);
      // The old connection is gone; this commit is made during downtime and stays in the WAL.
      db.run("insert into t values (2)");
      const after = await readProcessStamp(path);
      expect([before.repeated, after.repeated, after.rows]).toStrictEqual([
        before.stamp,
        after.stamp,
        [{ x: 1 }, { x: 2 }],
      ]);
      expect(after.stamp).not.toBe(before.stamp);
      // Even without another commit, a fresh process owes its first pass.
      expect((await readProcessStamp(path)).stamp).not.toBe(after.stamp);
    } finally {
      db.close();
      await rm(dir, { force: true, recursive: true });
    }
  });
});
