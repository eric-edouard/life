import type { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { appendJsonl } from "../../core/jsonl";
import {
  advanceCursor,
  forgetCursor,
  openProjection,
  readCursorsUnder,
  readProjectionStamp,
  syncFile,
  syncFolder,
  writeProjectionStamp,
} from "./projection";

const Row = z.object({ k: z.string() });
type Row = z.infer<typeof Row>;
const SCHEMA = "create table rows (file text, k text);";
const dirs: string[] = [];
const opened: Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) {
    db.close();
  }
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "life-projection-"));
  dirs.push(d);
  return d;
};
const open = (path: string, version = 1, keepNewer = false) => {
  const p = openProjection(path, { keepNewer, schema: SCHEMA, version });
  opened.push(p.db);
  return p;
};
const lines = (...ks: string[]) =>
  ks.map((k) => `${JSON.stringify({ k })}\n`).join("");
const keys = (db: Database) =>
  db
    .query<{ k: string }, []>("select k from rows order by rowid")
    .all()
    .map((r) => r.k);

/** The plain mirror: a reset drops the file's rows, then each row is inserted. */
const mirror =
  (db: Database, file = "f") =>
  (rows: readonly Row[], reset: boolean) => {
    if (reset) {
      db.run("delete from rows where file = ?", [file]);
    }
    for (const r of rows) {
      db.run("insert into rows values (?, ?)", [file, r.k]);
    }
  };

const setUp = () => {
  const d = scratch();
  const file = join(d, "log.jsonl");
  const { db } = open(join(d, "p.sqlite"));
  return { d, db, file };
};

test("projection-crash-mid-apply-resumes-once: a throw midway leaves rows and cursor as they were; the next sync applies each row once", () => {
  const { db, file } = setUp();
  writeFileSync(file, lines("a", "b", "c", "d", "e"));
  expect(() =>
    syncFile(db, file, Row, (rows) => {
      for (const [i, r] of rows.entries()) {
        if (i === 2) {
          throw new Error("crash");
        }
        db.run("insert into rows values ('f', ?)", [r.k]);
      }
    })
  ).toThrow("crash");
  expect(keys(db)).toEqual([]);
  expect(syncFile(db, file, Row, mirror(db))).toBe(true);
  expect(keys(db)).toEqual(["a", "b", "c", "d", "e"]);
  expect(syncFile(db, file, Row, mirror(db))).toBe(false);
  appendFileSync(file, lines("f"));
  syncFile(db, file, Row, mirror(db));
  expect(keys(db)).toEqual(["a", "b", "c", "d", "e", "f"]);
});

test("projection-touched-file-keeps-its-new-stat: a log touched but not grown applies nothing, and its cursor holds the new modified time", () => {
  const { d, db, file } = setUp();
  writeFileSync(file, lines("a"));
  syncFile(db, file, Row, mirror(db));
  // Later than its birth: macOS moves a file's birth time back with an earlier modified time.
  const later = new Date(statSync(file).mtimeMs + 60_000);
  utimesSync(file, later, later);
  expect(syncFile(db, file, Row, mirror(db))).toBe(false);
  expect(readCursorsUnder(db, d).get("log.jsonl")?.mtimeMs).toBe(
    statSync(file).mtimeMs
  );
  expect(keys(db)).toEqual(["a"]);
});

test("projection-torn-tail-waits-for-newline: an unterminated line waits; a torn tail repaired by appendJsonl resumes with nothing skipped or doubled", () => {
  const { db, file } = setUp();
  writeFileSync(file, `${lines("a", "b")}{"k":"c"`);
  syncFile(db, file, Row, mirror(db));
  expect(keys(db)).toEqual(["a", "b"]);
  appendFileSync(file, "}\n");
  syncFile(db, file, Row, mirror(db));
  expect(keys(db)).toEqual(["a", "b", "c"]);
  appendFileSync(file, '{"k":"tor');
  expect(syncFile(db, file, Row, mirror(db))).toBe(false);
  appendJsonl(file, Row, [{ k: "d" }]);
  const resets: boolean[] = [];
  syncFile(db, file, Row, (rows, reset) => {
    resets.push(reset);
    return mirror(db)(rows, reset);
  });
  expect(resets).toEqual([false]);
  expect(keys(db)).toEqual(["a", "b", "c", "d"]);
});

