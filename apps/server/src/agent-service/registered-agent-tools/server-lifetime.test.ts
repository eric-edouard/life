import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { buildServer } from "../../host/http/mcp";
import type { LifeServer } from "../../host/http/mcp-tool";
import { compiledToolOf, lifeServerOf, tool } from "../../host/http/mcp-tool";
import { register } from "../assignments/assignment-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { registeredAgentToolServer } from "./agent-tool-mcp";

// server-lifetime: a request's server is a shell (the SDK's stateless transport wants one per request); what a tool's
// definition fixes (its strict input, the schema clients list) is compiled once per process, and its lazy page is not.

const TARGET = { target: "draft-2020-12" } as const;
const SOME_TOOLS = 3;

/** Each registered tool's listed input schema on `server`, by name. */
const schemasOf = (server: LifeServer): Map<string, unknown> =>
  new Map(
    Object.entries(
      z
        .record(z.string(), z.unknown())
        .parse(Reflect.get(server.mcp, "_registeredTools"))
    ).map(([name, t]) => [
      name,
      t instanceof Object ? Reflect.get(t, "inputSchema") : undefined,
    ])
  );

/** The tools whose schema a second server of `make` made again (none when compiled once), and how many it has. */
const remadeOf = (make: () => LifeServer): [string[], boolean] => {
  const [first, second] = [schemasOf(make()), schemasOf(make())];
  return [
    [...first].filter(([n, s]) => second.get(n) !== s).map(([n]) => n),
    first.size > SOME_TOOLS,
  ];
};

/** A made-up read whose tool page counts the times it was made, on a server of its own. */
const pagesOf = (): (string | undefined)[] => {
  let n = 0;
  const def = {
    access: "read" as const,
    input: z.object({}),
    name: "read_test_page",
    run: (): Promise<string> => Promise.resolve<string>("ok"),
    says: [
      "A made-up read.",
      (): string => {
        n += 1;
        return `page ${n}`.padEnd(301);
      },
    ] as const,
  };
  return [0, 1].map(() => {
    const server = lifeServerOf(
      "connector",
      new McpServer({ name: "t", version: "1" })
    );
    tool(server, def);
    return server.pages.get(def.name);
  });
};

describe("server-lifetime", () => {
  it("compiles each connector tool once across per-request servers", () => {
    expect(remadeOf(() => buildServer("connector"))).toStrictEqual([[], true]);
    expect(remadeOf(() => buildServer("reads"))).toStrictEqual([[], true]);
  });

  it("compiles each registered agent tool once across per-request servers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-lifetime-"));
    const agentService = {
      db: openAgentServiceStore(join(dir, "agent-service.sqlite")),
      runtimes: { fake: fakeRuntime().runtime },
    };
    const id = register(agentService, { brief: "Test brief", runtime: "fake" });
    const grant = {
      agentId: id,
      assignmentId: "asg_test",
      key: "trn_test",
      power: "full" as const,
      traceId: "trace_test",
      turnId: 1,
    };
    expect(
      remadeOf(() => registeredAgentToolServer(agentService, id, grant))
    ).toStrictEqual([[], true]);
    // Neither server a turn reaches says its list changes: Claude then keeps no stream open after the turn.
    for (const server of [
      registeredAgentToolServer(agentService, id, grant),
      registeredAgentToolServer(agentService, id, { ...grant, power: "reads" }),
      buildServer("reads"),
      buildServer("connector"),
    ]) {
      expect(server.mcp.server.getCapabilities().tools).toStrictEqual({
        listChanged: false,
      });
    }
  });

  it("lists a compiled schema's JSON made once", () => {
    const { schema } = compiledToolOf({ input: z.object({ q: z.string() }) });
    const json = schema["~standard"].jsonSchema;
    expect(json.input(TARGET)).toBe(json.input(TARGET));
  });

  it("reads a lazy tool page per request, never compiled", () => {
    expect(pagesOf()).toStrictEqual([
      "page 1".padEnd(301),
      "page 2".padEnd(301),
    ]);
  });
});
