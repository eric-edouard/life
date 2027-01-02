import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { NOT_RECORDED } from "./turn-replay-hook";
import { startReplayMcpServer } from "./turn-replay-mcp";

const temps: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

const RpcResponse = z.object({
  result: z.object({
    content: z.object({ text: z.string() }).array(),
    isError: z.boolean().optional(),
  }),
});

const LogEntrySchema = z.object({
  source: z.string(),
  tool: z.string(),
});

async function rpcCall(
  url: string,
  name: string,
  args: Record<string, unknown>
) {
  const res = await fetch(url, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: args, name },
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return RpcResponse.parse(await res.json());
}

describe("turn-replay MCP mocks", () => {
  test("serves recorded -> write-intent -> unrecorded in order and logs every call", async () => {
    const dir = makeTemp("mcp-mock-");
    const clockFile = join(dir, "clock");
    writeFileSync(clockFile, "2027-01-01T10:00:00.000Z", "utf8");
    const prevClock = process.env.LIFE_REPLAY_CLOCK;
    process.env.LIFE_REPLAY_CLOCK = clockFile;

    const logPath = join(dir, "mcp-calls.jsonl");
    const server = startReplayMcpServer({
      agentName: "test-agent",
      logPath,
      recorded: [
        {
          input: { title: "Approve quote" },
          output: '{"id":"req_recorded_1","status":"open"}',
          tool: "mcp__agent_service__submit_request_for_owner",
        },
      ],
      role: "worker",
      token: "tok-test",
      usedIndicesPath: join(dir, "used.json"),
    });

    try {
      // 1. Recorded result wins first.
      const r1 = await rpcCall(
        server.agentServiceUrl,
        "submit_request_for_owner",
        {
          title: "Approve quote",
        }
      );
      expect(r1.result.content[0]?.text).toBe(
        '{"id":"req_recorded_1","status":"open"}'
      );

      // 2. Unrecorded write records an intent and returns a real-shaped receipt.
      const r2 = await rpcCall(
        server.agentServiceUrl,
        "forward_owner_ask_to_agent",
        {
          ask: "Check delivery",
        }
      );
      expect(r2.result.isError).toBeUndefined();
      expect(r2.result.content[0]?.text).toContain('"forwarded":true');

      // 3. Unknown tool returns NOT_RECORDED and is counted as unrecorded.
      const r3 = await rpcCall(server.agentServiceUrl, "nonexistent_tool", {});
      expect(r3.result.isError).toBe(true);
      expect(r3.result.content[0]?.text).toBe(NOT_RECORDED);

      const entries = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((l) => LogEntrySchema.parse(JSON.parse(l)));
      expect(entries.map((e) => `${e.tool}:${e.source}`)).toEqual([
        "mcp__agent_service__submit_request_for_owner:recorded",
        "mcp__agent_service__forward_owner_ask_to_agent:write-intent",
        "mcp__agent_service__nonexistent_tool:unrecorded",
      ]);
    } finally {
      await server.close();
      if (prevClock === undefined) {
        delete process.env.LIFE_REPLAY_CLOCK;
      } else {
        process.env.LIFE_REPLAY_CLOCK = prevClock;
      }
    }
  });
});
