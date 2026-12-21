import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Observation } from "../../records/observation";
import { madeBy, unit } from "../../test-data/record-fixtures";
import {
  syncObservationsInDb,
  syncUnitsInDb,
  withMemoryStore,
} from "./memory-store";

const makeObs = (over: Partial<Observation> = {}): Observation => ({
  about: "person:test-ana",
  area: null,
  at: "2031-07-05T19:30:00.000Z",
  confidence: 0.9,
  date: "2031-07-05",
  id: "obs_000000000001",
  importance: 2,
  madeBy: { ...madeBy, unitHash: "0000000000000001" },
  modality: "fact",
  quote: "bringing sourdough",
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: "w1" },
  speaker: "person:test-ana",
  subjects: ["person:test-ana"],
  text: "Ana is bringing sourdough.",
  type: "news",
  tz: "Europe/Paris",
  unit: "unit_000000000001",
  validFrom: "2031-07-05",
  validTo: null,
  when: null,
  ...over,
});

test("observations-sync-one-transaction: a bad extracted.jsonl line leaves the observations cursor where it was", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-obs-sync-"));
  const paths = {
    extracted: join(dir, "extracted.jsonl"),
    observationsDir: join(dir, "observations"),
    supersessions: join(dir, "supersessions.jsonl"),
  };
  mkdirSync(paths.observationsDir);
  writeFileSync(
    join(paths.observationsDir, "2031-07.jsonl"),
    `${JSON.stringify(makeObs())}\n`
  );
  writeFileSync(paths.extracted, "not json\n");
  const cursors = () =>
    withMemoryStore(
      (db) =>
        db
          .query<{ n: number }, []>(
            "select count(*) as n from projection_cursors"
          )
          .get()?.n,
      join(dir, "index.sqlite")
    );
  expect(() =>
    withMemoryStore(
      (db) => syncObservationsInDb(db, paths),
      join(dir, "index.sqlite")
    )
  ).toThrow();
  expect(cursors()).toBe(0);
  rmSync(dir, { force: true, recursive: true });
});

test("unit sync diffs rewritten day files", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-units-diff-"));
  const unitsDir = join(dir, "units");
  const idx = join(dir, "index.sqlite");
  mkdirSync(unitsDir);
  const day1 = "2031-08-10";
  const day2 = "2031-08-11";
  const f1 = join(unitsDir, `${day1}.jsonl`);
  const f2 = join(unitsDir, `${day2}.jsonl`);
  const u1 = unit({
    date: day1,
    hash: "0000000000000001",
    id: "unit_000000000001",
    people: ["person:owner", "person:test-ana"],
    quotes: ["m1"],
  });
  const u2 = unit({
    date: day1,
    hash: "0000000000000002",
    id: "unit_000000000002",
    people: ["person:owner"],
  });
  const u3 = unit({
    date: day1,
    hash: "0000000000000003",
    id: "unit_000000000003",
    people: ["person:owner"],
  });
  const u4 = unit({
    date: day2,
    hash: "0000000000000004",
    id: "unit_000000000004",
    people: ["person:owner", "person:test-ana"],
  });
  const atomicWrite = (path: string, list: (typeof u1)[]) => {
    writeFileSync(
      `${path}.tmp`,
      `${list.map((u) => JSON.stringify(u)).join("\n")}\n`
    );
    renameSync(`${path}.tmp`, path);
  };
  try {
    atomicWrite(f1, [u1, u2, u3]);
    atomicWrite(f2, [u4]);
    withMemoryStore((db) => {
      syncUnitsInDb(db, unitsDir);
      db.run("delete from index_dirty");

      // Atomic rewrite of day1: only u1 changes (drops person:test-ana & quote m1), u3 removed, u2 untouched.
      const u1Updated = unit({
        date: day1,
        hash: "0000000000000011",
        id: u1.id,
        people: ["person:owner"],
        quotes: ["m2"],
      });
      atomicWrite(f1, [u1Updated, u2]);
      syncUnitsInDb(db, unitsDir);
      const dirty = db
        .query<{ id: string }, []>("select id from index_dirty order by id")
        .all()
        .map((r) => r.id);
      expect(dirty).toEqual([u1.id, u3.id]);
      expect(
        db
          .query<{ person: string }, [string]>(
            "select person from unit_people_raw where unit = ? order by person"
          )
          .all(u1.id)
          .map((r) => r.person)
      ).toEqual(["person:owner"]);
      expect(
        db
          .query<{ ref: string }, [string]>(
            "select ref from unit_quotes where unit = ? order by ref"
          )
          .all(u1.id)
          .map((r) => r.ref)
      ).toEqual(["msg:voice|m2"]);
      expect(
        db
          .query<{ id: string }, [string]>(
            "select id from unit_lines where id = ?"
          )
          .get(u3.id)
      ).toBeNull();
      db.run("delete from index_dirty");

      // Move u4 from day2 to day1 (day1 processed before day2): u4 must survive on day1 with updated date.
      const u4Moved = { ...u4, date: day1, hash: "0000000000000014" };
      atomicWrite(f1, [u1Updated, u2, u4Moved]);
      atomicWrite(f2, []);
      syncUnitsInDb(db, unitsDir);
      const movedDirty = db
        .query<{ id: string }, []>("select id from index_dirty order by id")
        .all()
        .map((r) => r.id);
      expect(movedDirty).toEqual([u4.id]);
      expect(
        db
          .query<{ date: string }, [string]>(
            "select date from unit_lines where id = ?"
          )
          .get(u4.id)?.date
      ).toBe(day1);
    }, idx);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
