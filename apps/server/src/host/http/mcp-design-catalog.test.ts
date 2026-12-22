import { expect, test } from "bun:test";

import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";

// `read_design_catalog` over the connector: what the phone draws, as data.

test("read_design_catalog is conditional and has no write arguments", async () => {
  const bearer = await token();
  const read = async (args: object) => {
    const { json } = await rpc(bearer, "tools/call", {
      arguments: args,
      name: "read_design_catalog",
    });
    expect(json.result.isError).toBe(false);
    return JSON.parse(json.result.content[0].text);
  };
  const first = await read({});
  expect(first.basics["greeting.size"]).toBe("48");
  expect(first.basics["owner.alignment"]).toBe("right");
  expect(first).not.toHaveProperty("components");
  expect(first).not.toHaveProperty("draft");
  expect(first).not.toHaveProperty("blocks");
  expect(await read({ ifNot: first.version })).toEqual({
    unchanged: true,
    version: first.version,
  });
  // The shape Kit decodes: one wire fixture, which drifts on either side first.
  expectWire("read_design_catalog", first);
});
