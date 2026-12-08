import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DESK_STORE, DESK_WRITTEN } from "../../core/paths";
import { openDesk } from "../store/desk-writes";
import { openEntry } from "./thread-entries";

// long-poll-wait (6 Dec 2026): a held `ask.received` poll hears a new ask by the desk's stamp, written once it is stored.

beforeEach(() => rmSync(dirname(DESK_STORE), { force: true, recursive: true }));
afterEach(() => rmSync(dirname(DESK_STORE), { force: true, recursive: true }));

test("long-poll-wait: a new ask rewrites the desk's stamp, empty; a stamp that can't be written fails no ask", () => {
  const db = openDesk();
  expect(existsSync(DESK_WRITTEN)).toBe(false);
  const id = openEntry(db, { words: "Made-up ask" });
  expect(statSync(DESK_WRITTEN).size).toBe(0);
  // A folder where the stamp goes: the write fails, the ask is stored all the same.
  rmSync(DESK_WRITTEN);
  mkdirSync(DESK_WRITTEN);
  const next = openEntry(db, { words: "Another" });
  expect(next).toBe(id + 1);
  db.close();
});
