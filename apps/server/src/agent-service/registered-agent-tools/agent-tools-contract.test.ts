import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentToolUrlsAt,
  DOOR_PATH,
  parseGuardAnswer,
  parseGuardBody,
  parseSpendingAnswer,
} from "../../../../claude-plugin/agent-tool-wire";
import { register } from "../assignments/assignment-writes";
import { agentToolConnectionOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { agentToolRequestHandler } from "./agent-tool-server";

// The agent tool contract (`agent-tool-wire.ts`): the agent service parses each body and the plugin each answer with the same parsers, and
// every agent tool server path the agent service serves is one the wire names. Made-up agents.

const dir = await mkdtemp(join(tmpdir(), "life-door-contract-"));
const agentService: AgentService = {
  db: openAgentServiceStore(join(dir, "desk.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};
const fetchAgentTool = agentToolRequestHandler(agentService);

/** One `POST` to agent `id`'s agent tool server path `path` with body `body`, under its key. */
const post = (path: string, id: string, body: unknown): Promise<Response> =>
  fetchAgentTool(
    new Request(`http://127.0.0.1/${path}/${id}`, {
      body: JSON.stringify(body),
      headers: { authorization: `Bearer ${agentToolConnectionOf(id).key}` },
      method: "POST",
    })
  );

const OK = 200;
const NOT_A_BODY = 400;
/** A wire that drops `spending` while the agent service serves it: the rejecting fixture. */
const WITHOUT_SPENDING = /^\/(?:mcp|reads|guard)\/agt_[0-9a-f]+$/u;
/** A guard call as its hook sends it, and the same with its field renamed (`toolName`). */
const CALL = JSON.parse('{"tool_input":{},"tool_name":"Read"}');
const RENAMED = JSON.parse('{"tool_input":{},"toolName":"Read"}');
const MCP = "http://127.0.0.1:4317/mcp/agt_0a1b";

/** The agent tool server paths an agent service serves that the wire's `pattern` does not name. */
const unnamedOf = (pattern: RegExp, served: readonly string[]): string[] =>
  served.filter((p) => !pattern.test(`/${p}/agt_0a`));

describe("the agent tool contract", () => {
  it("door-contract: the agent service answers each body the wire parses, with an answer the plugin parses", async () => {
    const id = register(agentService, {
      brief: "Test brief",
      folder: dir,
      runtime: "fake",
    });
    const guard = await post("guard", id, CALL);
    expect(guard.status).toBe(OK);
    expect(parseGuardAnswer(await guard.json())).toBeDefined();
    const spend = await post("spending", id, { usd: 0 });
    expect(spend.status).toBe(OK);
    expect(parseSpendingAnswer(await spend.json())).toBeDefined();
    // A renamed field (`toolName`) is no call on either side: the plugin's parser and the agent service refuse it alike.
    expect(parseGuardBody(RENAMED)).toBeUndefined();
    expect((await post("guard", id, RENAMED)).status).toBe(NOT_A_BODY);
  });

  it("door-contract: every path the agent service serves is named on the wire", () => {
    const served = ["guard", "mcp", "reads", "spending"];
    expect(unnamedOf(DOOR_PATH, served)).toStrictEqual([]);
    // Rejecting fixture: a wire that drops `spending` while the agent service serves it.
    expect(unnamedOf(WITHOUT_SPENDING, served)).toStrictEqual(["spending"]);
  });

  it("door-contract: the agent tool server's URLs are built in one place, the same as before", () => {
    const urls = agentToolUrlsAt(MCP);
    expect(urls?.reads).toBe(MCP.replace("/mcp/", "/reads/"));
    expect(urls?.spending).toBe(MCP.replace("/mcp/", "/spending/"));
    expect(urls?.guard).toBe(MCP.replace("/mcp/", "/guard/"));
    expect(urls?.mcp).toBe(MCP);
  });
});
