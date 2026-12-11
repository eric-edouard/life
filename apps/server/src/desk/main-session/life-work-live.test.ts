import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "../../core/jsonl";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { lifeWorkIdOf } from "../t3/life-work";
import { seeding, setup } from "../test-support/test-desk";
import {
  followLifeWork,
  isLifeWorkLiveOf,
  phoneLifeWorkOf,
  tellLiveLifeWork,
} from "./life-work-live";
import { blankDeletedThreadEntries } from "./thread-deletions";
import { openEntry } from "./thread-entries";

// Regression life-work-told-when-live (8 Dec 2026): Life offered to tell him when a fix was live, he said yes, and
// nothing could. His yes is kept; the work is told once it runs where it changed (the Mac's code, the phone's build),
// once, an entry under his yes, never before.

const WORK = { core: "t-core", ui: "t-ui" };

/** A desk with two pieces of Life work handed on (one confirmed, one not) and his yes entry. */
function handed() {
  const { desk } = setup();
  const sql =
    "insert into life_work_handoff (key, thread, handed_at, error) values (?, ?, ?, ?)";
  seeding(desk.db).run(sql, ["ask 1", "t-ui", "2026-01-05T10:00:00Z", null]);
  seeding(desk.db).run(sql, ["ask 2", "t-core", "2026-01-05T10:01:00Z", null]);
  seeding(desk.db).run(sql, [
    "ask 3",
    "t-core",
    "2026-01-05T10:02:00Z",
    "Not done: T3 did not confirm",
  ]);
  const yes = openEntry(desk.db, { words: "Yes" });
  return { desk, yes };
}

const toldOf = (desk: ReturnType<typeof setup>["desk"], yes: number) =>
  desk.db
    .query<{ answer: string }, [number]>(
      "select answer from thread_entry where follows = ?"
    )
    .all(yes)
    .map((e) => e.answer);

test("his yes on one of two offers keeps that one; unknown or unconfirmed work is refused", () => {
  const { desk, yes } = handed();
  const one = lifeWorkIdOf("ask 1");
  expect(followLifeWork(desk, one, "Place cards open in Maps", yes)).toEqual({
    following: one,
  });
  // A repeat is the first.
  followLifeWork(desk, one, "something else", yes);
  expect(desk.db.query("select id, what from life_work_follow").all()).toEqual([
    { id: one, what: "Place cards open in Maps" },
  ]);
  expect(() =>
    followLifeWork(desk, lifeWorkIdOf("never handed"), "x", yes)
  ).toThrow("no Life work");
  expect(() => followLifeWork(desk, lifeWorkIdOf("ask 3"), "x", yes)).toThrow(
    "no Life work"
  );
});

test("told once it runs where it changed, once, never while the phone lacks it, nothing when Life work is off", async () => {
  const { desk, yes } = handed();
  const mac = lifeWorkIdOf("ask 2");
  const phone = lifeWorkIdOf("ask 1");
  followLifeWork(desk, mac, "Checkout answers cite their source", yes);
  followLifeWork(desk, phone, "Place cards open in Maps", yes);
  const shipped = {
    [mac]: ["mac" as const],
    [phone]: ["mac" as const, "phone" as const],
  };
  let phoneReads = 0;
  const onPhone = (ids: string[]) => () => {
    phoneReads += 1;
    return Promise.resolve(ids);
  };
  // Off: nothing at all.
  await tellLiveLifeWork(desk, onPhone([phone]), shipped, undefined);
  expect(toldOf(desk, yes)).toEqual([]);
  // Not shipped yet: not told, the phone never read.
  await tellLiveLifeWork(desk, onPhone([]), {}, WORK);
  expect(phoneReads).toBe(0);
  // The Mac runs it; the phone's build doesn't carry the other yet.
  await tellLiveLifeWork(desk, onPhone([]), shipped, WORK);
  expect(toldOf(desk, yes)).toEqual([
    "Live now: Checkout answers cite their source",
  ]);
  // Again: never told twice.
  await tellLiveLifeWork(desk, onPhone([]), shipped, WORK);
  expect(toldOf(desk, yes)).toHaveLength(1);
  await tellLiveLifeWork(desk, onPhone([phone]), shipped, WORK);
  expect(toldOf(desk, yes)).toEqual([
    "Live now: Checkout answers cite their source",
    "Live now: Place cards open in Maps",
  ]);
});

test("his yes deleted: its line goes, never told", async () => {
  const { desk, yes } = handed();
  const mac = lifeWorkIdOf("ask 2");
  followLifeWork(desk, mac, "Place cards open in Maps", yes);
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [`thread:${yes}`],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  blankDeletedThreadEntries(desk.db);
  expect(desk.db.query("select what from life_work_follow").get()).toEqual({
    what: "",
  });
  await tellLiveLifeWork(
    desk,
    () => Promise.resolve([]),
    { [mac]: ["mac"] },
    WORK
  );
  expect(toldOf(desk, yes)).toEqual([]);
  expect(
    desk.db
      .query("select told_at is not null as told from life_work_follow")
      .get()
  ).toEqual({ told: 1 });
});

test("the phone's build: its kept record names its Life work; an unknown build names none", () => {
  const dir = mkdtempSync(join(tmpdir(), "dsyms-"));
  const uuid = "0A1B2C3D-0000-4000-8000-000000000001";
  mkdirSync(join(dir, uuid));
  writeFileSync(
    join(dir, uuid, "build.json"),
    JSON.stringify({ commit: "abc", lifeWork: ["lw_0123456789"] })
  );
  expect(phoneLifeWorkOf(uuid.toLowerCase(), dir)).toEqual(["lw_0123456789"]);
  expect(phoneLifeWorkOf("0A1B2C3D-0000-4000-8000-000000000002", dir)).toEqual(
    []
  );
  expect(phoneLifeWorkOf(null, dir)).toEqual([]);
  expect(isLifeWorkLiveOf("lw_a", [], { lw_a: ["phone"] })).toBe(false);
  expect(isLifeWorkLiveOf("lw_a", ["lw_a"], { lw_a: ["phone"] })).toBe(true);
  expect(isLifeWorkLiveOf("lw_a", [], { lw_a: [] })).toBe(false);
});
