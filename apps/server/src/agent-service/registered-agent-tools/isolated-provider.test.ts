import { afterEach, expect, mock, spyOn, test } from "bun:test";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import * as secret from "../../core/secret";
import * as config from "../../core/settings";
import {
  DEFAULT_OPENROUTER_MODEL as model,
  readOpenRouterRoute,
} from "../../models/runtime-auth";
import data from "../../test-data/openrouter-catalog-fixture.json" with { type: "json" };
import { agentToolPortHandler } from "../agent-tool-port";
import {
  closeTurnToolAccess,
  trackActiveTurn,
} from "../agent-turns/active-turns";
import { claimAgentTurn } from "../agent-turns/run-agent-turn";
import { register } from "../assignments/assignment-writes";
import { armIsolatedProvider } from "../runtimes/isolated-access";
import {
  activeTurnCredentialOf,
  issueChildTurnCredential,
  revokeTurnCredential,
  setTurnCredentialPower,
  setTurnCredentialSubject,
} from "../runtimes/session-tool-credentials";
import { asgOf, setup } from "../test-support/test-agent-service";

afterEach(() => mock.restore());
const admit = { operation: "admit", model: `openrouter/${model}` };
const body = {
  model,
  messages: [{ role: "user", content: "fixture" }],
  stream: true,
};
const chat = { operation: "chat", body };

function fixture(
  response = () =>
    new Response("data: reply\n\n", {
      headers: { "content-type": "text/event-stream" },
    })
) {
  const { agentService: service } = setup();
  const { db } = service;
  const id = register(service, { brief: "Fixture worker", runtime: "fake" });
  const agent = agentOf(db, id);
  if (!agent) throw new Error("Missing agent");
  spyOn(config, "readSettings").mockReturnValue({
    ...config.readSettings(),
    agentAccess: "isolated",
  });
  const turn = claimAgentTurn(db, {
    agent,
    assignmentId: asgOf(service, id),
    cause: "ask",
    power: "full",
  });
  if (turn === null) throw new Error("Missing turn");
  trackActiveTurn(db, turn);
  const grant = activeTurnCredentialOf(db, turn);
  if (!grant) throw new Error("Missing grant");
  const sends: RequestInit[] = [];
  spyOn(secret, "readOpenRouterKey").mockReturnValue("synthetic-key");
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : "";
      if (url.endsWith("/chat/completions") && init) {
        sends.push(init);
        return Promise.resolve(response());
      }
      if (url.endsWith("/models"))
        return Promise.resolve(Response.json(data.models));
      if (url.endsWith("/endpoints/zdr"))
        return Promise.resolve(Response.json(data.zdr));
      return Promise.resolve(
        Response.json(
          Object.entries(data.endpoints).find(([id]) =>
            url.endsWith(`/${id}/endpoints`)
          )?.[1]
        )
      );
    }, fetch)
  );
  const { door, close } = armIsolatedProvider(
    db,
    grant,
    "life-isolated-worker-test",
    admit.model,
    () => true
  );
  const handle = agentToolPortHandler(service);
  const send = (value: unknown, extra: Record<string, string> = {}) =>
    handle(
      new Request(door.url, {
        method: "POST",
        headers: {
          host: new URL(door.url).host,
          authorization: `Bearer ${door.bearer}`,
          ...extra,
        },
        body: value instanceof ReadableStream ? value : JSON.stringify(value),
      })
    );
  return { send, sends, close, db, turn, grant, handle, door };
}

