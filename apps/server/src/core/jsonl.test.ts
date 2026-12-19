import { expect, test } from "bun:test";

import { z } from "zod";

import { parseJsonlLines, parseLenientJsonlLines } from "./jsonl";

test("strict stored lines reject corruption and unknown keys; only explicit lenient queues skip invalid rows", () => {
  const schema = z.object({ id: z.string() }).strict();
  const lines = ['{"id":"made-up"}', '{"id":', '{"id":"invalid","extra":true}'];
  expect(() => parseJsonlLines(lines, schema)).toThrow();
  expect(parseLenientJsonlLines(lines, schema)).toEqual([{ id: "made-up" }]);
  expect(parseJsonlLines(["", '{"id":"made-up"}'], schema)).toEqual([
    { id: "made-up" },
  ]);
});
