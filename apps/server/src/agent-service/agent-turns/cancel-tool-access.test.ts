import { expect, onTestFinished, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import * as platform from "../../core/platform";
import { register } from "../assignments/assignment-writes";
import { chatPrefix } from "../main-session/plugin-chat-record";
import { runChatTurn } from "../main-session/plugin-chat-turn";
import { agentToolRequestHandler } from "../registered-agent-tools/agent-tool-server";
import {
  activeTurnCredentialOf,
  issueChildTurnCredential,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { asgOf, flush, setup } from "../test-support/test-agent-service";
import { trackActiveTurn } from "./active-turns";
import { cancelOpenTurn, stopAndSettleOpenTurn } from "./recover-agent-turns";
import { claimAgentTurn } from "./run-agent-turn";

function requestsFor(service: AgentService, id: string, key: string) {
  const handle = agentToolRequestHandler(service);
  return (route = "reads", child = false) =>
    handle(
      new Request(`http://127.0.0.1/${route}/${id}`, {
        body: JSON.stringify(
          route === "spending"
            ? { usd: 0 }
            : {
                id: 1,
                jsonrpc: "2.0",
                method: "tools/call",
                params:
                  route === "reads"
                    ? {
                        name: "read_day",
                        arguments: { date: "2026-01-01", view: "summary" },
                      }
                    : { name: "read_agent_turn_context", arguments: {} },
              }
        ),
        headers: {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          ...(child ? { "x-t3-child-thread": "child" } : {}),
        },
        method: "POST",
      })
    );
}

function fixture() {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  onTestFinished(() => own.mockRestore());
  return setup();
}

test("Stop denies new plugin lookups before exit and a resumed turn gets its own access", async () => {
  const { agentService: service, fake } = fixture();
  const threadId = chatPrefix(true) + randomUUID();
  let key = "";
  let id = "";
  service.runtimes["plugin-chat"] = {
    ...fake.runtime,
    talk: (agent, _ref, message, update, signal) => {
      key = agent.agentToolConnection.key;
      id = agent.id;
      return fake.runtime.talk(agent, threadId, message, update, signal);
    },
  };
  const chat = (fresh: boolean, signal: AbortSignal) =>
    runChatTurn(service, {
      access: true,
      threadId,
      messageId: randomUUID(),
      stillAllowed: () => true,
      model: "example-large",
      fresh,
      prompt: "Check the test day",
      switches: {
        accessToLife: true,
        knowsSituation: true,
        continueConversation: false,
      },
      signal,
      update: () => undefined,
      dispatched: () => undefined,
    });
  const stop = new AbortController();
  const first = chat(true, stop.signal);
  await flush();
  const read = requestsFor(service, id, key);
  const authorized = read();
  stop.abort();
  expect((await read()).status).toBe(401);
  expect(await (await authorized).text()).toContain("2026-01-01");
  fake.exit(threadId, false, { why: "cancelled" });
  await first;
  const retry = chat(false, new AbortController().signal);
  await flush();
  const freshRead = requestsFor(service, id, key);
  expect((await read()).status).toBe(401);
  expect(await (await freshRead()).text()).toContain("2026-01-01");
  fake.exit(threadId);
  expect(await retry).toBeUndefined();
  expect((await freshRead()).status).toBe(401);
});

for (const settle of [true, false]) {
  test(`worker cancellation closes both tool routes before runtime exit (settle: ${settle})`, async () => {
    const { agentService: service } = fixture();
    const { db } = service;
    const worker = () => {
      const id = register(service, {
        brief: "Fixture worker",
        runtime: "fake",
      });
      const agent = agentOf(db, id);
      if (!agent) throw new Error("Missing worker");
      const turn = claimAgentTurn(db, {
        agent,
        assignmentId: asgOf(service, id),
        cause: "ask",
        power: "full",
      });
      if (turn === null) throw new Error("Missing claim");
      const grant = activeTurnCredentialOf(db, turn);
      if (!grant) throw new Error("Missing grant");
      return {
        id,
        turn,
        key: grant.key,
        request: requestsFor(service, id, grant.key),
      };
    };
    const a = worker();
    const b = worker();
    const childKey = issueChildTurnCredential(db, a.key);
    if (childKey === undefined || childKey === "")
      throw new Error("Missing child grant");
    const childRead = requestsFor(service, a.id, childKey);
    expect(await (await childRead()).text()).toContain("2026-01-01");
    const exit = Promise.withResolvers<void>();
    trackActiveTurn(db, a.turn, { cancel: () => exit.promise });
    const stopping = settle
      ? stopAndSettleOpenTurn(service, a.id, { ok: false, why: "cancelled" })
      : cancelOpenTurn(service, a.id);
    try {
      expect((await childRead()).status).toBe(401);
      for (const route of ["reads", "mcp"]) {
        for (const child of [true, false]) {
          expect((await a.request(route, child)).status).toBe(401);
          const response = await b.request(route, child);
          expect(response.status).toBe(200);
          expect(await response.text()).not.toContain('"isError":true');
        }
      }
      expect((await a.request("spending")).status).toBe(200);
    } finally {
      exit.resolve();
      await stopping;
    }
    expect((await a.request()).status).toBe(401);
    expect((await childRead()).status).toBe(401);
    expect(await (await b.request("reads", true)).text()).toContain(
      "2026-01-01"
    );
  });
}
