import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";

import { openMemoryStore } from "@life/server/src/memory/index/memory-store";
import { reindex } from "@life/server/src/memory/search/index-writer";
import { CORRECTIONS } from "@life/server/src/memory/store/memory-paths";
import { writeProjectionStamp } from "@life/server/src/memory/store/projection";
import {
  appendHistory,
  appendUnits,
  clearIndexHistory,
  unitOf,
} from "@life/server/src/test-data/index-history";
import type { ReadCount } from "@life/server/src/test-data/read-counter";
import { countReads } from "@life/server/src/test-data/read-counter";

// G5, the index's read budgets (`memory.scale.incremental-index`): unrelated history adds no read work to an ordinary
// `reindex()`. Rows stepped by every statement and records decoded are counted by `countReads` (test only).

afterEach(clearIndexHistory);

/** The engine's own bookkeeping, read on every pass whatever changed: never data. */
const ENGINE =
  /\b(projection_cursors|projection_stamps|index_dirty|person_digests|frozen_only|pragma)\b/;

/** Data rows stepped and records decoded: what a pass reads of memory. */
const workOf = (c: ReadCount) => ({
  decoded: c.decoded,
  rows: c.statements
    .filter((s) => !ENGINE.test(s.sql))
    .reduce((n, s) => n + s.rows, 0),
});

const STATUS_TABLE = /\bfrom (extracted_lines|supersession_lines)\b/;
const WHERE = /\bwhere\b/;

/** Statements reading the extraction ledger or the supersessions whole (no `where`): the BEFORE status scan. */
const wholeStatusScansOf = (c: Pick<ReadCount, "statements">) =>
  c.statements
    .map((s) => s.sql)
    .filter((sql) => STATUS_TABLE.test(sql) && !WHERE.test(sql));

const target = unitOf(1, "2032-03-01");

/** A built index over `history` unrelated units plus the target, then `change`, then the counted `reindex()`. */
async function workAfter(history: number, change: () => void) {
  clearIndexHistory();
  appendHistory(history);
  appendUnits([{ u: target }], 1);
  await reindex();
  change();
  return await countReads(() => reindex());
}

const wrongOnTarget = () =>
  appendFileSync(
    CORRECTIONS,
    `${JSON.stringify({
      at: "2032-03-02T10:00:00.000Z",
      kind: "wrong",
      observations: ["obs_000000000001"],
      schemaVersion: 1,
    })}\n`
  );

const forceFull = () => {
  const { db } = openMemoryStore();
  writeProjectionStamp(db, "frozen_switches", "[]");
  db.close();
};

test("index-correction-reprojects-only-its-rows: one correction reads the same at 1x and 10x unrelated history; a full pass does not", async () => {
  const one = await workAfter(10, wrongOnTarget);
  const ten = await workAfter(100, wrongOnTarget);
  expect(workOf(ten)).toEqual(workOf(one));
  // Only the corrected observation's line is decoded from the store.
  expect(
    ten.statements
      .filter((s) => s.sql.startsWith("select raw_json from observation_lines"))
      .map((s) => s.rows)
  ).toEqual([1]);
  // Rejecting fixture: the full pass the BEFORE people stamp (with corrections in it) ran on every correction.
  const fullOne = await workAfter(10, () => {
    wrongOnTarget();
    forceFull();
  });
  const fullTen = await workAfter(100, () => {
    wrongOnTarget();
    forceFull();
  });
  expect(workOf(fullTen).rows).toBeGreaterThan(workOf(fullOne).rows);
});

test("index-unchanged-reindex-constant: an unchanged reindex decodes no data row, whatever the history", async () => {
  const one = await workAfter(10, () => undefined);
  const ten = await workAfter(100, () => undefined);
  expect(workOf(one)).toEqual({ decoded: 0, rows: 0 });
  expect(workOf(ten)).toEqual({ decoded: 0, rows: 0 });
  // Rejecting fixture: a pass that reads the units again is counted.
  expect(
    workOf({
      decoded: 0,
      statements: [{ rows: 10, sql: "select raw_json from unit_lines" }],
    }).rows
  ).toBe(10);
});

test("index-new-unit-no-status-scan: a new unit reads no status table whole", async () => {
  const count = await workAfter(10, () =>
    appendUnits([{ u: unitOf(2, "2032-03-01") }], 2)
  );
  expect(wholeStatusScansOf(count)).toEqual([]);
  // Rejecting fixture: `readStatusInputsFromDb`'s whole-table reads.
  expect(
    wholeStatusScansOf({
      statements: [
        { rows: 1, sql: "select raw_json from extracted_lines order by seq" },
        {
          rows: 1,
          sql: "select raw_json from supersession_lines order by seq",
        },
      ],
    })
  ).toHaveLength(2);
});
