import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SCHEMA } from "@life/server/src/agent-service-reads/agent-service-schema";
import { registeredAgentToolServer } from "@life/server/src/agent-service/registered-agent-tools/agent-tool-mcp";
import { tool } from "@life/server/src/host/http/mcp-tool";
import { OWNER_REQUESTS } from "@life/server/src/memory/store/memory-paths";
import { z } from "zod";

import { UNAVAILABLE } from "./turn-replay-hook";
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

const ToolsListResponse = z.object({
  result: z.object({
    tools: z
      .object({
        _meta: z.record(z.string(), z.unknown()).optional(),
        description: z.string().optional(),
        name: z.string(),
      })
      .array(),
  }),
});

const LogEntrySchema = z.object({
  source: z.string(),
  tool: z.string(),
  ts: z.number(),
});

function makeSyntheticAgentDb(
  dir: string,
  role: "main" | null
): {
  agentDbPath: string;
  agentId: string;
  assignmentId: string;
  turnId: number;
} {
  const agentDbPath = join(dir, "agent-service.sqlite");
  const db = new Database(agentDbPath);
  db.exec(SCHEMA);
  const agentId = role === "main" ? "agt_000000000001" : "agt_a1b2c3d4e5f6";
  const assignmentId = "asg_test00000001";
  const turnId = 42;
  const now = "2027-01-01T10:00:00.000Z";
  db.query(
    `INSERT INTO agent (id, name, role, runtime, brief, folder, status, created_at)
     VALUES (?, ?, ?, 'claude', 'Test brief', ?, 'active', ?)`
  ).run(agentId, role === "main" ? "Ask Life" : "Worker", role, dir, now);
  db.query(
    `INSERT INTO assignment (id, agent_id, matter_id, opened_at, opened_by, wait_until)
     VALUES (?, ?, ?, ?, 'owner', ?)`
  ).run(
    assignmentId,
    agentId,
    role === "main" ? null : "matter_00000001",
    now,
    role === "main" ? "2099-01-01T00:00:00.000Z" : null
  );
  db.query(
    `INSERT INTO turn (id, agent_id, assignment_id, cause, started_at, matter_id)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    turnId,
    agentId,
    assignmentId,
    role === "main" ? "main_ask" : "answer",
    now,
    role === "main" ? null : "matter_00000001"
  );
  db.close();
  return { agentDbPath, agentId, assignmentId, turnId };
}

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

async function rpcList(url: string) {
  const res = await fetch(url, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "tools/list",
      params: {},
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return ToolsListResponse.parse(await res.json());
}

describe("turn-replay MCP server", () => {
  test("lists real production tools with _meta, validates write schemas, preserves connector refusals, and hides replay tells", async () => {
    const dir = makeTemp("mcp-real-");
    const clockFile = join(dir, "clock");
    writeFileSync(clockFile, "2027-01-01T10:00:00.000Z", "utf8");
    const prevClock = process.env.LIFE_REPLAY_CLOCK;
    process.env.LIFE_REPLAY_CLOCK = clockFile;

    const { agentDbPath, agentId, assignmentId, turnId } = makeSyntheticAgentDb(
      dir,
      "main"
    );
    const logPath = join(dir, "mcp-calls.jsonl");
    const server = await startReplayMcpServer({
      agentDbPath,
      agentId,
      assignmentId,
      logPath,
      matterId: null,
      power: "full",
      recorded: [
        {
          input: { title: "Approve quote" },
          output: '{"id":"req_a1b2c3d4e5f6","status":"open"}',
          tool: "mcp__agent_service__submit_request_for_owner",
        },
      ],
      turnId,
      usedIndicesPath: join(dir, "used.json"),
    });

    try {
      // Production tools/list includes role-appropriate tools, _meta, and no "mock"/"replay" wording.
      const listed = await rpcList(server.agentServiceUrl);
      const names = listed.result.tools.map((t) => t.name);
      expect(names).toContain("forward_owner_ask_to_agent");
      expect(names).toContain("submit_request_for_owner");
      expect(names).not.toContain("report_work_result"); // worker-only tool excluded from main
      for (const t of listed.result.tools) {
        expect((t.description ?? "").toLowerCase()).not.toContain("mocked");
        expect((t.description ?? "").toLowerCase()).not.toContain("replay");
      }
      const alwaysLoaded = listed.result.tools.filter(
        (t) => t._meta?.["anthropic/alwaysLoad"] === true
      );
      expect(alwaysLoaded.length).toBeGreaterThan(0);

      // A copy whose stores can't be read is named before any model call.
      expect(await server.brokenReadOf()).toBeUndefined();
      const requests = existsSync(OWNER_REQUESTS)
        ? readFileSync(OWNER_REQUESTS, "utf8")
        : "";
      writeFileSync(OWNER_REQUESTS, `${requests}{"kind":"asked"}\n`, "utf8");
      try {
        expect(await server.brokenReadOf()).toContain("read_");
      } finally {
        writeFileSync(OWNER_REQUESTS, requests, "utf8");
      }

      // 1. Recorded result wins first.
      const r1 = await rpcCall(
        server.agentServiceUrl,
        "submit_request_for_owner",
        { title: "Approve quote" }
      );
      expect(r1.result.content[0]?.text).toBe(
        '{"id":"req_a1b2c3d4e5f6","status":"open"}'
      );

      // 2. Invalid write args return production refusal text and log `refused`.
      const rInvalid = await rpcCall(
        server.agentServiceUrl,
        "forward_owner_ask_to_agent",
        { bogus_arg: 123 }
      );
      expect(rInvalid.result.isError).toBe(true);
      expect(rInvalid.result.content[0]?.text).toContain("Invalid arguments:");

      // 3. Valid write args record intent and return a clean production-shaped receipt.
      const rValid = await rpcCall(
        server.agentServiceUrl,
        "forward_owner_ask_to_agent",
        {
          agent: "agt_a1b2c3d4e5f6",
          context: "Owner asked to check delivery status.",
          said: "Check delivery status for me",
        }
      );
      const receipt = rValid.result.content[0]?.text ?? "";
      expect(receipt).toContain('"forwarded":true');
      expect(rValid.result.isError).toBeUndefined();
      expect(receipt.toLowerCase()).not.toContain("replay");
      expect(receipt.toLowerCase()).not.toContain("mock");

      // 4. Connector refusal (invalid args to a real read tool) stays visible as `refused`.
      const rReadRefusal = await rpcCall(server.readsUrl, "fetch", {
        bogus_field: true,
      });
      expect(rReadRefusal.result.isError).toBe(true);
      expect(rReadRefusal.result.content[0]?.text).not.toBe(UNAVAILABLE);
      expect(rReadRefusal.result.content[0]?.text).toContain(
        "Unknown argument"
      );

      // A read that reaches live accounts never runs, listed or not.
      const rLive = await rpcCall(server.readsUrl, "read_integrations", {});
      expect(rLive.result.content[0]?.text).toBe(UNAVAILABLE);

      // 5. Unknown tool returns UNAVAILABLE and logs `unrecorded`.
      const rUnknown = await rpcCall(
        server.agentServiceUrl,
        "nonexistent_tool",
        {}
      );
      expect(rUnknown.result.isError).toBe(true);
      expect(rUnknown.result.content[0]?.text).toBe(UNAVAILABLE);

      const entries = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((l) => LogEntrySchema.parse(JSON.parse(l)));
      expect(entries.map((e) => `${e.tool}:${e.source}`)).toEqual([
        "mcp__agent_service__submit_request_for_owner:recorded",
        "mcp__agent_service__forward_owner_ask_to_agent:refused",
        "mcp__agent_service__forward_owner_ask_to_agent:write-intent",
        "mcp__life_connector__fetch:refused",
        "mcp__life_connector__read_integrations:unrecorded",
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

  test("never executes an unknown or newly added write tool handler (defaults to intent)", async () => {
    const dir = makeTemp("mcp-no-exec-");
    const clockFile = join(dir, "clock");
    writeFileSync(clockFile, "2027-01-01T10:00:00.000Z", "utf8");
    const prevClock = process.env.LIFE_REPLAY_CLOCK;
    process.env.LIFE_REPLAY_CLOCK = clockFile;

    const { agentDbPath, agentId, assignmentId, turnId } = makeSyntheticAgentDb(
      dir,
      null
    );
    let executed = false;
    const logPath = join(dir, "mcp-calls.jsonl");
    const server = await startReplayMcpServer(
      {
        agentDbPath,
        agentId,
        assignmentId,
        logPath,
        matterId: "matter_00000001",
        power: "full",
        recorded: [],
        turnId,
        usedIndicesPath: join(dir, "used.json"),
      },
      {
        buildAgentServer: (svc, id, grant) => {
          const s = registeredAgentToolServer(svc, id, grant);
          tool(s, {
            access: "write",
            input: z.object({ target: z.string() }),
            name: "brand_new_write_tool",
            run: () => {
              executed = true;
              throw new Error("MUST NEVER EXECUTE");
            },
            says: "A newly added write tool.",
          });
          return s;
        },
      }
    );

    try {
      const res = await rpcCall(
        server.agentServiceUrl,
        "brand_new_write_tool",
        { target: "x" }
      );
      expect(executed).toBe(false);
      expect(res.result.isError).toBeUndefined();
      expect(res.result.content[0]?.text).toBe('{"ok":true}');

      // A batch could hide a call: refused whole, on both servers.
      for (const url of [server.agentServiceUrl, server.readsUrl]) {
        const batch = await fetch(url, {
          body: JSON.stringify([
            {
              id: 1,
              jsonrpc: "2.0",
              method: "tools/call",
              params: {
                arguments: { target: "x" },
                name: "brand_new_write_tool",
              },
            },
          ]),
          headers: { "content-type": "application/json" },
          method: "POST",
        });
        expect(batch.status).toBe(400);
      }
      expect(executed).toBe(false);

      const entries = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((l) => LogEntrySchema.parse(JSON.parse(l)));
      expect(entries.map((e) => `${e.tool}:${e.source}`)).toEqual([
        "mcp__agent_service__brand_new_write_tool:write-intent",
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
