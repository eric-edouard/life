import { test, expect, spyOn, mock, setSystemTime } from "bun:test";
import { randomUUID } from "node:crypto";

import { z } from "zod";

import * as lock from "../../core/lock";
import { localKey } from "../../host/connector/local-key";
import { openAgentService } from "../agent-service";
import * as agentToolPort from "../agent-tool-port";
import { readsServerOf } from "../registered-agent-tools/agent-tool-mcp";
import * as chatRuntime from "../runtimes/plugin-chat-runtime";
import { T3CallFailed } from "../runtimes/t3/t3-client";
import * as t3PluginChat from "../runtimes/t3/t3-plugin-chat";
import { T3_RUNTIMES } from "../runtimes/t3/t3-runtime";
import { delegationRefusalOf, readsRefusalOf } from "../runtimes/tool-guard";
import * as purge from "../store/t3-purge";
import { setup, flush } from "../test-support/test-agent-service";
import { pluginChatFetch, startPluginChat } from "./plugin-chat";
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
      { model: "plugin-chat/example-large" },
      { providerInstanceId: "pi", model: "plugin-chat/example-large" },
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
    s.chatPlugins = {
      readKey: () => "synthetic",
      readPlugin: () => plugin,
    };
    spyOn(records, "readModels").mockResolvedValue([model]);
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
    const send1Res = await send1;
    expect(send1Res.status).toBe(409);
    expect(await send1Res.text()).toContain("stopped");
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
    const send3Res = await send3;
    expect(send3Res.status).toBe(409);
    expect((await send3Res.text()).trim().length).toBeGreaterThan(0);
    expect(prepareAborted).toBe(true);
  } finally {
    records.finishDelete();
    mock.restore();
  }
});

test("a reply that finishes while the chat is being read is done, though T3 already calls its run interrupted", async () => {
  const { agentService: s } = setup();
  setSystemTime();
  const id = randomUUID();
  const model = { id: "example-large", name: "Example Large" };
  const chat = {
    deletion: null,
    ids: [id],
    installId: randomUUID(),
    model,
    name: "Side chat",
    switches: {
      accessToLife: false,
      continueConversation: false,
      knowsSituation: false,
    },
    threadId: chatPrefix(false) + randomUUID(),
  };
  const at = "2026-12-28T10:00:00Z";
  s.chatPlugins = { readKey: () => "synthetic", readPlugin: () => undefined };
  try {
    records.saveChat(chat);
    spyOn(chatRuntime, "readChatThread").mockImplementation((threadId) => {
      records.saveChat({ ...chat, finished: [id] });
      return Promise.resolve({
        messages: [
          { createdAt: at, id, role: "user", text: "Hi" },
          {
            createdAt: at,
            id: "m1",
            role: "assistant",
            runId: "r1",
            text: "Hello",
          },
        ],
        runs: [
          {
            activeAttemptId: null,
            id: "r1",
            ordinal: 1,
            startedAt: at,
            status: "interrupted" as const,
            threadId,
            userMessageId: id,
          },
        ],
      });
    });
    const answer = await pluginChatFetch(
      s,
      new Request("http://127.0.0.1/plugin-chat?op=state", {
        headers: { authorization: `Bearer ${localKey()}` },
        method: "POST",
      })
    );
    expect(await answer.json()).toMatchObject({
      messages: [{ ended: "done" }, { ended: "done", text: "Hello" }],
    });
  } finally {
    records.finishDelete();
    mock.restore();
  }
});

test("a delete T3 accepted before a restart starts T3 again to finish it", async () => {
  setSystemTime();
  const model = { id: "example-large", name: "Example Large" };
  let isUp = false;
  try {
    records.saveChat({
      accepted: true,
      deletion: "deleting",
      ids: [],
      installId: randomUUID(),
      model,
      name: "Side chat",
      switches: {
        accessToLife: false,
        continueConversation: false,
        knowsSituation: false,
      },
      threadId: chatPrefix(false) + randomUUID(),
    });
    spyOn(chatRuntime, "startChatRuntime").mockImplementation(() => {
      isUp = true;
      return Promise.resolve();
    });
    spyOn(purge, "isT3ThreadPurged").mockImplementation(() => isUp);
    await startPluginChat({ readKey: () => "", readPlugin: () => undefined });
    await flush();
    expect(isUp).toBe(true);
    expect(records.readChat()).toBeUndefined();
  } finally {
    records.finishDelete();
    mock.restore();
  }
});

test("stream answers 204 when unavailable, and delete with no record pushes a fresh chat line to open streams", async () => {
  const { agentService: s } = setup();
  setSystemTime();
  const call = (op: string, body?: object, signal?: AbortSignal) =>
    pluginChatFetch(
      s,
      new Request(`http://127.0.0.1/plugin-chat?op=${op}`, {
        method: "POST",
        headers: { authorization: `Bearer ${localKey()}` },
        body: JSON.stringify(body),
        signal,
      })
    );
  const model = { id: "example-large", name: "Example Large" };
  const plugin = {
    id: "side-chat",
    name: "Side chat",
    installId: randomUUID(),
    chat: {
      url: "https://example.com/v1",
      secret: "CHAT_KEY",
      model: model.id,
    },
  };
  try {
    // 1. No chat plugin and no kept chat -> 204 before opening stream.
    s.chatPlugins = { readKey: () => "", readPlugin: () => undefined };
    const none = await call("stream");
    expect(none.status).toBe(204);
    expect(none.body).toBeNull();

    // 2. Open stream with a plugin and no kept chat -> delete with no record still pushes a fresh chat line.
    s.chatPlugins = {
      readKey: () => "synthetic",
      readPlugin: () => plugin,
    };
    spyOn(records, "readModels").mockResolvedValue([model]);
    const abort = new AbortController();
    const res = await call("stream", undefined, abort.signal);
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    if (!reader) throw new Error("Missing stream");
    const dec = new TextDecoder();
    const first = dec.decode((await reader.read()).value);
    expect(first).toContain('"chat":');
    expect((await call("delete")).status).toBe(202);
    const second = dec.decode((await reader.read()).value);
    expect(second).toContain('"chat":');
    expect(second).toBe(first);
    abort.abort();
    await reader.cancel();
  } finally {
    records.finishDelete();
    mock.restore();
  }
});

