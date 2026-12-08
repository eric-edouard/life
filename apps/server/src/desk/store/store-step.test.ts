import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWritable } from "../../core/sqlite";
import { isOldShape } from "../../desk-store/desk-shape";
import { openDesk } from "./desk-writes";
import { runStoreSteps, type StoreStep } from "./store-step";

// A made-up registry over a fresh store in a temp folder, never his.

const COPY_OF_FIRST = /^desk-before-first-.*\.sqlite$/;
const COPY_OF_SECOND = /^desk-before-second-.*\.sqlite$/;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "life-store-step-"));
  dirs.push(dir);
  const path = join(dir, "desk.sqlite");
  openDesk(path).close();
  return { dir, path };
}

const hasNote = (db: Parameters<StoreStep["isBefore"]>[0], note: string) =>
  db.query("select 1 from cursor where name = ?").get(note) !== null;

/** A step that writes its note once, in its transaction; after `ran` when given. */
const step = (id: string, ran: string[], after?: string): StoreStep => ({
  change: (db) => {
    if (after && !hasNote(db, after)) {
      throw new Error(`${after} has not run`);
    }
    ran.push(id);
    db.run("insert into cursor (name, value) values (?, 'done')", [id]);
  },
  id,
  isBefore: (db) => !hasNote(db, id),
});

test("store steps run in order, each behind its own copy, and skip once done", () => {
  const { dir, path } = fresh();
  const ran: string[] = [];
  const steps = [step("first", ran), step("second", ran, "first")];
  runStoreSteps(path, dir, steps);
  runStoreSteps(path, dir, steps);
  expect(ran).toEqual(["first", "second"]);
  expect(
    readdirSync(dir)
      .filter((f) => f.startsWith("desk-before-"))
      .sort()
  ).toEqual([
    expect.stringMatching(COPY_OF_FIRST),
    expect.stringMatching(COPY_OF_SECOND),
  ]);
});

test("a store step that throws rolls back and throws its id, before any later step", () => {
  const { dir, path } = fresh();
  const ran: string[] = [];
  const failing: StoreStep = {
    change: (db) => {
      db.run("insert into cursor (name, value) values ('half', 'written')");
      throw new Error("made-up failure");
    },
    id: "failing",
    isBefore: () => true,
  };
  expect(() => runStoreSteps(path, dir, [failing, step("later", ran)])).toThrow(
    "store step failing: made-up failure"
  );
  expect(ran).toEqual([]);
  const store = openWritable(path, 5000, { strict: true });
  expect(store.query("select name from cursor").all()).toEqual([]);
  store.close();
});

test("the old shape is derived from the schema: a column gone is old, a table gone is not", () => {
  const { path } = fresh();
  const db = openWritable(path, 5000, { strict: true });
  expect(isOldShape(db)).toBe(false);
  db.run("drop table life_work_follow");
  expect(isOldShape(db)).toBe(false);
  db.run("alter table quiet_line drop column eta");
  expect(isOldShape(db)).toBe(true);
  db.close();
  expect(() => openDesk(path)).toThrow("not migrated");
});
