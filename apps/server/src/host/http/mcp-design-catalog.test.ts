import { expect, test } from "bun:test";

import { z } from "zod";

import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";

// `read_design_catalog` over the connector: what the phone draws, as data.

const ToolReply = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })).min(1),
    isError: z.boolean(),
  }),
});
const CatalogBody = z
  .object({
    basics: z.record(z.string(), z.unknown()).optional(),
    unchanged: z.boolean().optional(),
    version: z.string(),
  })
  .loose();

test("read_design_catalog is conditional and has no write arguments", async () => {
  const bearer = await token();
  const read = async (args: object) => {
    const raw: unknown = (
      await rpc(bearer, "tools/call", {
        arguments: args,
        name: "read_design_catalog",
      })
    ).json;
    const { result } = ToolReply.parse(raw);
    expect(result.isError).toBe(false);
    return CatalogBody.parse(JSON.parse(result.content[0]?.text ?? ""));
  };
  const first = await read({});
  expect(first.basics?.["greeting.size"]).toBe("48");
  expect(first.basics?.["owner.alignment"]).toBe("right");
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
