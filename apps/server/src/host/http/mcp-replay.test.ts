import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { rowsOf } from "../../core/jsonl";
import { REPLAY_INTENTS } from "../../core/replay";
import { Intent } from "../../core/replay-intent";
import { CONNECTOR_WRITES } from "../../core/write-allowlists";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { CONNECTOR_TOOLS } from "./mcp";
import { boundedByClockOf, RECORDED } from "./mcp-tool";

const AT = "2026-11-20T08:00:00.000Z";
const dir = mkdtempSync(join(tmpdir(), "replay-"));

beforeAll(() => {
  writeFileSync(join(dir, "clock"), AT);
  process.env.LIFE_REPLAY_CLOCK = join(dir, "clock");
  rmSync(REPLAY_INTENTS, { force: true });
});
afterAll(() => {
  delete process.env.LIFE_REPLAY_CLOCK;
  rmSync(REPLAY_INTENTS, { force: true });
  rmSync(dir, { force: true, recursive: true });
});

const ToolReply = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })).min(1),
  }),
});

test("in a replayed copy every connector write is kept as an intent, as sent, and never done", async () => {
  const bearer = await token({});
  const phoneBearer = await token({
    agent: undefined,
    client_id: "phone",
    phone: true,
  });
  const phoneOnly = new Set(
    CONNECTOR_TOOLS.filter((t) => t.ownerAppOnly).map((t) => t.name)
  );
  for (const name of CONNECTOR_WRITES) {
    const raw: unknown = (
      await rpc(phoneOnly.has(name) ? phoneBearer : bearer, "tools/call", {
        arguments: { said: "x" },
        name,
      })
    ).json;
    expect(ToolReply.parse(raw).result.content[0]?.text).toBe(RECORDED);
  }
  expect(rowsOf(REPLAY_INTENTS, Intent)).toEqual(
    CONNECTOR_WRITES.map((tool) => ({
      ...(phoneOnly.has(tool) ? {} : { agent: "Orbit" }),
      args: { said: "x" },
      at: AT,
      tool,
    }))
  );
});

test("a read past the replay's clock is brought back to it; earlier ones and other arguments stay", () => {
  const now = new Date(AT);
  expect(
    boundedByClockOf(
      {
        before: "2026-12-01T00:00:00Z",
        from: "2026-11-19",
        id: "2026-12-02",
        limit: 5,
        to: "2026-12-03",
        until: "2026-11-20T07:00:00Z",
      },
      now,
      "2026-11-20"
    )
  ).toEqual({
    before: AT,
    from: "2026-11-19",
    id: "2026-12-02",
    limit: 5,
    to: "2026-11-20",
    until: "2026-11-20T07:00:00Z",
  });
});
