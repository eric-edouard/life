import { describe, expect, test as it } from "bun:test";

import { z } from "zod";

import { parseJsonWith } from "./json";

const NOT_JSON = /not JSON/u;
const LABELED = /test:/u;

describe("parseJsonWith", () => {
  it("regression case source-json-shape-validated: drifted external JSON is rejected", () => {
    const schema = z.object({ id: z.string() });
    expect(parseJsonWith('{"id":"ok"}', schema, "test")).toStrictEqual({
      id: "ok",
    });
    expect(() => parseJsonWith("not json", schema, "test")).toThrow(NOT_JSON);
    expect(() => parseJsonWith('{"id":1}', schema, "test")).toThrow(LABELED);
    expect(() => parseJsonWith('{"nope":true}', schema, "test")).toThrow(
      LABELED
    );
  });
});
