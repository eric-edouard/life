import { test, expect, spyOn, mock, setSystemTime } from "bun:test";
import { randomUUID } from "node:crypto";

import * as lock from "../../core/lock";
import { localKey } from "../../host/connector/local-key";
import * as secrets from "../../plugins/plugin-secrets";
import { openAgentService } from "../agent-service";
import * as agentToolPort from "../agent-tool-port";
import { readsServerOf } from "../registered-agent-tools/agent-tool-mcp";
import * as t3PluginChat from "../runtimes/t3/t3-plugin-chat";
import * as purge from "../runtimes/t3/t3-purge";
import { T3_RUNTIMES } from "../runtimes/t3/t3-runtime";
import { delegationRefusalOf, readsRefusalOf } from "../runtimes/tool-guard";
import { setup, flush } from "../test-support/test-agent-service";
import { pluginChatFetch } from "./plugin-chat";
import * as records from "./plugin-chat-record";
import { chatPrefix, readModels } from "./plugin-chat-record";
import { runChatTurn, chatFailureOf } from "./plugin-chat-turn";

test("a private turn settles without copying its words or the provider's error", async () => {
  const { agentService: s, fake } = setup();
  s.runtimes["plugin-chat"] = fake.runtime;
  const p = runChatTurn(s, {
    access: true,
    threadId: chatPrefix(true) + randomUUID(),
    messageId: randomUUID(),
    stillAllowed: () => true,
    model: "example-large",
    fresh: true,
    prompt: "madeupownerword",
    switches: {
      accessToLife: true,
      knowsSituation: true,
      continueConversation: false,
    },
    signal: new AbortController().signal,
    update: () => undefined,
    dispatched: () => undefined,
  });
  await flush();
  const sent = fake.said[0];
  if (!sent) throw new Error(await p);
  expect(sent.message).toBe("madeupownerword");
  fake.exit(sent.ref, false, { why: "429 madeuperrorword" });
  expect(await p).toContain("busy");
  const agent = s.db
    .query<{ id: string }, []>("select id from agent where role='plugin_chat'")
    .get();
  if (!agent) throw new Error("Missing role");
  const reads = readsServerOf(s, agent.id);
  expect([...reads.pages.keys()]).not.toContain("run_read_only_on_second_mac");
  for (const table of ["agent", "assignment", "turn", "thread_entry"]) {
    const rows = s.db.query(`select * from ${table}`).all();
    expect(JSON.stringify(rows)).not.toMatch(/madeup/);
  }
});
test("private thread guards", () => {
  for (const tool of [
    "Bash",
    "mcp__life_connector__change_todo_item",
    "mcp__life_connector__run_read_only_on_second_mac",
    "WebSearch",
    "mcp__agent_service__finish",
    "mcp__t3_code__delegate_task",
    "tool_search",
  ]) {
    for (const access of [true, false])
      expect(readsRefusalOf(chatPrefix(access), tool)).toBeTruthy();
  }
  expect(
    readsRefusalOf(chatPrefix(false), "mcp__life_connector__search")
  ).toBeTruthy();
  expect(
    readsRefusalOf(chatPrefix(true), "mcp__life_connector__search")
  ).toBeUndefined();
});

test("delegation must name an ordinary Pi instance", () => {
  for (const recipients of [undefined, ["plugin-chat", "pi"]]) {
    for (const target of [
      { driverKind: "pi" },
      { providerInstanceId: "plugin-chat" },
    ]) {
      for (const value of [target, JSON.stringify(target)])
        expect(
          delegationRefusalOf(
            "mcp__t3_code_direct__delegate_task",
            { target: value },
            recipients
          )
        ).toBeTruthy();
    }
  }
});
test("provider refusals show only fixed recovery text", () => {
  for (const [code, expected] of [
    ["402", "credit"],
    ["429", "busy"],
    ["404", "No host"],
    ["cut", "interrupted"],
  ] as const) {
    const line = chatFailureOf(`${code} madeuperrorword`);
    expect(line).toContain(expected);
    expect(line).not.toContain("madeuperrorword");
  }
});

