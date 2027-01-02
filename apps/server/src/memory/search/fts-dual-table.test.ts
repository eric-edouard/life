import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readUserVersion } from "../store/projection";
import type { DualFtsSpec } from "./fts-dual-table";
import {
  CJK_OR_THAI,
  cjkGramsOf,
  deleteDualFtsRow,
  dualFtsSchemaOf,
  ftsMatchQueryOf,
  insertDualFtsRow,
  openVersionedFtsDb,
  optimizeDualFts,
  shiftDualFtsRowid,
  THAI_SCRIPT,
} from "./fts-dual-table";

const tempDbPath = () =>
  join(mkdtempSync(join(tmpdir(), "fts-dual-")), "index.sqlite");

const SPEC: DualFtsSpec = {
  columns: ["title", "body"],
  primary: "hits",
  routePattern: CJK_OR_THAI,
  trigram: "hits_cjk",
};

test("openVersionedFtsDb enables secure_delete, resets on version mismatch, and rebuilds corrupt DBs when opted in", () => {
  const path = tempDbPath();
  const schema = dualFtsSchemaOf(SPEC);
  const db1 = openVersionedFtsDb(path, {
    dropTables: [SPEC.primary, SPEC.trigram],
    schema,
    version: 1,
  });
  expect(readUserVersion(db1)).toBe(1);
  expect(
    db1.query<{ secure_delete: number }, []>("pragma secure_delete").get()
      ?.secure_delete
  ).toBe(1);
  insertDualFtsRow(db1, SPEC, 1, ["hello", "world"]);
  db1.close();

  const db2 = openVersionedFtsDb(path, {
    dropTables: [SPEC.primary, SPEC.trigram],
    schema,
    version: 2,
  });
  expect(readUserVersion(db2)).toBe(2);
  expect(
    db2.query<{ n: number }, []>("select count(*) as n from hits").get()?.n
  ).toBe(0);
  db2.close();

  writeFileSync(path, "not a sqlite file");
  expect(() =>
    openVersionedFtsDb(path, {
      dropTables: [SPEC.primary, SPEC.trigram],
      rebuildOnCorrupt: false,
      schema,
      version: 2,
    })
  ).toThrow();

  const db3 = openVersionedFtsDb(path, {
    dropTables: [SPEC.primary, SPEC.trigram],
    rebuildOnCorrupt: true,
    schema,
    version: 2,
  });
  expect(readUserVersion(db3)).toBe(2);
  db3.close();
});

test("insertDualFtsRow, shiftDualFtsRowid, deleteDualFtsRow and optimizeDualFts keep both tables in sync", () => {
  const path = tempDbPath();
  const db = openVersionedFtsDb(path, {
    dropTables: [SPEC.primary, SPEC.trigram],
    schema: dualFtsSchemaOf(SPEC),
    version: 1,
  });
  try {
    expect(insertDualFtsRow(db, SPEC, 1, ["plain", "english text"])).toBe(
      false
    );
    expect(insertDualFtsRow(db, SPEC, 2, ["note", "สวัสดีครับ"])).toBe(true);
    expect(insertDualFtsRow(db, SPEC, 3, ["東京駅", "station"])).toBe(true);

    expect(
      db.query<{ n: number }, []>("select count(*) as n from hits").get()?.n
    ).toBe(3);
    expect(
      db.query<{ n: number }, []>("select count(*) as n from hits_cjk").get()?.n
    ).toBe(2);

    shiftDualFtsRowid(db, SPEC, 2, 20);
    expect(
      db
        .query<{ rowid: number }, []>(
          "select rowid from hits_cjk where hits_cjk match '\"สวัส\"'"
        )
        .get()?.rowid
    ).toBe(20);

    deleteDualFtsRow(db, SPEC, 20);
    expect(
      db.query<{ n: number }, []>("select count(*) as n from hits").get()?.n
    ).toBe(2);
    expect(
      db.query<{ n: number }, []>("select count(*) as n from hits_cjk").get()?.n
    ).toBe(1);

    // Full optimize and bounded incremental merge both succeed cleanly.
    optimizeDualFts(db, SPEC);
    optimizeDualFts(db, SPEC, {
      docCount: 5000,
      fullOptimizeLimit: 2000,
      mergePages: 64,
    });
  } finally {
    db.close();
  }
});

test("ftsMatchQueryOf safely quotes FTS5 operators and applies prefix modes", () => {
  expect(ftsMatchQueryOf(['a"b', "NEAR", "-x"], "none")).toBe(
    '"a""b" "NEAR" "-x"'
  );
  expect(ftsMatchQueryOf(["hello", "wor"], "last")).toBe('"hello" "wor"*');
  expect(ftsMatchQueryOf(["hel", "wor"], "all")).toBe('"hel"* "wor"*');
  expect(ftsMatchQueryOf([], "all")).toBe("");
});

test("cjkGramsOf extracts unique 1-char and 2-char CJK/Thai grams and skips Latin", () => {
  expect(cjkGramsOf("hello 東京駅 ไทย")).toEqual([
    "東",
    "東京",
    "京",
    "京駅",
    "駅",
    "ไ",
    "ไท",
    "ท",
    "ทย",
    "ย",
  ]);
  expect(THAI_SCRIPT.test("สวัสดี")).toBe(true);
  expect(THAI_SCRIPT.test("東京")).toBe(false);
});