test("isolated dispatch keeps ordinary authority current and pins only one host", async () => {
  const { send, sends, close, grant } = fixture();
  const ordinary = await readOpenRouterRoute(model, "balanced");
  if ("pause" in ordinary) throw new Error(ordinary.pause);
  const rejected: Record<string, string>[] = [
    { origin: "https://example.test" },
    { authorization: `Bearer ${grant.key}` },
    { "x-t3-child-thread": "child" },
    { host: "example.test" },
  ];
  for (const headers of rejected)
    expect((await send(admit, headers)).status).toBe(403);
  expect((await send(admit)).status).toBe(200);
  const reply = await send({
    ...chat,
    body: {
      ...body,
      messages: [{ role: "user", content: "x".repeat(300000) }],
    },
  });
  expect(await reply.text()).toBe("data: reply\n\n");
  expect(ordinary.isCurrent()).toBe(true);
  expect(sends).toHaveLength(1);
  expect(sends[0]?.redirect).toBe("manual");
  expect(sends[0]?.headers).toMatchObject({
    authorization: "Bearer synthetic-key",
  });
  const sent = sends[0]?.body;
  if (typeof sent !== "string") throw new Error("Missing body");
  expect(JSON.parse(sent)).toMatchObject({
    provider: { only: [ordinary.hosts[0]], allow_fallbacks: false, zdr: true },
  });
  close();
  expect((await send(chat)).status).toBe(403);
});
for (const what of [
  "model",
  "plugins",
  "provider",
  "stop",
  "subject",
  "power",
  "revoke",
  "repeat",
  "operation",
]) {
  test(`isolated refusal retires the grant before send: ${what}`, async () => {
    const { send, sends, db, turn, grant } = fixture();
    expect((await send(admit)).status).toBe(200);
    if (what === "stop") closeTurnToolAccess(db, turn);
    if (what === "subject") {
      setTurnCredentialSubject(db, turn, "other");
      setTurnCredentialSubject(db, turn, grant.subjectId ?? null);
    }
    if (what === "power") {
      setTurnCredentialPower(db, turn, "reads");
      setTurnCredentialPower(db, turn, "full");
    }
    if (what === "revoke") revokeTurnCredential(db, turn);
    const request =
      what === "repeat"
        ? admit
        : what === "operation"
          ? { operation: "search" }
          : ["subject", "power", "stop", "revoke"].includes(what)
            ? chat
            : { ...chat, body: { ...body, [what]: "other" } };
    expect((await send(request)).status).toBe(403);
    expect((await send(chat)).status).toBe(403);
    expect(sends).toHaveLength(0);
  });
}
test("a redirect stays private and a streaming call owns the slot until EOF", async () => {
  const redirect = fixture(() => new Response("secret", { status: 302 }));
  expect((await redirect.send(admit)).status).toBe(200);
  expect(await (await redirect.send(chat)).text()).toBe("");
  expect(redirect.sends).toHaveLength(1);
  const open = fixture(
    () =>
      new Response(new ReadableStream(), {
        headers: { "content-type": "text/event-stream" },
      })
  );
  expect((await open.send(admit)).status).toBe(200);
  const first = await open.send(chat);
  expect(first.status).toBe(200);
  expect((await open.send(chat)).status).toBe(403);
  expect(open.sends).toHaveLength(1);
  expect(open.sends[0]?.signal?.aborted).toBe(true);
  await first.body?.cancel();
});
test("an unauthenticated body never consumes admission and authenticated limits retire the grant", async () => {
  const { send, sends } = fixture();
  const large = { "content-length": "83886080" };
  expect(
    (await send(admit, { ...large, authorization: "Bearer wrong" })).status
  ).toBe(403);
  expect((await send(admit)).status).toBe(200);
  expect((await send(chat, large)).status).toBe(413);
  expect((await send(chat)).status).toBe(403);
  expect(sends).toHaveLength(0);
});
test("stop during a pending chat body prevents dispatch and re-arming", async () => {
  const { send, sends, db, turn, grant } = fixture();
  expect((await send(admit)).status).toBe(200);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const pending = send(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        started.resolve();
        await resume.promise;
        controller.enqueue(new TextEncoder().encode(JSON.stringify(chat)));
        controller.close();
      },
    })
  );
  await started.promise;
  closeTurnToolAccess(db, turn);
  resume.resolve();
  expect((await pending).status).toBe(403);
  expect(sends).toHaveLength(0);
  expect(() =>
    armIsolatedProvider(
      db,
      grant,
      "life-isolated-worker-next",
      admit.model,
      () => true
    )
  ).toThrow();
});
test("the private door lists once and dispatches only declared reads", async () => {
  const { send, sends } = fixture();
  const admission = await send(admit);
  expect(await admission.json()).toMatchObject({
    model,
    metadata: {
      contextWindow: 1048576,
      input: 0.018,
      output: 0.0000002 * 1_000_000,
    },
  });
  const list = await send({ operation: "list" });
  const name = "mcp__agent_service__read_agent_turn_context";
  expect(await list.text()).toContain(name);
  const call = { operation: "call", name, arguments: {} };
  const result = await send(call);
  expect(result.status).toBe(200);
  expect(await result.text()).toContain("## Your first turn");
  expect(
    (await send({ ...call, name: "mcp__agent_service__keep_picture" })).status
  ).toBe(403);
  expect((await send(call)).status).toBe(403);
  expect(sends).toHaveLength(0);
});

test("an isolated full-power claim cannot delegate or use ordinary Life tools", async () => {
  const { grant, db, handle, door, close } = fixture();
  expect(grant.isolated).toBe(true);
  expect(issueChildTurnCredential(db, grant.key)).toBeUndefined();
  for (const path of ["mcp", "reads"]) {
    const response = await handle(
      new Request(new URL(`/${path}/${grant.agentId}`, door.url), {
        method: "POST",
        headers: { authorization: `Bearer ${grant.key}` },
        body: "{}",
      })
    );
    expect(response.status).toBe(401);
  }
  close();
});
