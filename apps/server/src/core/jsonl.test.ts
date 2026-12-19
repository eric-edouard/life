import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  appendJsonl,
  parseJsonlLines,
  parseLenientJsonlLines,
  readAppended,
} from "./jsonl";

test("strict stored lines reject corruption and unknown keys; only explicit lenient queues skip invalid rows", () => {
  const schema = z.object({ id: z.string() }).strict();
  const lines = ['{"id":"made-up"}', '{"id":', '{"id":"invalid","extra":true}'];
  expect(() => parseJsonlLines(lines, schema)).toThrow();
  expect(parseLenientJsonlLines(lines, schema)).toEqual([{ id: "made-up" }]);
  expect(parseJsonlLines(["", '{"id":"made-up"}'], schema)).toEqual([
    { id: "made-up" },
  ]);
});

test("readAppended evicts its cached accumulator if add throws partway through a batch", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-jsonl-fold-"));
  const file = join(dir, "rows.jsonl");
  const schema = z.object({ id: z.string() }).strict();
  let failOn: string | null = null;
  const start = () => [] as string[];
  const add = (acc: string[], row: { id: string }) => {
    if (row.id === failOn) {
      throw new Error(`boom:${row.id}`);
    }
    acc.push(row.id);
  };
  try {
    appendJsonl(file, schema, [{ id: "r1" }]);
    expect(readAppended(file, schema, start, add)).toEqual(["r1"]);

    // Append a 2-row batch where r2 mutates acc before r3 throws.
    appendJsonl(file, schema, [{ id: "r2" }, { id: "r3" }]);
    failOn = "r3";
    expect(() => readAppended(file, schema, start, add)).toThrow("boom:r3");

    // Next read rebuilds cleanly from offset 0 without duplicating r2.
    failOn = null;
    expect(readAppended(file, schema, start, add)).toEqual(["r1", "r2", "r3"]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
