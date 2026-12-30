import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  clearPluginSubmitCardRateLimits,
  dispatchPluginHostCall,
  registerPluginCardSubmitter,
  registerPluginHostReader,
} from "./host-rpc";
import {
  closePlugins,
  loadPlugins,
  notifyPluginEvent,
  registeredPluginTools,
} from "./loader";
import {
  registerPendingPluginAction,
  settlePluginAction,
} from "./plugin-actions";
import { pluginSettingsPath } from "./plugin-settings";
import { setPluginEnabled } from "./plugin-state";

const createdDirs: string[] = [];

function makeTempDir(prefix = "life-plugin-host-rpc-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function writeSubprocessPlugin(
  root: string,
  dirName: string,
  manifest: Record<string, unknown>,
  scriptSource: string
): string {
  const pluginDir = join(root, dirName);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify(manifest));
  writeFileSync(join(pluginDir, "server.mjs"), scriptSource);
  const statePath = join(root, "state.json");
  const prev: unknown = existsSync(statePath)
    ? JSON.parse(readFileSync(statePath, "utf8"))
    : null;
  const installs =
    typeof prev === "object" &&
    prev !== null &&
    "installs" in prev &&
    typeof prev.installs === "object" &&
    prev.installs !== null
      ? { ...prev.installs, [dirName]: `test-${dirName}` }
      : { [dirName]: `test-${dirName}` };
  writeFileSync(statePath, JSON.stringify({ disabled: [], installs }));
  return pluginDir;
}

