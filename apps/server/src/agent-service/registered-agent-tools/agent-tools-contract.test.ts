import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentToolUrlsAt,
  DOOR_PATH,
  parseSpendingAnswer,
} from "../../core/agent-tool-wire";
import { clock } from "../../core/clock";
import { register } from "../assignments/assignment-writes";
import { issueTurnCredential } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { on, seeding } from "../test-support/test-agent-service";
import { agentToolRequestHandler } from "./agent-tool-server";

// The agent tool contract (`agent-tool-wire.ts`): the agent service parses each body and its callers (the T3 tool bridge, the in-turn spending check) each answer with the same parsers, and
// every agent tool server path the agent service serves is one the wire names. Made-up agents.

const dir = await mkdtemp(join(tmpdir(), "life-door-contract-"));
const agentService: AgentService = {
  db: openAgentServiceStore(join(dir, "agent-service.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};
const fetchAgentTool = agentToolRequestHandler(agentService);

/** One `POST` to agent `id`'s agent tool server path `path` with body `body`, under its live turn credential. */
const post = (
  path: string,
  id: string,
  key: string,
  body: unknown
): Promise<Response> =>
  fetchAgentTool(
    new Request(`http://127.0.0.1/${path}/${id}`, {
      body: JSON.stringify(body),
      headers: { authorization: `Bearer ${key}` },
      method: "POST",
    })
  );

const turnKeyFor = (id: string): string => {
  const assignment = on(agentService, id).id;
  const { lastInsertRowid } = seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'first turn', ?)",
    [id, assignment, clock().toISOString()]
  );
  return issueTurnCredential(agentService.db, {
    agentId: id,
    assignmentId: assignment,
    power: "full",
    turnId: Number(lastInsertRowid),
  }).key;
};

const OK = 200;
const NOT_A_BODY = 400;
/** A wire that drops `spending` while the agent service serves it: the rejecting fixture. */
const WITHOUT_SPENDING = /^\/(?:mcp|reads)\/agt_[0-9a-f]+$/u;
const MCP = "http://127.0.0.1:4317/mcp/agt_0a1b";

/** The agent tool server paths an agent service serves that the wire's `pattern` does not name. */
const unnamedOf = (pattern: RegExp, served: readonly string[]): string[] =>
  served.filter((p) => !pattern.test(`/${p}/agt_0a`));

describe("the agent tool contract", () => {
  it("door-contract: the agent service answers each body the wire parses, with an answer its callers parse", async () => {
    const id = register(agentService, {
      brief: "Test brief",
      folder: dir,
      runtime: "fake",
    });
    const key = turnKeyFor(id);
    const spend = await post("spending", id, key, { usd: 0 });
    expect(spend.status).toBe(OK);
    expect(parseSpendingAnswer(await spend.json())).toBeDefined();
    // A spend that is not one is refused alike.
    expect((await post("spending", id, key, { usd: -1 })).status).toBe(
      NOT_A_BODY
    );
  });

  it("door-contract: every path the agent service serves is named on the wire", () => {
    const served = ["mcp", "reads", "spending"];
    expect(unnamedOf(DOOR_PATH, served)).toStrictEqual([]);
    // Rejecting fixture: a wire that drops `spending` while the agent service serves it.
    expect(unnamedOf(WITHOUT_SPENDING, served)).toStrictEqual(["spending"]);
  });

  it("door-contract: the agent tool server's URLs are built in one place, the same as before", () => {
    const urls = agentToolUrlsAt(MCP);
    expect(urls?.reads).toBe(MCP.replace("/mcp/", "/reads/"));
    expect(urls?.spending).toBe(MCP.replace("/mcp/", "/spending/"));
    expect(urls?.mcp).toBe(MCP);
  });
});
