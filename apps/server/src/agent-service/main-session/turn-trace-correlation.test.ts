import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { recentEvents } from "../../core/log";
import { setSettings } from "../../core/settings";
import { INDEX } from "../../memory/store/memory-paths";
import { buildIndex } from "../../test-data/build-index";
import {
  verdict as unitVerdict,
  unit as voiceUnit,
} from "../../test-data/record-fixtures";
import type { Agent, Runtime } from "../contracts/contract";
import { agentToolRequestHandler } from "../registered-agent-tools/agent-tool-server";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { askLife } from "./main-session";

const TRACE_HEX = /^[0-9a-f]{16}$/u;
const LOG_LOOKBACK_DAYS = 5;

const callReadsEndpoint = (
  handler: ReturnType<typeof agentToolRequestHandler>,
  agentId: string,
  token: string,
  tool: string,
  args: Record<string, unknown>
): Promise<Response> =>
  handler(
    new Request(`http://127.0.0.1/reads/${agentId}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: args, name: tool },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );

const seedTraceUnit = (): void => {
  const u = voiceUnit({
    date: "2026-12-16",
    end: "2026-12-16T09:10:00Z",
    id: "unit_000000000777",
    start: "2026-12-16T09:00:00Z",
    title: "Synthetic trace correlation note",
  });
  buildIndex(
    [],
    INDEX,
    {
      corrections: [],
      live: new Set([u.id]),
      retired: new Map(),
      standing: new Map(),
    },
    [{ unit: u, verdict: unitVerdict(u, { topics: ["trace"] }) }]
  );
};

const collectCorrelatedLogSpans = async (
  traceId: string
): Promise<{ ops: Set<string>; tools: Set<string> }> => {
  const spanRows = (
    await recentEvents<Record<string, unknown>>(LOG_LOOKBACK_DAYS, "perf.span")
  ).filter((r) => r.traceId === traceId);
  const mcpRows = (
    await recentEvents<Record<string, unknown>>(LOG_LOOKBACK_DAYS, "mcp.call")
  ).filter((r) => r.traceId === traceId);
  return {
    ops: new Set(
      spanRows
        .map((r) => (typeof r.op === "string" ? r.op : ""))
        .filter(Boolean)
    ),
    tools: new Set(
      mcpRows
        .map((r) => (typeof r.tool === "string" ? r.tool : ""))
        .filter(Boolean)
    ),
  };
};

const runReadsDuringTurn = async (
  handler: ReturnType<typeof agentToolRequestHandler>,
  agent: Agent,
  readStatuses: boolean[]
): Promise<void> => {
  const token = agent.agentToolConnection.key;
  const r1 = await callReadsEndpoint(handler, agent.id, token, "read_day", {
    date: "2026-12-16",
    view: "summary",
  });
  readStatuses.push(r1.ok);
  await r1.text();
  const r2 = await callReadsEndpoint(handler, agent.id, token, "search", {
    query: "Synthetic trace correlation",
  });
  readStatuses.push(r2.ok);
  await r2.text();
};

const runTraceTurn = async () => {
  const dir = await mkdtemp(join(tmpdir(), "trace-turn-"));
  seedTraceUnit();
  const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
  let capturedAgent: Agent | undefined;
  let handler: ReturnType<typeof agentToolRequestHandler>;
  const connectorReads = await import("../runtimes/connector-reads");
  const readingSpy = spyOn(connectorReads, "isReadingThisLife").mockReturnValue(
    true
  );
  const readStatuses: boolean[] = [];
  const runtime: Runtime = {
    ...fakeRuntime().runtime,
    talk: async (agent, _session, _message, onUpdate) => {
      capturedAgent = agent;
      await runReadsDuringTurn(handler, agent, readStatuses);
      onUpdate({
        kind: "words",
        text: 'Found it.\n```life:items\n{"refs":["unit_000000000777"]}\n```\n',
      });
      return {
        begun: Promise.resolve(),
        ended: Promise.resolve({ ok: true }),
        link: "fake://main-1",
        ref: "main-1",
      };
    },
  };
  const service: AgentService = { db, runtimes: { pi: runtime } };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  handler = agentToolRequestHandler(service);
  try {
    const answer = await askLife(
      service,
      { key: "trace-ask-1", words: "Check synthetic trace note" },
      () => undefined
    );
    return { answer, capturedAgent, readStatuses };
  } finally {
    readingSpy.mockRestore();
    setSettings({ agentService: undefined });
    db.close();
    await rm(dir, { force: true, recursive: true });
    await rm(INDEX, { force: true });
  }
};

describe("end-to-end managed turn trace correlation", (): void => {
  test("one ephemeral traceId connects claim, /reads, search worker, block check, and settlement", async (): Promise<void> => {
    const { answer, capturedAgent, readStatuses } = await runTraceTurn();
    expect(answer.kind).toBe("reply");
    expect(readStatuses).toStrictEqual([true, true]);
    const traceId = capturedAgent?.agentToolConnection.traceId;
    expect(traceId).toMatch(TRACE_HEX);
    if (!(capturedAgent && typeof traceId === "string" && traceId !== "")) {
      throw new Error("missing turn traceId");
    }
    const { ops, tools } = await collectCorrelatedLogSpans(traceId);
    expect(ops.has("main-session.turn.claim")).toBe(true);
    expect(ops.has("agent-tool-server.reads")).toBe(true);
    expect(ops.has("search.worker.roundtrip")).toBe(true);
    expect(ops.has("main-session.block-check")).toBe(true);
    expect(ops.has("main-session.turn.settle")).toBe(true);
    expect(tools.has("read_day")).toBe(true);
    expect(tools.has("search")).toBe(true);
  });
});
