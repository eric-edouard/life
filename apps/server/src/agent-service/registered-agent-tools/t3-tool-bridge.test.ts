import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import { z } from "zod";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { HOUR } from "../../core/clock";
import {
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import {
  armT3Tools,
  claimT3Tools,
  disarmT3Tools,
  t3BridgeSecret,
} from "../runtimes/t3/t3-tool-claims";
import { T3_CLAIM_PATH, T3_TOOL_ENV } from "../runtimes/t3/t3-tool-wire";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  ANA,
  advance,
  ahead,
  on,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { agentToolRequestHandler } from "./agent-tool-server";

// The embedded T3's per-turn tool authority, end to end on this side: the real agent tool server, the real stdio
// bridge (`t3-tool-shim.ts`) as T3 starts it, made-up agents and turns. A bridge started for turn A keeps A's credential
// for its life; once A ends, everything it relays is refused, while the bridge the next load starts claims B's and
// works, back to back on the same thread, after the store's credentials are reloaded, and on a server restarted
// under a new bridge secret.

const SHIM = join(import.meta.dir, "..", "runtimes", "t3", "t3-tool-shim.ts");

interface Bridge {
  ask: (id: number, method: string) => Promise<string>;
  stop: () => void;
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0)) {
    s();
  }
});

/** A bridge for `thread`, as T3 starts it: the claim address and secret in its environment, MCP on its stdio. */
function bridgeOf(
  port: number,
  thread: string,
  secret = t3BridgeSecret()
): Bridge {
  const p = Bun.spawn([process.execPath, SHIM], {
    env: {
      BUN_BE_BUN: "1",
      PATH: process.env.PATH ?? "",
      [T3_TOOL_ENV.claimUrl]: `http://127.0.0.1:${port}${T3_CLAIM_PATH}`,
      [T3_TOOL_ENV.door]: "mcp",
      [T3_TOOL_ENV.secret]: secret,
      [T3_TOOL_ENV.thread]: thread,
    },
    stderr: "ignore",
    stdin: "pipe",
    stdout: "pipe",
  });
  const waiting = new Map<number, (line: string) => void>();
  void (async () => {
    let rest = "";
    for await (const chunk of p.stdout) {
      rest += new TextDecoder().decode(chunk);
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const id = RPC_ID.parse(JSON.parse(line)).id;
        if (id !== undefined) {
          waiting.get(id)?.(line);
        }
      }
    }
  })();
  const stop = () => p.kill();
  stops.push(stop);
  return {
    ask: (id, method) =>
      new Promise((resolve) => {
        waiting.set(id, resolve);
        p.stdin.write(
          `${JSON.stringify({
            id,
            jsonrpc: "2.0",
            method,
            params:
              method === "initialize"
                ? {
                    capabilities: {},
                    clientInfo: { name: "t3", version: "0" },
                    protocolVersion: "2025-06-18",
                  }
                : {},
          })}\n`
        );
        p.stdin.flush();
      }),
    stop,
  };
}

const RPC_ID = z.object({ id: z.number().optional() });
const TOOLS_ANSWER = z.object({
  error: z.object({ message: z.string() }).optional(),
  result: z
    .object({ tools: z.array(z.object({ name: z.string() })) })
    .optional(),
});

/** Lists the bridge's tools after its handshake: the tool names, or the refusal's message. */
async function toolsVia(b: Bridge, id: number) {
  await b.ask(id, "initialize");
  const answer = TOOLS_ANSWER.parse(
    JSON.parse(await b.ask(id + 1, "tools/list"))
  );
  return (
    answer.error?.message ??
    answer.result?.tools.map((t) => t.name).join(",") ??
    ""
  );
}

/** A worker's next turn (its first, or woken by its wait's deadline once `isLater`): its id and credential. */
async function nextTurn(
  t: ReturnType<typeof setup>,
  agent: string,
  isLater = false
) {
  if (isLater) {
    advance(2 * HOUR);
  }
  await wakeDue(t.agentService);
  const turn = openTurn(t.agentService.db, agent)?.id ?? 0;
  return {
    key: activeTurnCredentialOf(t.agentService.db, turn)?.key ?? "",
    turn,
  };
}