test("delete treats T3 thread-not-found as accepted (still verified by isT3ThreadPurged), retries other refusals, and works after restore without auth/sessions", async () => {
  const { agentService: s } = setup();
  setSystemTime();
  const call = (op: string, body?: object) =>
    pluginChatFetch(
      s,
      new Request(`http://127.0.0.1/plugin-chat?op=${op}`, {
        method: "POST",
        headers: { authorization: `Bearer ${localKey()}` },
        body: JSON.stringify(body),
      })
    );
  const msgId = randomUUID();
  const threadId = `${chatPrefix(false)}${randomUUID()}`;
  const model = { id: "example-large", name: "Example Large" };
  const switches = {
    accessToLife: false,
    knowsSituation: false,
    continueConversation: false,
  };
  const seedRecord = () => {
    records.saveChat({
      threadId,
      name: "Side chat",
      installId: randomUUID(),
      model,
      switches,
      ids: [msgId],
      deletion: null,
    });
  };
  const fakeClient = (
    dispatch: () => Promise<void>
  ): Awaited<ReturnType<typeof T3_RUNTIMES.chatClient>> => ({
    armMcpDoors: () => Promise.resolve(),
    close: () => undefined,
    config: () => Promise.resolve({}),
    createProject: () => Promise.resolve(),
    disarmMcpDoors: () =>
      Promise.resolve({ hadStrayWhileDisarmed: false, inFlightAtDisarm: 0 }),
    dispatch,
    firstOf: () => Promise.resolve({}),
    follow: () => () => undefined,
    launch: () => Promise.resolve({ threadId: "" }),
    pairingCredential: () => Promise.resolve({ credential: "", expiresAt: "" }),
    projection: () =>
      Promise.resolve({
        messages: [
          {
            id: msgId,
            role: "user",
            text: "keptword",
            createdAt: "2026-12-28T00:00:00Z",
          },
        ],
        providerThreads: [],
        providerTurns: [],
        runs: [
          {
            activeAttemptId: null,
            id: "run_1",
            ordinal: 1,
            startedAt: null,
            status: "completed",
            threadId,
            userMessageId: msgId,
          },
        ],
        turnItems: [],
      }),
    refreshProvider: () => Promise.resolve(),
    rpc: () => Promise.resolve({}),
    setInstructions: () => Promise.resolve(),
    unloadThread: () => Promise.resolve(),
    watchPromptSuggestion: () => () => undefined,
  });

  try {
    // 1. After a restore without auth.json/sessions or plugin key: kept chat opens & reads, send gets a plain sentence.
    seedRecord();
    s.chatPlugins = { readKey: () => "", readPlugin: () => undefined };
    spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(
      fakeClient(() => Promise.resolve())
    );
    const opened = z
      .object({
        messages: z.array(z.object({ text: z.string() })),
        unavailable: z.string().nullable(),
      })
      .parse(await (await call("state")).json());
    expect(opened.messages[0]?.text).toBe("keptword");
    expect(opened.unavailable).toContain("no longer available");
    const sendRes = await call("send", {
      id: randomUUID(),
      text: "hello",
      model: model.id,
      switches,
    });
    expect(sendRes.status).toBe(409);
    expect(await sendRes.text()).toContain("no longer available");

    // 2. Non-not-found refusal or lost socket keeps retrying (never marked accepted).
    for (const err of [
      new T3CallFailed("permission denied", "refused"),
      new T3CallFailed("socket closed", "lost"),
    ]) {
      seedRecord();
      spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(
        fakeClient(() => Promise.reject(err))
      );
      spyOn(purge, "isT3ThreadPurged").mockReturnValue(false);
      expect((await call("delete")).status).toBe(202);
      await flush();
      expect(records.readChat()?.deletion).toBe("retrying");
      expect(records.readChat()?.accepted).toBeUndefined();
    }

    // 3. Explicit T3 thread-not-found refusal is treated as accepted, then verified by isT3ThreadPurged(id, true).
    seedRecord();
    let verifiedAccepted = false;
    spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(
      fakeClient(() =>
        Promise.reject(
          new T3CallFailed(
            `ProjectionStoreThreadNotFoundError: Thread ${threadId} not found`,
            "refused"
          )
        )
      )
    );
    spyOn(purge, "isT3ThreadPurged").mockImplementation((_id, accepted) => {
      if (accepted) {
        verifiedAccepted = true;
        return true;
      }
      return false;
    });
    expect((await call("delete")).status).toBe(202);
    await flush();
    expect(verifiedAccepted).toBe(true);
    expect(records.readChat()).toBeUndefined();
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

    for (const scenario of [
      { url: hanging.url.origin, t3: "hang" },
      { url: down.url.origin, t3: "down" },
      { url: ok.url.origin, t3: "hang" },
      { url: ok.url.origin, t3: "down" },
    ] as const) {
      spyOn(T3_RUNTIMES, "chatClient").mockImplementation(() =>
        scenario.t3 === "hang"
          ? new Promise(() => {})
          : Promise.reject(new Error("T3 down"))
      );
      const start = performance.now();
      const service = await openAgentService({
        readKey: () => "synthetic",
        readPlugin: () => plugin(scenario.url),
      });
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