afterEach(() => {
  closePlugins();
  registerPluginHostReader(null);
  registerPluginCardSubmitter(null);
  clearPluginSubmitCardRateLimits();
  delete process.env.LIFE_REPLAY_CLOCK;
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const BIDIR_SERVER = `
const decoder = new TextDecoder();
let buf = "";
const pendingHost = new Map();

function write(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}

function callHost(id, method, params) {
  return new Promise((resolve) => {
    pendingHost.set(id, resolve);
    write({ id, jsonrpc: "2.0", method, params });
  });
}

async function handleRequest(req) {
  if (req.method === "initialize") {
    write({
      id: req.id,
      jsonrpc: "2.0",
      result: {
        id: req.params.id,
        name: "Bidir Plugin",
        tools: [
          {
            description: "Calls host.memoryRead inside tools.call",
            input: {
              mode: { type: "string" },
              scope: { optional: true, type: "string" },
            },
            name: "probe",
          },
        ],
      },
    });
    return;
  }
  if (req.method === "tools.call") {
    const { mode, scope } = req.params.args;
    if (mode === "id-collision") {
      // Deliberately reuse id: 1 (and 2) while host's tools.call is in flight.
      const [r1, r2] = await Promise.all([
        callHost(1, "host.memoryRead", { query: { date: "2026-12-25" }, scope: "day" }),
        callHost(2, "host.memoryRead", { query: { name: "Ada" }, scope: "people" }),
      ]);
      write({ id: req.id, jsonrpc: "2.0", result: { r1, r2 } });
      return;
    }
    if (mode === "single") {
      const res = await callHost("req-1", "host.memoryRead", { scope: scope ?? "day" });
      write({ id: req.id, jsonrpc: "2.0", result: res });
      return;
    }
    if (mode === "unknown-method") {
      const res = await callHost("req-u", "host.nope", {});
      write({ id: req.id, jsonrpc: "2.0", result: res });
      return;
    }
    if (mode === "burst-5") {
      const reqs = [1, 2, 3, 4, 5].map((n) => ({
        id: "b" + n,
        jsonrpc: "2.0",
        method: "host.memoryRead",
        params: { query: { n }, scope: "day" },
      }));
      const promises = reqs.map(
        (r) => new Promise((resolve) => pendingHost.set(r.id, resolve))
      );
      process.stdout.write(reqs.map((r) => JSON.stringify(r)).join("\\n") + "\\n");
      const replies = await Promise.all(promises);
      write({ id: req.id, jsonrpc: "2.0", result: replies });
      return;
    }
    write({ id: req.id, jsonrpc: "2.0", result: null });
  }
}

process.stdin.on("data", (chunk) => {
  buf += decoder.decode(chunk, { stream: true });
  let nl = buf.indexOf("\\n");
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    nl = buf.indexOf("\\n");
    if (!line) continue;
    const msg = JSON.parse(line);
    if (typeof msg.method === "string") {
      void handleRequest(msg);
    } else if (pendingHost.has(msg.id)) {
      const resolve = pendingHost.get(msg.id);
      pendingHost.delete(msg.id);
      resolve(msg);
    }
  }
});
`;

describe("plugin host reverse-RPC (host.memoryRead)", () => {
  test("subprocess calls host.memoryRead inside tools.call without deadlock or ID collision", async () => {
    const root = makeTempDir();
    writeSubprocessPlugin(
      root,
      "bidir-ok",
      {
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: "bidir-ok",
        name: "Bidir Plugin",
        permissions: { memoryRead: ["day", "people"] },
      },
      BIDIR_SERVER
    );

    const calls: { query: Record<string, unknown>; scope: string }[] = [];
    registerPluginHostReader({
      read(scope, query) {
        calls.push({ query, scope });
        if (scope === "day") {
          return Promise.resolve({ summary: `day:${String(query.date)}` });
        }
        return Promise.resolve([{ id: "p1", name: "Ada" }]);
      },
    });

    const loaded = await loadPlugins(root);
    expect(loaded).toEqual({ loaded: ["bidir-ok"], skipped: [] });

    const tool = registeredPluginTools().find(
      (t) => t.name === "bidir_ok_probe"
    );
    expect(tool).toBeDefined();
    const out = await tool?.run({ mode: "id-collision" });
    expect(out).toMatchObject({
      r1: { result: { summary: "day:2026-12-25" } },
      r2: { result: [{ id: "p1", name: "Ada" }] },
    });
    expect(calls).toHaveLength(2);
  });

  test("enforces memoryRead scope (-32003), missing reader (-32002), 64 KiB cap (-32004), and unknown method (-32601)", async () => {
    const root = makeTempDir();
    writeSubprocessPlugin(
      root,
      "bidir-guards",
      {
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: "bidir-guards",
        name: "Bidir Guards",
        permissions: { memoryRead: ["day"] },
      },
      BIDIR_SERVER
    );

    const loaded = await loadPlugins(root);
    expect(loaded).toEqual({ loaded: ["bidir-guards"], skipped: [] });
    const tool = registeredPluginTools().find(
      (t) => t.name === "bidir_guards_probe"
    );
    expect(tool).toBeDefined();

    const RpcErrorReply = z.object({
      error: z.object({ code: z.number(), message: z.string() }),
    });

    // 1. Undeclared scope ("matters") -> -32003
    const denied = RpcErrorReply.parse(
      await tool?.run({ mode: "single", scope: "matters" })
    );
    expect(denied.error.code).toBe(-32_003);
    expect(denied.error.message).toContain("permission denied");

    // 2. Declared scope ("day") with no host reader registered -> -32002
    const unavailable = RpcErrorReply.parse(
      await tool?.run({ mode: "single", scope: "day" })
    );
    expect(unavailable.error.code).toBe(-32_002);
    expect(unavailable.error.message).toContain("unavailable");

    // 3. Oversized >64 KiB response -> -32004
    registerPluginHostReader({
      read() {
        return Promise.resolve({ blob: "x".repeat(70 * 1024) });
      },
    });
    const oversized = RpcErrorReply.parse(
      await tool?.run({ mode: "single", scope: "day" })
    );
    expect(oversized.error.code).toBe(-32_004);
    expect(oversized.error.message).toContain("64 KiB");

    // 4. Unknown host method -> -32601
    const unknown = RpcErrorReply.parse(
      await tool?.run({ mode: "unknown-method" })
    );
    expect(unknown.error.code).toBe(-32_601);
  });

  test("enforces max 4 concurrent host requests per plugin (-32000)", async () => {
    const root = makeTempDir();
    writeSubprocessPlugin(
      root,
      "bidir-cap",
      {
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: "bidir-cap",
        name: "Bidir Cap",
        permissions: { memoryRead: ["day"] },
      },
      BIDIR_SERVER
    );

    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    registerPluginHostReader({
      async read(_scope, query) {
        started += 1;
        if (started === 4) {
          queueMicrotask(() => release?.());
        }
        await gate;
        return { n: query.n };
      },
    });

    const loaded = await loadPlugins(root);
    expect(loaded).toEqual({ loaded: ["bidir-cap"], skipped: [] });
    const tool = registeredPluginTools().find(
      (t) => t.name === "bidir_cap_probe"
    );
    const BurstReply = z.object({
      error: z.object({ code: z.number(), message: z.string() }).optional(),
      result: z.unknown().optional(),
    });
    const replies = z
      .array(BurstReply)
      .parse(await tool?.run({ mode: "burst-5" }));
    expect(replies).toHaveLength(5);
    const okCount = replies.filter((r) => r.result !== undefined).length;
    const rejected = replies.filter((r) => r.error?.code === -32_000);
    expect(okCount).toBe(4);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.error?.message).toContain(
      "too many concurrent host requests"
    );
  });
});

describe("plugin domain events (notifyPluginEvent)", () => {
  test("refuses plugin declaring events when manifest.capabilities omits 'events'", async () => {
    const root = makeTempDir();
    writeSubprocessPlugin(
      root,
      "undeclared-events",
      {
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        events: ["day.closed"],
        id: "undeclared-events",
        name: "Undeclared Events",
      },
      BIDIR_SERVER
    );

    const res = await loadPlugins(root);
    expect(res.loaded).toEqual([]);
    expect(res.skipped).toHaveLength(1);
    expect(res.skipped[0]?.reason).toContain("undeclared capability: events");
  });

  test("delivers subscribed events to subprocesses, skips unsubscribed, isolates crashes, and clears on closePlugins", async () => {
    const root = makeTempDir();
    const outGood = join(root, "good-events.jsonl");
    const outOther = join(root, "other-events.jsonl");

    const makeEventServer = (logFile: string, failOnEvent = false) => `
import { appendFileSync } from "node:fs";
const decoder = new TextDecoder();
let buf = "";
function write(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}
process.stdin.on("data", (chunk) => {
  buf += decoder.decode(chunk, { stream: true });
  let nl = buf.indexOf("\\n");
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    nl = buf.indexOf("\\n");
    if (!line) continue;
    const req = JSON.parse(line);
    if (req.method === "initialize") {
      write({ id: req.id, jsonrpc: "2.0", result: { id: req.params.id, name: "Evt" } });
    } else if (req.method === "events.notify") {
      if (${failOnEvent ? "true" : "false"}) {
        process.exit(1);
      }
      appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(req.params) + "\\n");
      write({ id: req.id, jsonrpc: "2.0", result: { ok: true } });
    }
  }
});
`;

    writeSubprocessPlugin(
      root,
      "sub-good",
      {
        capabilities: ["events"],
        command: ["bun", "server.mjs"],
        events: ["message.received", "draft.created", "day.closed"],
        id: "sub-good",
        name: "Sub Good",
      },
      makeEventServer(outGood)
    );
    writeSubprocessPlugin(
      root,
      "sub-other",
      {
        capabilities: ["events"],
        command: ["bun", "server.mjs"],
        events: ["exchange.settled"],
        id: "sub-other",
        name: "Sub Other",
      },
      makeEventServer(outOther)
    );
    writeSubprocessPlugin(
      root,
      "sub-crash",
      {
        capabilities: ["events"],
        command: ["bun", "server.mjs"],
        events: ["message.received"],
        id: "sub-crash",
        name: "Sub Crash",
      },
      makeEventServer(join(root, "crash.jsonl"), true)
    );

    const loaded = await loadPlugins(root);
    expect(loaded.loaded.toSorted()).toEqual([
      "sub-crash",
      "sub-good",
      "sub-other",
    ]);

    // Crashing plugin must NOT reject notifyPluginEvent or block sub-good.
    await notifyPluginEvent({
      at: "2026-12-25T10:00:00Z",
      entityId: "msg:whatsapp:1",
      meta: { chat: "chat:whatsapp:c1", source: "whatsapp" },
      type: "message.received",
    });
    await notifyPluginEvent({
      at: "2026-12-25T10:01:00Z",
      entityId: "req_123",
      type: "draft.created",
    });
    await notifyPluginEvent({
      at: "2026-12-25T23:59:00Z",
      entityId: "2026-12-25",
      type: "day.closed",
    });

    const received: unknown[] = readFileSync(outGood, "utf8")
      .trim()
      .split("\n")
      .map((l): unknown => JSON.parse(l));
    expect(received).toMatchObject([
      { entityId: "msg:whatsapp:1", type: "message.received" },
      { entityId: "req_123", type: "draft.created" },
      { entityId: "2026-12-25", type: "day.closed" },
    ]);

    // sub-other was only subscribed to exchange.settled -> never written.
    expect(() => readFileSync(outOther, "utf8")).toThrow();

    // closePlugins() clears listeners so subsequent events are not delivered.
    closePlugins();
    await notifyPluginEvent({
      at: "2026-12-26T00:00:00Z",
      entityId: "2026-12-26",
      type: "day.closed",
    });
    const afterClose = readFileSync(outGood, "utf8").trim().split("\n");
    expect(afterClose).toHaveLength(3);
  });

  test("enforces allowedChats on host.memoryRead (messages/chat) and message.received events", async () => {
    const root = makeTempDir();
    const dataRoot = makeTempDir("life-plugin-data-");
    const outFile = join(root, "events.jsonl");

    const settingsPath = pluginSettingsPath("chat-scoped", dataRoot);
    mkdirSync(join(dataRoot, "chat-scoped"), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        _chats: "chat:whatsapp:allowed-1, chat:whatsapp:allowed-2",
      })
    );

    const seenCtx: unknown[] = [];
    registerPluginHostReader({
      read: (_scope, query, ctx) => {
        seenCtx.push({ ctx, query });
        return Promise.resolve({ ok: true });
      },
    });

    // Allowed chat succeeds and passes allowedChats in ctx.
    const okRes = await dispatchPluginHostCall(
      "chat-scoped",
      { memoryRead: ["chat", "messages"] },
      "host.memoryRead",
      { query: { chat: "chat:whatsapp:allowed-1" }, scope: "chat" },
      undefined,
      dataRoot
    );
    expect(okRes).toEqual({ ok: true });
    expect(seenCtx[0]).toEqual({
      ctx: {
        allowedChats: ["chat:whatsapp:allowed-1", "chat:whatsapp:allowed-2"],
        pluginId: "chat-scoped",
      },
      query: { chat: "chat:whatsapp:allowed-1" },
    });

    // Disallowed chat is rejected with -32003.
    await expect(
      dispatchPluginHostCall(
        "chat-scoped",
        { memoryRead: ["chat", "messages"] },
        "host.memoryRead",
        { query: { chat: "chat:whatsapp:blocked-9" }, scope: "chat" },
        undefined,
        dataRoot
      )
    ).rejects.toThrow("allowedChats");

    // message.received filtering via allowedChats.
    writeSubprocessPlugin(
      root,
      "chat-scoped",
      {
        capabilities: ["events"],
        command: ["bun", "server.mjs"],
        events: ["message.received", "exchange.settled"],
        id: "chat-scoped",
        name: "Chat Scoped",
      },
      `
import { appendFileSync } from "node:fs";
const decoder = new TextDecoder();
let buf = "";
function write(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
process.stdin.on("data", (chunk) => {
  buf += decoder.decode(chunk, { stream: true });
  let nl;
  while ((nl = buf.indexOf("\\n")) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const req = JSON.parse(line);
    if (req.method === "initialize") {
      write({ id: req.id, jsonrpc: "2.0", result: { id: req.params.id, name: "Chat Scoped" } });
    } else if (req.method === "events.notify") {
      appendFileSync(${JSON.stringify(outFile)}, JSON.stringify(req.params) + "\\n");
      write({ id: req.id, jsonrpc: "2.0", result: { ok: true } });
    }
  }
});
`
    );

    await loadPlugins(root);
    await notifyPluginEvent(
      {
        at: "2026-12-26T10:00:00Z",
        entityId: "msg:whatsapp:blocked",
        meta: { chat: "chat:whatsapp:blocked-9", source: "whatsapp" },
        type: "message.received",
      },
      { dataRoot }
    );
    await notifyPluginEvent(
      {
        at: "2026-12-26T10:01:00Z",
        entityId: "msg:whatsapp:allowed",
        meta: { chat: "chat:whatsapp:allowed-2", source: "whatsapp" },
        type: "message.received",
      },
      { dataRoot }
    );
    await notifyPluginEvent(
      {
        at: "2026-12-26T10:02:00Z",
        entityId: "dec_abc",
        meta: { option: "allow", via: "connector" },
        type: "exchange.settled",
      },
      { dataRoot }
    );

    const delivered: unknown[] = readFileSync(outFile, "utf8")
      .trim()
      .split("\n")
      .map((l): unknown => JSON.parse(l));
    expect(delivered).toMatchObject([
      { entityId: "msg:whatsapp:allowed", type: "message.received" },
      { entityId: "dec_abc", type: "exchange.settled" },
    ]);
  });

  test("host.submitCard validates capability, schema, action, rate-limit, and settles strictly-once via registerPendingPluginAction", async () => {
    const root = makeTempDir();
    const executedPayloads: unknown[] = [];

    const CARD_PLUGIN_SERVER = `
const decoder = new TextDecoder();
let buf = "";
const pendingHost = new Map();
function write(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
function callHost(id, method, params) {
  return new Promise((resolve) => {
    pendingHost.set(id, resolve);
    write({ id, jsonrpc: "2.0", method, params });
  });
}
async function handle(req) {
  if (req.method === "initialize") {
    write({
      id: req.id,
      jsonrpc: "2.0",
      result: {
        actions: [{ description: "Approve item", name: "approve_item" }],
        id: req.params.id,
        name: "Card Plugin",
        tools: [{ description: "Triggers host.submitCard", input: { mode: { type: "string" } }, name: "trigger" }],
      },
    });
    return;
  }
  if (req.method === "tools.call") {
    const mode = req.params.args.mode;
    const params =
      mode === "extra-chat"
        ? { action: "approve_item", chat: "chat:whatsapp:spoof", title: "Spoof" }
        : mode === "unknown-action"
          ? { action: "nope_action", title: "Unknown" }
          : { action: "approve_item", body: "Needs owner tap", params: { itemId: 42 }, title: "Approve item 42" };
    const res = await callHost("sc-" + mode + "-" + Math.random(), "host.submitCard", params);
    write({ id: req.id, jsonrpc: "2.0", result: res });
    return;
  }
  if (req.method === "actions.execute") {
    write({ id: req.id, jsonrpc: "2.0", result: { executed: req.params.payload } });
    return;
  }
}
process.stdin.on("data", (chunk) => {
  buf += decoder.decode(chunk, { stream: true });
  let nl;
  while ((nl = buf.indexOf("\\n")) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method) {
      void handle(msg);
    } else if (pendingHost.has(msg.id)) {
      const r = pendingHost.get(msg.id);
      pendingHost.delete(msg.id);
      r(msg);
    }
  }
});
`;

    writeSubprocessPlugin(
      root,
      "card-plugin",
      {
        capabilities: ["actions", "tools"],
        command: ["bun", "server.mjs"],
        id: "card-plugin",
        name: "Card Plugin",
      },
      CARD_PLUGIN_SERVER
    );

    await setPluginEnabled("card-plugin", true, root);
    const loaded = await loadPlugins(root);
    expect(loaded.loaded).toEqual(["card-plugin"]);

    let cardSeq = 0;
    const now0 = Date.parse("2026-12-26T12:00:00.000Z");
    const clockFile = join(root, "clock.txt");
    const setFakeNow = (ms: number) => {
      writeFileSync(clockFile, new Date(ms).toISOString());
    };
    process.env.LIFE_REPLAY_CLOCK = clockFile;
    let currentMs = now0;
    setFakeNow(currentMs);

    registerPluginCardSubmitter({
      submit: async (card) => {
        cardSeq += 1;
        const id = `dec_plugin_${cardSeq}`;
        await registerPendingPluginAction(
          id,
          {
            actionName: card.action,
            installId: card.installId,
            payload: card.params,
            pluginId: card.pluginId,
            requestedAt: new Date(currentMs).toISOString(),
          },
          root
        );
        return { id };
      },
    });

    // Without actions capability -> permission denied.
    await expect(
      dispatchPluginHostCall(
        "card-plugin",
        undefined,
        "host.submitCard",
        { action: "approve_item", title: "No cap" },
        ["tools"]
      )
    ).rejects.toThrow("actions capability not declared");

    const trigger = registeredPluginTools().find(
      (t) => t.name === "card_plugin_trigger"
    );
    expect(trigger).toBeDefined();

    // Extra `chat` field is rejected by strict schema.
    const spoofRes = z
      .object({ error: z.object({ code: z.number(), message: z.string() }) })
      .parse(await trigger?.run({ mode: "extra-chat" }));
    expect(spoofRes.error.code).toBe(-32_602);

    // Unknown action is rejected without touching subprocess actions.propose.
    const unknownRes = z
      .object({ error: z.object({ code: z.number(), message: z.string() }) })
      .parse(await trigger?.run({ mode: "unknown-action" }));
    expect(unknownRes.error.code).toBe(-32_602);
    expect(unknownRes.error.message).toContain("unknown plugin action");

    // 5 cards succeed within 10 minutes; 6th is rate-limited.
    for (let i = 1; i <= 5; i += 1) {
      const ok = z
        .object({ result: z.object({ id: z.string(), ok: z.literal(true) }) })
        .parse(await trigger?.run({ mode: `ok-${i}` }));
      expect(ok.result.id).toBe(`dec_plugin_${i}`);
    }
    const sixth = z
      .object({ error: z.object({ code: z.number(), message: z.string() }) })
      .parse(await trigger?.run({ mode: "ok-6" }));
    expect(sixth.error.code).toBe(-32_004);
    expect(sixth.error.message).toContain("rate limit exceeded");

    // Advancing clock past 10 minutes allows submitting again.
    currentMs = now0 + 10 * 60 * 1000 + 1;
    setFakeNow(currentMs);
    const seventh = z
      .object({ result: z.object({ id: z.string(), ok: z.literal(true) }) })
      .parse(await trigger?.run({ mode: "ok-7" }));
    expect(seventh.result.id).toBe("dec_plugin_6");

    // Tap Allow on phone settles strictly once and executes the plugin action.
    const settled = await settlePluginAction("dec_plugin_1", ["allow"], root);
    expect(settled).toEqual({
      actionName: "approve_item",
      executed: true,
      pluginId: "card-plugin",
      result: { executed: { itemId: 42 } },
    });
    // Second tap is a no-op (strictly once).
    const repeat = await settlePluginAction("dec_plugin_1", ["allow"], root);
    expect(repeat).toBeNull();
    expect(executedPayloads).toEqual([]);
  });
});
