import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { registerPluginHostReader } from "./host-rpc";
import {
  closePlugins,
  loadPlugins,
  notifyPluginEvent,
  registeredPluginTools,
} from "./loader";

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
  return pluginDir;
}

afterEach(() => {
  closePlugins();
  registerPluginHostReader(null);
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
      const replies = await Promise.all([
        callHost("b1", "host.memoryRead", { query: { n: 1 }, scope: "day" }),
        callHost("b2", "host.memoryRead", { query: { n: 2 }, scope: "day" }),
        callHost("b3", "host.memoryRead", { query: { n: 3 }, scope: "day" }),
        callHost("b4", "host.memoryRead", { query: { n: 4 }, scope: "day" }),
        callHost("b5", "host.memoryRead", { query: { n: 5 }, scope: "day" }),
      ]);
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
          setTimeout(() => release?.(), 20);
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
});