test("projection-replaced-inode-resets: a new inode or birth time, a file shorter than the cursor, or a change in the last 4,096 bytes before it resets and is read again whole", () => {
  const { d, db, file } = setUp();
  const resetsOf = () => {
    const seen: boolean[] = [];
    syncFile(db, file, Row, (rows, reset) => {
      seen.push(reset);
      return mirror(db)(rows, reset);
    });
    return seen;
  };
  writeFileSync(file, lines("a", "b"));
  expect(resetsOf()).toEqual([true]);
  const part = join(d, "next.jsonl");
  writeFileSync(part, lines("x", "y", "z"));
  renameSync(part, file);
  expect(resetsOf()).toEqual([true]);
  expect(keys(db)).toEqual(["x", "y", "z"]);
  writeFileSync(file, lines("t"));
  expect(resetsOf()).toEqual([true]);
  expect(keys(db)).toEqual(["t"]);
  const fd = openSync(file, "r+");
  writeSync(fd, '{"k":"u"}\n', 0);
  closeSync(fd);
  appendFileSync(file, lines("v"));
  expect(resetsOf()).toEqual([true]);
  expect(keys(db)).toEqual(["u", "v"]);
  rmSync(file);
  expect(resetsOf()).toEqual([true]);
  expect(keys(db)).toEqual([]);
});

test("projection-concurrent-writers: two handles syncing in turn apply every row once", () => {
  const { d, db, file } = setUp();
  const other = open(join(d, "p.sqlite")).db;
  writeFileSync(file, lines("a"));
  syncFile(db, file, Row, mirror(db));
  appendFileSync(file, lines("b", "c"));
  syncFile(other, file, Row, mirror(other));
  expect(syncFile(db, file, Row, mirror(db))).toBe(false);
  appendFileSync(file, lines("d"));
  syncFile(db, file, Row, mirror(db));
  syncFile(other, file, Row, mirror(other));
  expect(keys(other)).toEqual(["a", "b", "c", "d"]);
});

test("projection-store-rebuilds: another version, a corrupt file or orphan sidecars rebuild the store empty", () => {
  const d = scratch();
  const path = join(d, "p.sqlite");
  const file = join(d, "log.jsonl");
  writeFileSync(file, lines("a"));
  const first = open(path);
  expect(first.rebuilt).toBe(true);
  syncFile(first.db, file, Row, mirror(first.db));
  writeProjectionStamp(first.db, "built-over", "s1");
  expect(open(path).rebuilt).toBe(false);
  const bumped = open(path, 2);
  expect(bumped.rebuilt).toBe(true);
  expect(keys(bumped.db)).toEqual([]);
  expect(readProjectionStamp(bumped.db, "built-over")).toBeUndefined();
  syncFile(bumped.db, file, Row, mirror(bumped.db));
  expect(keys(bumped.db)).toEqual(["a"]);
  for (const db of opened.splice(0)) {
    db.close();
  }
  for (const suffix of ["-wal", "-shm"]) {
    rmSync(`${path}${suffix}`, { force: true });
  }
  writeFileSync(path, "x".repeat(4096));
  const fixed = open(path, 2);
  expect(fixed.rebuilt).toBe(true);
  expect(keys(fixed.db)).toEqual([]);
  const orphan = join(d, "q.sqlite");
  writeFileSync(`${orphan}-wal`, "x".repeat(64));
  expect(open(orphan).rebuilt).toBe(true);
  expect(existsSync(`${orphan}-wal`)).toBe(true);
});