test("a stale bridge from turn A is refused while turn B's bridge on the same thread works, also after a credential reload and a restart", async () => {
  const t = setup();
  const agent = register(t.agentService, {
    brief: "Test brief",
    folder: t.dir,
    runtime: "fake",
  });
  const server = Bun.serve({
    fetch: (req) => agentToolRequestHandler(t.agentService)(req),
    hostname: "127.0.0.1",
    port: 0,
  });
  stops.push(() => server.stop(true));
  const port = server.port ?? 0;
  const thread = "thread-test-1";

  const a = await nextTurn(t, agent);
  expect(a.key.startsWith("trn_")).toBe(true);
  armT3Tools(thread, agent, a.key);
  const bridgeA = bridgeOf(port, thread);
  expect(await toolsVia(bridgeA, 1)).toContain(
    "set_assignment_wake_conditions"
  );
  // A second bridge for the same arming gets nothing: the turn's credential goes to one bridge per door.
  expect(await toolsVia(bridgeOf(port, thread), 1)).toContain("Not done");

  // Turn A ends (its credential revoked), the thread is disarmed; turn B is armed back to back.
  disarmT3Tools(thread);
  await setAssignmentWakeConditions(t.agentService, on(t.agentService, agent), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(HOUR),
  });
  await t.end(agent);
  expect(openTurn(t.agentService.db, agent)).toBeNull();
  const b = await nextTurn(t, agent, true);
  expect(b.key.startsWith("trn_")).toBe(true);
  expect(b.key).not.toBe(a.key);
  armT3Tools(thread, agent, b.key);
  const bridgeB = bridgeOf(port, thread);
  expect(await toolsVia(bridgeB, 1)).toContain(
    "set_assignment_wake_conditions"
  );
  expect(await toolsVia(bridgeA, 11)).toContain(
    "this turn's authority has ended"
  );
  expect(await toolsVia(bridgeB, 21)).toContain(
    "set_assignment_wake_conditions"
  );

  // The credentials reloaded (the store reopened, as on a helper restart): turn B's old bridge is refused too.
  const reloaded = { ...t.agentService, db: openAgentServiceStore(t.path) };
  const server2 = Bun.serve({
    fetch: (req) => agentToolRequestHandler(reloaded)(req),
    hostname: "127.0.0.1",
    port: 0,
  });
  stops.push(() => server2.stop(true));
  const bridgeB2 = bridgeOf(server2.port ?? 0, thread);
  expect(await toolsVia(bridgeB2, 1)).toContain("Not done");

  // A server restarted under another bridge secret: a bridge with the old secret claims nothing.
  armT3Tools(thread, agent, b.key);
  expect(await toolsVia(bridgeOf(port, thread, "0".repeat(64)), 1)).toContain(
    "Not done"
  );
  disarmT3Tools(thread);
});

test("a claim is refused for a wrong secret, an unarmed thread, a door it doesn't know, and a second claim of a door", async () => {
  armT3Tools("thread-test-2", "agt_test", "trn_test");
  expect(await claimT3Tools("thread-test-2", "mcp", "wrong")).toBeUndefined();
  expect(
    await claimT3Tools("thread-test-other", "mcp", t3BridgeSecret())
  ).toBeUndefined();
  expect(
    await claimT3Tools("thread-test-2", "guard", t3BridgeSecret())
  ).toBeUndefined();
  expect(await claimT3Tools("thread-test-2", "mcp", t3BridgeSecret())).toEqual({
    agentId: "agt_test",
    door: "mcp",
    key: "trn_test",
  });
  expect(
    await claimT3Tools("thread-test-2", "mcp", t3BridgeSecret())
  ).toBeUndefined();
  expect(
    (await claimT3Tools("thread-test-2", "reads", t3BridgeSecret()))?.door
  ).toBe("reads");
  disarmT3Tools("thread-test-2");
  expect(
    await claimT3Tools("thread-test-2", "reads", t3BridgeSecret())
  ).toBeUndefined();
});

test("the claim route takes only a POST with no Origin", async () => {
  const t = setup();
  const handle = agentToolRequestHandler(t.agentService);
  armT3Tools("thread-test-3", "agt_test", "trn_test");
  const body = JSON.stringify({
    door: "mcp",
    secret: t3BridgeSecret(),
    thread: "thread-test-3",
  });
  const at = `http://127.0.0.1${T3_CLAIM_PATH}`;
  expect(
    (
      await handle(
        new Request(at, {
          body,
          headers: { origin: "https://example.com" },
          method: "POST",
        })
      )
    ).status
  ).toBe(401);
  expect((await handle(new Request(at))).status).toBe(401);
  const ok = await handle(new Request(at, { body, method: "POST" }));
  expect(await ok.json()).toEqual({
    key: "trn_test",
    url: "http://127.0.0.1/mcp/agt_test",
  });
  disarmT3Tools("thread-test-3");
});