test("stop and delete work during a send's own dispatch instead of returning 409", async () => {
  const { agentService: s, fake } = setup();
  setSystemTime();
  const model = { id: "example-large", name: "Example Large" };
  const plugin = {
    id: "side-chat",
    name: "Side chat",
    installId: randomUUID(),
    chat: {
      url: "https://example.com/v1",
      secret: "CHAT_KEY",
      model: model.id,
      request: { provider: { zdr: true } },
    },
  };
  const call = (op: string, body?: object) =>
    pluginChatFetch(
      s,
      new Request(`http://127.0.0.1/plugin-chat?op=${op}`, {
        method: "POST",
        headers: { authorization: `Bearer ${localKey()}` },
        body: JSON.stringify(body),
      })
    );
  const switches = {
    accessToLife: false,
    knowsSituation: false,
    continueConversation: false,
  };
  try {
    spyOn(records, "readChatPlugin").mockReturnValue(plugin);
    spyOn(records, "readModels").mockResolvedValue([model]);
    spyOn(secrets, "readPluginSecrets").mockReturnValue({
      CHAT_KEY: "synthetic",
    });
    const fakeClient: Awaited<ReturnType<typeof T3_RUNTIMES.chatClient>> = {
      armMcpDoors: () => Promise.resolve(),
      close: () => undefined,
      config: () => Promise.resolve({}),
      createProject: () => Promise.resolve(),
      disarmMcpDoors: () =>
        Promise.resolve({ hadStrayWhileDisarmed: false, inFlightAtDisarm: 0 }),
      dispatch: () => Promise.resolve(),
      firstOf: () => Promise.resolve({}),
      follow: () => () => undefined,
      launch: () => Promise.resolve({ threadId: "" }),
      pairingCredential: () =>
        Promise.resolve({ credential: "", expiresAt: "" }),
      projection: () =>
        Promise.resolve({
          messages: [],
          providerThreads: [],
          providerTurns: [],
          runs: [],
          turnItems: [],
        }),
      refreshProvider: () => Promise.resolve(),
      rpc: () => Promise.resolve({}),
      setInstructions: () => Promise.resolve(),
      unloadThread: () => Promise.resolve(),
      watchPromptSuggestion: () => () => undefined,
    };
    spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(fakeClient);
    spyOn(t3PluginChat, "prepareChatProvider").mockResolvedValue({
      instanceId: "plugin-chat",
      model: "plugin-chat/example-large",
    });
    spyOn(purge, "isT3ThreadPurged").mockReturnValue(true);

    // 1. Stop during dispatch (while runtime.talk is still pending before T3 accepts the message).
    const holdTalk1 = Promise.withResolvers<void>();
    const talkStarted1 = Promise.withResolvers<void>();
    let aborted1 = false;
    s.runtimes["plugin-chat"] = {
      ...fake.runtime,
      talk: (_agent, _ref, _message, _onUpdate, signal) => {
        talkStarted1.resolve();
        signal?.addEventListener("abort", () => {
          aborted1 = true;
          holdTalk1.resolve();
        });
        return holdTalk1.promise.then(() => {
          throw new Error("aborted");
        });
      },
    };
    const send1 = call("send", {
      id: randomUUID(),
      text: "madeupownerword1",
      model: model.id,
      switches,
    });
    await talkStarted1.promise;
    expect((await call("stop")).status).toBe(202);
    expect((await send1).status).toBe(202);
    expect(aborted1).toBe(true);
    expect(records.readChat()).toBeUndefined();

    // 2. Delete during dispatch (while runtime.talk is pending on a brand new chat).
    const holdTalk2 = Promise.withResolvers<void>();
    const talkStarted2 = Promise.withResolvers<void>();
    let aborted2 = false;
    s.runtimes["plugin-chat"] = {
      ...fake.runtime,
      talk: (agent, _ref, _message, _onUpdate, signal) => {
        // Simulate stillAllowed saving the chat record right as dispatch enters T3.
        agent.pluginChat?.stillAllowed();
        talkStarted2.resolve();
        signal?.addEventListener("abort", () => {
          aborted2 = true;
          holdTalk2.resolve();
        });
        return holdTalk2.promise.then(() => {
          throw new Error("aborted");
        });
      },
    };
    const send2 = call("send", {
      id: randomUUID(),
      text: "madeupownerword2",
      model: model.id,
      switches,
    });
    await talkStarted2.promise;
    expect((await call("delete")).status).toBe(202);
    expect((await send2).status).toBe(409);
    expect(aborted2).toBe(true);
    await flush();
    expect(records.readChat()).toBeUndefined();

    // 3. Delete during prepareChatProvider (before runChatTurn even starts).
    const holdPrepare = Promise.withResolvers<void>();
    const prepareStarted = Promise.withResolvers<void>();
    let prepareAborted = false;
    spyOn(t3PluginChat, "prepareChatProvider").mockImplementation(
      (_client, input) => {
        prepareStarted.resolve();
        input.signal?.addEventListener("abort", () => {
          prepareAborted = true;
          holdPrepare.resolve();
        });
        return holdPrepare.promise.then(() => {
          throw new Error("Stopped.");
        });
      }
    );
    const send3 = call("send", {
      id: randomUUID(),
      text: "madeupownerword3",
      model: model.id,
      switches,
    });
    await prepareStarted.promise;
    expect((await call("delete")).status).toBe(202);
    expect((await send3).status).toBe(202);
    expect(prepareAborted).toBe(true);
  } finally {
    records.finishDelete();
    mock.restore();
  }
});