test("projection-newer-store-kept: with keepNewer a newer build's store is returned untouched; without it, rebuilt", () => {
  const d = scratch();
  const path = join(d, "p.sqlite");
  const file = join(d, "log.jsonl");
  writeFileSync(file, lines("a"));
  const newer = open(path, 3);
  syncFile(newer.db, file, Row, mirror(newer.db));
  const kept = open(path, 2, true);
  expect([kept.newer, kept.rebuilt]).toEqual([true, false]);
  expect(keys(kept.db)).toEqual(["a"]);
  const older = open(path, 2);
  expect([older.newer, older.rebuilt]).toEqual([false, true]);
  expect(keys(older.db)).toEqual([]);
});

test("projection-folder-removed-file: changed files apply per name, a removed file is reported once and its cursor dropped", () => {
  const d = scratch();
  const dir = join(d, "days");
  mkdirSync(dir);
  const { db } = open(join(d, "p.sqlite"));
  const removed: string[] = [];
  const apply = {
    removed: (name: string) => {
      removed.push(name);
      db.run("delete from rows where file = ?", [name]);
    },
    rows: (name: string, rows: readonly Row[], reset: boolean) =>
      mirror(db, name)(rows, reset),
  };
  writeFileSync(join(dir, "a.jsonl"), lines("a1"));
  writeFileSync(join(dir, "b.jsonl"), lines("b1"));
  writeFileSync(join(dir, "notes.txt"), "not a log");
  expect(syncFolder(db, dir, Row, apply)).toBe(true);
  expect(keys(db).sort()).toEqual(["a1", "b1"]);
  expect(syncFolder(db, dir, Row, apply)).toBe(false);
  appendFileSync(join(dir, "a.jsonl"), lines("a2"));
  rmSync(join(dir, "b.jsonl"));
  syncFolder(db, dir, Row, apply);
  expect(removed).toEqual(["b.jsonl"]);
  expect(keys(db)).toEqual(["a1", "a2"]);
  expect(syncFolder(db, dir, Row, apply)).toBe(false);
  expect(removed).toEqual(["b.jsonl"]);
  forgetCursor(db, dir);
  db.run("delete from rows");
  syncFolder(db, dir, Row, apply);
  expect(keys(db)).toEqual(["a1", "a2"]);
});

test("projection-apply-asks-rebuild: an apply that can't grow gets the whole file again, reset, in the same sync", () => {
  const { db, file } = setUp();
  writeFileSync(file, lines("a", "b"));
  syncFile(db, file, Row, mirror(db));
  appendFileSync(file, lines("c"));
  const calls: [string[], boolean][] = [];
  syncFile(db, file, Row, (rows, reset) => {
    calls.push([rows.map((r) => r.k), reset]);
    return reset ? mirror(db)(rows, reset) : "rebuild";
  });
  expect(calls).toEqual([
    [["c"], false],
    [["a", "b", "c"], true],
  ]);
  expect(keys(db)).toEqual(["a", "b", "c"]);
  appendFileSync(file, lines("d"));
  expect(() => syncFile(db, file, Row, () => "rebuild")).toThrow("asked again");
  expect(keys(db)).toEqual(["a", "b", "c"]);
});

test("projection-windows-separator: readCursorsUnder and forgetCursor match and clear backslash-separated paths", () => {
  const { db } = setUp();
  const cursor = {
    birthtimeMs: 1,
    ino: 1,
    mtimeMs: 2,
    offset: 10,
    size: 10,
    tailDigest: "abc",
  };
  const dir = "C:\\Users\\ada\\days";
  const sibling = "C:\\Users\\ada\\days-other";
  advanceCursor(db, `${dir}\\a.jsonl`, cursor);
  advanceCursor(db, `${dir}\\b.jsonl`, cursor);
  advanceCursor(db, `${sibling}\\c.jsonl`, cursor);

  const matched = readCursorsUnder(db, dir, "\\");
  expect([...matched.keys()].sort()).toEqual(["a.jsonl", "b.jsonl"]);

  forgetCursor(db, dir, "\\");
  expect(readCursorsUnder(db, dir, "\\").size).toBe(0);
  expect([...readCursorsUnder(db, sibling, "\\").keys()]).toEqual(["c.jsonl"]);
});
