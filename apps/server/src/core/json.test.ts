import { expect, test as it } from "bun:test";
import { z } from "zod";
import { parseJsonWith } from "./json";

it("regression case source-json-shape-validated: drifted external JSON is rejected", () => {
  const schema = z.object({ id: z.string() });
  expect(parseJsonWith('{"id":"ok"}', schema, "test")).toEqual({ id: "ok" });
  expect(() => parseJsonWith("not json", schema, "test")).toThrow(/not JSON/u);
  expect(() => parseJsonWith('{"id":1}', schema, "test")).toThrow(/test:/u);
  expect(() => parseJsonWith('{"nope":true}', schema, "test")).toThrow(
    /test:/u
  );
});
