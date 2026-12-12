import { expect, test as it } from "bun:test";
import { readGateCode } from "@life/server/src/test-data/architecture-gate";
import { isExempt } from "./exemptions";

// One JSONL→SQLite mirror (`memory/store/projection.ts`): no other file keeps a durable cursor of its own, and the matter log's
// whole-log folds only shrink (B-MATTERS takes them to 0, #2881).

/** Where cursors may be: the engine, and `core/jsonl.ts`'s line readers it is built on. */
const ENGINE = new Set([
  "apps/server/src/memory/store/projection.ts",
  "apps/server/src/core/jsonl.ts",
]);
const DURABLE_CURSOR = /\b(end_offset|file_cursors|tail_digest|tailDigest)\b/g;
const WHOLE_MATTER_LOG =
  /\b(readMatterLog|projectMatterLog|matterEventsReachedOf)\(|\bfoldMatterEvents\(\s*emptyMatterFold\(\)/g;
/** Whole-matter-log calls per file at W1-ENGINE: a count may only go down. */
const WHOLE_MATTER_LOG_BASELINE: Record<string, number> = {
  "apps/server/src/agent-service/store/store-step.ts": 1,
  "apps/server/src/memory/corrections/delete-from-memory.ts": 1,
  "apps/server/src/memory/matters/matter-events.ts": 5,
  "apps/server/src/memory/matters/matter-index.ts": 6,
};

const countsOf = (pattern: RegExp, files: { file: string; source: string }[]) =>
  Object.fromEntries(
    files.flatMap(({ file, source }) => {
      const n = source.match(pattern)?.length ?? 0;
      return n > 0 ? [[file, n]] : [];
    })
  );

const durableCursorsOf = (files: { file: string; source: string }[]) =>
  countsOf(
    DURABLE_CURSOR,
    files.filter(
      ({ file }) => !(ENGINE.has(file) || isExempt("projection-engines", file))
    )
  );

const overBaselineOf = (counts: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(counts).filter(
      ([file, n]) => n > (WHOLE_MATTER_LOG_BASELINE[file] ?? 0)
    )
  );

it("projection-engines: no durable JSONL cursor outside memory/store/projection.ts", () => {
  expect(durableCursorsOf(readGateCode(["apps/server/src"]))).toEqual({});
});

it("projection-engines: whole-matter-log folds never rise above their baseline", () => {
  const counts = countsOf(WHOLE_MATTER_LOG, readGateCode(["apps/server/src"]));
  expect(overBaselineOf(counts)).toEqual({});
});

it("projection-engines: rejects a private cursor engine and a new whole-log fold", () => {
  const privateEngine = {
    file: "apps/server/src/memory/x.ts",
    source:
      'db.query("select end_offset from meta").get(); readSync(fd, b, 0, n, from); // matter-log.jsonl',
  };
  expect(durableCursorsOf([privateEngine])).toEqual({
    "apps/server/src/memory/x.ts": 1,
  });
  expect(
    durableCursorsOf([
      {
        file: "apps/server/src/memory/x.ts",
        source: "syncFile(db, file, Row, apply);",
      },
    ])
  ).toEqual({});
  expect(
    overBaselineOf(
      countsOf(WHOLE_MATTER_LOG, [
        {
          file: "apps/server/src/memory/corrections/delete-from-memory.ts",
          source: "readMatterLog(f); readMatterLog(g);",
        },
      ])
    )
  ).toEqual({ "apps/server/src/memory/corrections/delete-from-memory.ts": 2 });
});
