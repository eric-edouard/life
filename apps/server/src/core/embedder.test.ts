import { afterAll, expect, test } from "bun:test";

import { z } from "zod";

import {
  EMBEDDER_DIMENSIONS,
  embedderAt,
  float16BytesOf,
  float16VectorOf,
  nearestGroups,
  nearestGroupsUnit,
} from "./embedder";

// A stand-in for llama-server's /v1/embeddings: records each input, answers vectors of `dimensions`.
const inputs: string[] = [];
let dimensions = EMBEDDER_DIMENSIONS;
const server = Bun.serve({
  fetch: async (req) => {
    const { input } = z
      .object({ input: z.array(z.string()) })
      .parse(await req.json());
    inputs.push(...input);
    return Response.json({
      data: input.map((_, index) => ({
        embedding: Array.from({ length: dimensions }, () => 0.1),
        index,
      })),
    });
  },
  port: 0,
});
afterAll(() => server.stop());

test("a long text is cut by bytes to what one of the embedder's slots holds, never inside a character", async () => {
  const [vector] = await embedderAt(server.url.href).embed(
    ["ก".repeat(6000), "a🫡".repeat(2000)],
    "passage"
  );
  expect(vector).toHaveLength(EMBEDDER_DIMENSIONS);
  for (const input of inputs.slice(-2)) {
    const bytes = new TextEncoder().encode(input).length;
    expect(bytes).toBeLessThanOrEqual(2040);
    expect(bytes).toBeGreaterThan(2036);
  }
  const last = inputs.at(-1) ?? "";
  expect(last.endsWith("a") || last.endsWith("🫡")).toBe(true);
});

test("a vector of another length is refused", async () => {
  dimensions = 1536;
  await expect(
    embedderAt(server.url.href).embed(["hello"], "query")
  ).rejects.toThrow();
  dimensions = EMBEDDER_DIMENSIONS;
});

test("nearestGroupsUnit matches nearestGroups on unit Float16 vectors and rejects zero/non-finite queries", () => {
  const norm = (v: number[]) => {
    const len = Math.hypot(...v);
    return v.map((x) => x / len);
  };
  const unitFloat16 = (v: number[]) => float16VectorOf(float16BytesOf(norm(v)));
  const items: [readonly [number, string][], ArrayLike<number>][] = [
    [[[0, "exact"]], unitFloat16([1, 0, 0, 0])],
    [[[0, "above"]], unitFloat16([0.26, 0.9656, 0, 0])],
    [[[0, "below"]], unitFloat16([0.24, 0.9708, 0, 0])],
    [
      [
        [1, "shared"],
        [0, "mid"],
      ],
      unitFloat16([0.6, 0.8, 0, 0]),
    ],
  ];
  const nonUnitQuery = [4, 0, 0, 0];
  expect(nearestGroupsUnit(nonUnitQuery, items, 2)).toEqual(
    nearestGroups(nonUnitQuery, items, 2)
  );
  expect(nearestGroupsUnit([0, 0, 0, 0], items, 2)).toEqual([[], []]);
  expect(nearestGroupsUnit([Number.NaN, 1, 0, 0], items, 2)).toEqual([[], []]);
  expect(
    nearestGroupsUnit([Number.POSITIVE_INFINITY, 0, 0, 0], items, 2)
  ).toEqual([[], []]);
});