test("model list times out on a hanging provider and Life start never blocks on slow or down provider/T3", async () => {
  setup();
  setSystemTime();
  // A local HTTP server that accepts connections and never sends a response.
  const hanging = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Promise<Response>(() => {}),
  });
  const down = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("down", { status: 503 }),
  });
  const ok = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      Response.json({
        data: [{ id: "example-large", name: "Example Large" }],
      }),
  });
  const plugin = (url: string) => ({
    id: "side-chat",
    name: "Side chat",
    installId: randomUUID(),
    chat: {
      url,
      secret: "CHAT_KEY",
      model: "example-large",
    },
  });
  try {
    // 1. Model list enforces its timeout against a hanging server.
    const t0 = performance.now();
    await expect(
      readModels(plugin(hanging.url.origin), undefined, 120)
    ).rejects.toThrow();
    expect(performance.now() - t0).toBeLessThan(2000);

    // 2. openAgentService never fails or delays when provider hangs, provider is down, or T3 hangs/fails.
    spyOn(lock, "hold").mockResolvedValue(undefined);
    spyOn(agentToolPort, "startAgentToolServer").mockImplementation(
      () => undefined
    );
    spyOn(secrets, "readPluginSecrets").mockReturnValue({
      CHAT_KEY: "synthetic",
    });

    for (const scenario of [
      { url: hanging.url.origin, t3: "hang" },
      { url: down.url.origin, t3: "down" },
      { url: ok.url.origin, t3: "hang" },
      { url: ok.url.origin, t3: "down" },
    ] as const) {
      spyOn(records, "readChatPlugin").mockReturnValue(plugin(scenario.url));
      spyOn(T3_RUNTIMES, "chatClient").mockImplementation(() =>
        scenario.t3 === "hang"
          ? new Promise(() => {})
          : Promise.reject(new Error("T3 down"))
      );
      const start = performance.now();
      const service = await openAgentService();
      const elapsed = performance.now() - start;
      service.db.close();
      expect(elapsed).toBeLessThan(2000);
    }
  } finally {
    void hanging.stop(true);
    void down.stop(true);
    void ok.stop(true);
    records.finishDelete();
    mock.restore();
  }
});
