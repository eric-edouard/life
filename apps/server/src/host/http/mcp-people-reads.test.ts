import { expect, test } from "bun:test";

import { z } from "zod";

import { rpc, token } from "../../test-data/connector/mcp-test-harness";

// The People tab's pictures.

const GRAN_PICTURE = "00000000000000000000000000000a02";
const ToolReply = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })).min(1),
    isError: z.boolean(),
  }),
});

test("people's pictures go to any app he paired, never to a paired agent", async () => {
  const raw: unknown = (
    await rpc(await token(), "tools/call", {
      arguments: { ids: [GRAN_PICTURE] },
      name: "read_people_and_organization_pictures",
    })
  ).json;
  const { result } = ToolReply.parse(raw);
  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain("paired as an agent");
});
