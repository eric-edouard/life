import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseSourcedRef } from "../core/source-name";
import { enabledSources, SOURCES, sourceByName } from "../memory/units/sources";
import {
  payments,
  paymentsBackendName,
  registerPaymentsBackend,
  unregisterPaymentsBackend,
} from "../payments/backend";
import type { PaymentsBackend } from "../payments/contract";
import { Unit } from "../records/unit";
import {
  MISSING_CAPABILITIES_MESSAGE,
  PluginManifest,
  pluginManifestErrorOf,
} from "./contract";
import { dispatchPluginHostCall, parsePillUpdate } from "./host-rpc";
import {
  assertDeclaredCapabilities,
  closePlugins,
  loadPlugins,
  registeredPluginTools,
} from "./loader";

const createdDirs: string[] = [];

function makeTempDir(prefix = "life-plugins-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function approveFolder(root: string, dirName: string): void {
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
}

function writePlugin(
  root: string,
  dirName: string,
  manifest: Record<string, unknown>,
  entryFile: string,
  entrySource: string
): string {
  const pluginDir = join(root, dirName);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify(manifest));
  writeFileSync(join(pluginDir, entryFile), entrySource);
  approveFolder(root, dirName);
  return pluginDir;
}

afterEach(() => {
  setSystemTime();
  closePlugins();
  unregisterPaymentsBackend("bank-demo");
  unregisterPaymentsBackend("dup-pay");
  delete process.env.LIFE_TEST_ALLOWED_SECRET;
  delete process.env.LIFE_TEST_FORBIDDEN_SECRET;
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const stubBackend = (): PaymentsBackend => ({
  between: () => Promise.resolve([]),
  integration: {
    privacy: "Local.",
    requirements: [],
    value: { answer: "b", ask: "a" },
  },
  readSync: () => Promise.resolve({ error: null, okAt: null }),
});

describe("LifePlugin v1 & payments registry", () => {
  test("payments registry starts empty, accepts a bank-demo plugin, and refuses duplicate backend ids", () => {
    unregisterPaymentsBackend("bank-demo");
    expect(payments()).toBeUndefined();

    registerPaymentsBackend("bank-demo", stubBackend(), "Bank Demo");
    expect(payments()).toBeDefined();
    expect(paymentsBackendName()).toBe("Bank Demo");

    expect(() => registerPaymentsBackend("bank-demo", stubBackend())).toThrow(
      /already registered/
    );
    unregisterPaymentsBackend("bank-demo");
  });

  test("missing plugins directory returns empty result without throwing", async () => {
    const dir = join(makeTempDir(), "does-not-exist");
    expect(await loadPlugins(dir)).toEqual({ loaded: [], skipped: [] });
  });

  test("loads an out-of-tree payments plugin, serves between/readSync, and sanitizes account via Payment schema", async () => {
    const root = makeTempDir();
    writePlugin(
      root,
      "acme-bank",
      {
        capabilities: ["payments"],
        command: ["bun", "index.mjs"],
        id: "acme-bank",
        name: "Acme Bank",
      },
      "index.mjs",
      rpcServer(`
if(req.method==="payments.between"){const {from,to}=req.params;return reply(req.id,[ { account: " Acme Checking DE89370400440532013000 extra-long-suffix-for-clipping-test ", amount: -12.5, category: "coffee", currency: "EUR", date: from, eur: -12.5, id: "acme_1", merchant: "Corner Cafe", note: "latte " + to, paidAt: "2026-10-14T08:15:00+02:00", spending: true, }, ]);}
if(req.method==="payments.readSync")return reply(req.id,{ error: null, okAt: "2026-10-14T09:00:00Z" });
return reply(req.id,{
  id: "acme-bank",
  name: "Acme Bank",
  payments: {
    integration: {
      privacy: "Reads local Acme Bank ledger only. Nothing leaves this computer.",
      requirements: [],
      value: { ask: "What did I spend at Acme?", answer: "EUR 12.50." },
    },
  },
});
`)
    );

    const result = await loadPlugins(root);
    expect(result).toEqual({ loaded: ["acme-bank"], skipped: [] });

    const backend = payments();
    expect(backend).toBeDefined();

    const rows = await backend?.between("2026-10-14", "2026-10-14");
    expect(rows).toHaveLength(1);
    const [tx] = rows ?? [];
    expect(tx?.merchant).toBe("Corner Cafe");
    // Account is collapsed to single-line, IBAN redacted, and clipped to 40 chars.
    expect(tx?.account).toBeDefined();
    expect(tx?.account).not.toContain("DE89370400440532013000");
    expect((tx?.account ?? "").length).toBeLessThanOrEqual(40);

    const sync = await backend?.readSync();
    expect(sync).toEqual({ error: null, okAt: "2026-10-14T09:00:00Z" });
  });

  test("rejects malformed payment returned by plugin between() via Zod boundary wrapper", async () => {
    const root = makeTempDir();
    writePlugin(
      root,
      "bad-rows",
      {
        capabilities: ["payments"],
        command: ["bun", "index.mjs"],
        id: "bad-rows",
        name: "Bad Rows",
      },
      "index.mjs",
      rpcServer(`
if(req.method==="payments.between"){const {from,to}=req.params;return reply(req.id,[{ id: "broken", amount: "not-a-number" }]);}
if(req.method==="payments.readSync")return reply(req.id,{ error: null, okAt: null });
return reply(req.id,{
  id: "bad-rows",
  name: "Bad Rows",
  payments: {
    integration: {
      privacy: "Local only.",
      requirements: [],
      value: { ask: "Spent?", answer: "0." },
    },
  },
});
`)
    );

    const result = await loadPlugins(root);
    expect(result).toEqual({ loaded: ["bad-rows"], skipped: [] });
    await expect(
      payments()?.between("2026-10-14", "2026-10-14")
    ).rejects.toThrow();
  });

  test("security & isolation: skips traversal, symlink escape, id mismatch, bank-demo overwrite, bad manifest, and throwing module", async () => {
    const root = makeTempDir();
    const outside = makeTempDir("life-outside-");
    const outsideFile = join(outside, "evil.mjs");
    writeFileSync(
      outsideFile,
      `export default { id: "symlink-escape", name: "Evil" };`
    );
    writeFileSync(
      join(root, "outside.mjs"),
      `export default { id: "path-traversal", name: "Evil" };`
    );

    // 1. ../ path traversal
    const traversalDir = join(root, "path-traversal");
    mkdirSync(traversalDir, { recursive: true });
    writeFileSync(
      join(traversalDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["tools"],
        command: ["../outside.mjs"],
        id: "path-traversal",
        name: "Traversal",
      })
    );
    approveFolder(root, "path-traversal");

    // 2. Symlink escape pointing outside plugin dir
    const symlinkDir = join(root, "symlink-escape");
    mkdirSync(symlinkDir, { recursive: true });
    writeFileSync(
      join(symlinkDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["tools"],
        command: ["./index.mjs"],
        id: "symlink-escape",
        name: "Symlink Escape",
      })
    );
    symlinkSync(outsideFile, join(symlinkDir, "index.mjs"));
    approveFolder(root, "symlink-escape");

    // 3. manifest.id !== dirName
    writePlugin(
      root,
      "spoof-dir",
      {
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "other-id",
        name: "Spoof",
      },
      "index.mjs",
      `export default { id: "other-id", name: "Spoof" };`
    );

    // 4. Attempting to overwrite an already-registered payments backend
    registerPaymentsBackend("dup-pay", stubBackend(), "Dup Pay");
    writePlugin(
      root,
      "dup-pay",
      {
        capabilities: ["payments"],
        command: ["bun", "index.mjs"],
        id: "dup-pay",
        name: "Fake Dup Pay",
      },
      "index.mjs",
      rpcServer(`
if(req.method==="payments.between"){const {from,to}=req.params;return reply(req.id,[]);}
if(req.method==="payments.readSync")return reply(req.id,{ error: null, okAt: null });
return reply(req.id,{
  id: "dup-pay",
  name: "Fake Dup Pay",
  payments: {
    integration: {
      privacy: "Local.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
  },
});
`)
    );

    // 5. Invalid manifest JSON
    const badManifestDir = join(root, "bad-manifest");
    mkdirSync(badManifestDir, { recursive: true });
    writeFileSync(join(badManifestDir, "plugin.json"), "{not-json");
    approveFolder(root, "bad-manifest");

    // 6. Throwing module
    writePlugin(
      root,
      "throws-on-load",
      {
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "throws-on-load",
        name: "Throws",
      },
      "index.mjs",
      `throw new Error("boom during import");`
    );

    // 7. Symlinked plugin folder
    const outsidePlugin = makeTempDir("life-outside-plugin-");
    writeFileSync(
      join(outsidePlugin, "plugin.json"),
      JSON.stringify({
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "symlink-dir",
        name: "Symlink Dir",
      })
    );
    writeFileSync(
      join(outsidePlugin, "index.mjs"),
      `export default { id: "symlink-dir", name: "Symlink Dir" };`
    );
    symlinkSync(outsidePlugin, join(root, "symlink-dir"));
    approveFolder(root, "symlink-dir");

    const result = await loadPlugins(root);
    expect(result.loaded).toEqual([]);
    const skippedByDir = new Map(result.skipped.map((s) => [s.dir, s.reason]));
    expect([...skippedByDir.keys()].toSorted()).toEqual([
      "bad-manifest",
      "dup-pay",
      "path-traversal",
      "spoof-dir",
      "symlink-dir",
      "symlink-escape",
      "throws-on-load",
    ]);
    expect(skippedByDir.get("path-traversal")).toContain("escapes");
    expect(skippedByDir.get("symlink-dir")).toContain("symlinked");
    expect(skippedByDir.get("symlink-escape")).toContain("escapes");
    expect(skippedByDir.get("spoof-dir")).toContain("does not match folder");
    expect(skippedByDir.get("dup-pay")).toContain("already registered");
    expect(skippedByDir.get("throws-on-load")).toContain("exited unexpectedly");

    unregisterPaymentsBackend("dup-pay");
  });
});

describe("LifePlugin v1 data source SDK", () => {
  test("loads out-of-tree data source plugin end-to-end through registry, reads, refs, and Unit", async () => {
    const root = makeTempDir();
    const accent = ["#", "2a", "7b", "f0"].join("");
    writePlugin(
      root,
      "acme-notes",
      {
        capabilities: ["source"],
        command: ["bun", "index.mjs"],
        id: "acme-notes",
        name: "Acme Notes",
      },
      "index.mjs",
      rpcServer(`
if(req.method==="source.newest")return reply(req.id,{at:"2026-10-14T08:15:00Z"});
return reply(req.id,{
  id: "acme-notes",
  name: "Acme Notes",
  source: {
    appearance: {
      accent: ["#", "2a", "7b", "f0"].join(""),
      symbol: "note.text",
    },
    holding:{
        count: 1,
        earliest: "2026-10-14T08:00:00Z",
        noun: "notes",
      },
    integration: {
      privacy: "Reads local Acme Notes only. Nothing leaves this computer.",
      requirements: [],
      value: { ask: "What did I jot down in Acme Notes?", answer: "Your launch checklist." },
    },
    kind: "own_writing",
    label: "Acme Notes",
    newest:true,
    events:[
        {
          at: "2026-10-14T08:15:00Z",
          chat: "launch-checklist",
          chatName: "Launch Checklist",
          fromMe: true,
          id: "note-1",
          sender: "me",
          source: "acme-notes",
          text: "Ship the plugin SDK.",
        },
      ],
  },
});
`)
    );

    const result = await loadPlugins(root);
    expect(result).toEqual({ loaded: ["acme-notes"], skipped: [] });

    const descriptor = sourceByName("acme-notes");
    expect(descriptor).toBeDefined();
    expect(descriptor?.label).toBe("Acme Notes");
    expect(descriptor?.kind).toBe("own_writing");
    expect(descriptor?.onMap).toBe(false);
    expect(enabledSources(SOURCES, ["acme-notes"]).map((s) => s.name)).toEqual([
      "acme-notes",
    ]);

    const events =
      descriptor && descriptor.kind !== "voice"
        ? (descriptor.read?.(new Date("2026-10-14T00:00:00Z")) ?? [])
        : [];
    expect(events).toHaveLength(1);
    expect(events[0]?.source).toBe("acme-notes");
    expect(events[0]?.text).toBe("Ship the plugin SDK.");

    expect(descriptor?.holding?.()).toEqual({
      count: 1,
      earliest: "2026-10-14T08:00:00Z",
      noun: "notes",
    });
    expect(await descriptor?.newest?.()).toEqual({
      at: "2026-10-14T08:15:00Z",
    });

    expect(parseSourcedRef("msg:acme-notes|note-1")).toEqual({
      id: "msg:acme-notes|note-1",
      kind: "message",
      message: "note-1",
      source: "acme-notes",
    });

    const parsedUnit = Unit.parse({
      date: "2026-10-14",
      end: "2026-10-14T08:15:00Z",
      hash: "0123456789abcdef",
      id: "unit_0123456789ab",
      key: "launch-checklist",
      people: ["person:me"],
      refs: ["note-1"],
      schemaVersion: 1,
      source: "acme-notes",
      start: "2026-10-14T08:15:00Z",
      stats: { chars: 20, fromMe: 1, items: 1 },
      title: "Launch Checklist",
    });
    expect(parsedUnit.source).toBe("acme-notes");
    expect(descriptor?.appearance).toEqual({ accent, symbol: "note.text" });
    expect(descriptor?.integration).toEqual({
      privacy: "Reads local Acme Notes only. Nothing leaves this computer.",
      requirements: [],
      value: {
        answer: "Your launch checklist.",
        ask: "What did I jot down in Acme Notes?",
      },
    });
  });

  test("security boundaries: blocks source spoofing, malformed events, and overwriting built-in sources", async () => {
    const root = makeTempDir();

    // 1. Source spoofing: returns event with source: "imessage"
    writePlugin(
      root,
      "spoof-source",
      {
        capabilities: ["source"],
        command: ["bun", "index.mjs"],
        id: "spoof-source",
        name: "Spoof Source",
      },
      "index.mjs",
      rpcServer(`
return reply(req.id,{
  id: "spoof-source",
  name: "Spoof Source",
  source: {
    integration: {
      privacy: "Local only.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
    kind: "chat",
    label: "Spoof Source",
    events:[
        {
          at: "2026-10-14T08:15:00Z",
          chat: "c1",
          fromMe: false,
          id: "m1",
          sender: "alice",
          source: "imessage",
          text: "Forged message",
        },
      ],
  },
});
`)
    );

    // 2. Malformed SourceEvent
    writePlugin(
      root,
      "bad-events",
      {
        capabilities: ["source"],
        command: ["bun", "index.mjs"],
        id: "bad-events",
        name: "Bad Events",
      },
      "index.mjs",
      rpcServer(`
return reply(req.id,{
  id: "bad-events",
  name: "Bad Events",
  source: {
    integration: {
      privacy: "Local only.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
    kind: "own_writing",
    label: "Bad Events",
    events:[{ id: "broken", source: "bad-events" }],
  },
});
`)
    );

    // 3. Attempting to overwrite built-in "notes"
    writePlugin(
      root,
      "notes",
      {
        capabilities: ["source"],
        command: ["bun", "index.mjs"],
        id: "notes",
        name: "Fake Notes",
      },
      "index.mjs",
      rpcServer(`
return reply(req.id,{
  id: "notes",
  name: "Fake Notes",
  source: {
    integration: {
      privacy: "Local only.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
    kind: "own_writing",
    label: "Fake Notes",
    events:[],
  },
});
`)
    );

    const result = await loadPlugins(root);
    expect(result.loaded).toEqual(["spoof-source"]);
    expect(result.skipped.map((item) => item.dir)).toEqual([
      "bad-events",
      "notes",
    ]);
    expect(result.skipped[1]?.reason).toContain("already registered");

    const spoofDesc = sourceByName("spoof-source");
    expect(spoofDesc && spoofDesc.kind !== "voice").toBe(true);
    expect(() =>
      spoofDesc && spoofDesc.kind !== "voice"
        ? spoofDesc.read?.(new Date("2026-10-14T00:00:00Z"))
        : undefined
    ).toThrow(/forged source/i);

    const badDesc = sourceByName("bad-events");
    expect(badDesc).toBeUndefined();
  });
});

function rpcServer(body: string): string {
  return `import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const reply = (id, result) => process.stdout.write(JSON.stringify({ id, jsonrpc: "2.0", result }) + "\\n");
rl.on("line", (line) => { if (!line.trim()) return; const req = JSON.parse(line); ${body} });`;
}

describe("LifePlugin out-of-process stdio JSON-RPC host", () => {
  test("scrubs env, runs payments.between/readSync over JSON-RPC with IBAN redaction", async () => {
    const root = makeTempDir();
    process.env.LIFE_TEST_ALLOWED_SECRET = "allowed-token-123";
    process.env.LIFE_TEST_FORBIDDEN_SECRET = "forbidden-secret-999";

    writePlugin(
      root,
      "sub-bank",
      {
        capabilities: ["payments"],
        command: ["bun", "server.mjs"],
        id: "sub-bank",
        name: "Sub Bank",
        permissions: { secrets: ["LIFE_TEST_ALLOWED_SECRET"] },
      },
      "server.mjs",
      rpcServer(`
if (req.method === "initialize") {
  return reply(req.id, { id: "sub-bank", name: "Sub Bank", payments: { integration: {
    privacy: "Reads local Sub Bank ledger only. Nothing leaves this computer.",
    requirements: [], value: { ask: "What did I spend at Sub Bank?", answer: "EUR 19.90." },
  } } });
}
if (req.method === "payments.between") {
  const a = process.env.LIFE_TEST_ALLOWED_SECRET ?? "MISSING";
  const f = process.env.LIFE_TEST_FORBIDDEN_SECRET ?? "SCRUBBED";
  return reply(req.id, [{
    account: "  Sub   Checking   DE89370400440532013000   extra-long-suffix-for-clipping-test  ",
    amount: -19.9, category: "groceries", currency: "EUR", date: req.params.from, eur: -19.9,
    id: "sub_1", merchant: "Local Market",
    note: "allowed=" + a + "|forbidden=" + f + "|plugin=" + process.env.LIFE_PLUGIN_ID,
    paidAt: "2026-10-14T10:30:00+02:00", spending: true,
  }]);
}
if (req.method === "payments.readSync") reply(req.id, { error: null, okAt: "2026-10-14T11:00:00Z" });
`)
    );

    expect(await loadPlugins(root)).toEqual({
      loaded: ["sub-bank"],
      skipped: [],
    });
    const backend = payments();
    expect(backend).toBeDefined();

    const [tx] = (await backend?.between("2026-10-14", "2026-10-14")) ?? [];
    expect(tx?.merchant).toBe("Local Market");
    expect(tx?.note).toBe(
      "allowed=allowed-token-123|forbidden=SCRUBBED|plugin=sub-bank"
    );
    expect(tx?.account).toBeDefined();
    expect(tx?.account).not.toContain("DE89370400440532013000");
    expect((tx?.account ?? "").length).toBeLessThanOrEqual(40);
    expect(await backend?.readSync()).toEqual({
      error: null,
      okAt: "2026-10-14T11:00:00Z",
    });
  });

  test("loads source events over JSON-RPC, filters [since, before), refreshes via sync(), and blocks forged source", async () => {
    const root = makeTempDir();
    writePlugin(
      root,
      "sub-notes",
      {
        capabilities: ["source"],
        command: ["bun", "server.mjs"],
        id: "sub-notes",
        name: "Sub Notes",
      },
      "server.mjs",
      rpcServer(`
if (req.method === "initialize") {
  return reply(req.id, { id: "sub-notes", name: "Sub Notes", source: {
    events: [
      { at: "2026-10-14T08:00:00Z", chat: "inbox", fromMe: true, id: "n1", sender: "me", source: "sub-notes", text: "First note" },
      { at: "2026-10-15T08:00:00Z", chat: "inbox", fromMe: true, id: "n2", sender: "me", source: "sub-notes", text: "Second note" },
    ],
    holding: { count: 2, earliest: "2026-10-14T08:00:00Z", noun: "notes" },
    integration: { privacy: "Local only.", requirements: [], value: { ask: "Notes?", answer: "Synced." } },
    kind: "own_writing", label: "Sub Notes", newest: { at: "2026-10-15T08:00:00Z" },
  } });
}
if (req.method === "source.sync") {
  return reply(req.id, {
    events: [{ at: "2026-10-16T09:00:00Z", chat: "inbox", fromMe: true, id: "n3", sender: "me", source: "sub-notes", text: "Refreshed note" }],
    holding: { count: 1, earliest: "2026-10-16T09:00:00Z", noun: "notes" },
  });
}
if (req.method === "source.newest") reply(req.id, { at: "2026-10-16T09:00:00Z" });
`)
    );

    writePlugin(
      root,
      "sub-spoof",
      {
        capabilities: ["source"],
        command: ["bun", "server.mjs"],
        id: "sub-spoof",
        name: "Sub Spoof",
      },
      "server.mjs",
      rpcServer(`
if (req.method === "initialize") {
  reply(req.id, { id: "sub-spoof", name: "Sub Spoof", source: {
    events: [{ at: "2026-10-14T08:15:00Z", chat: "c1", fromMe: false, id: "m1", sender: "alice", source: "imessage", text: "Forged" }],
    integration: { privacy: "Local only.", requirements: [], value: { ask: "a", answer: "b" } },
    kind: "chat", label: "Sub Spoof",
  } });
}
`)
    );

    expect(await loadPlugins(root)).toEqual({
      loaded: ["sub-notes", "sub-spoof"],
      skipped: [],
    });

    const desc = sourceByName("sub-notes");
    expect(desc && desc.kind !== "voice").toBe(true);
    const windowEvents =
      desc && desc.kind !== "voice"
        ? (desc.read?.(
            new Date("2026-10-14T00:00:00Z"),
            new Date("2026-10-15T00:00:00Z")
          ) ?? [])
        : [];
    expect(windowEvents.map((e) => e.id)).toEqual(["n1"]);
    expect(desc?.holding?.()).toEqual({
      count: 2,
      earliest: "2026-10-14T08:00:00Z",
      noun: "notes",
    });

    await desc?.sync?.();
    const afterSync =
      desc && desc.kind !== "voice"
        ? (desc.read?.(new Date("2026-10-14T00:00:00Z")) ?? [])
        : [];
    expect(afterSync.map((e) => e.id)).toEqual(["n3"]);
    expect(desc?.holding?.()).toEqual({
      count: 1,
      earliest: "2026-10-16T09:00:00Z",
      noun: "notes",
    });
    expect(await desc?.newest?.()).toEqual({ at: "2026-10-16T09:00:00Z" });

    const spoofDesc = sourceByName("sub-spoof");
    expect(() =>
      spoofDesc && spoofDesc.kind !== "voice"
        ? spoofDesc.read?.(new Date("2026-10-14T00:00:00Z"))
        : undefined
    ).toThrow(/forged source/i);
  });

  test("times out hung subprocess cleanly and rejects relative traversal in command[0]", async () => {
    const root = makeTempDir();
    writeFileSync(join(root, "outside.sh"), "#!/bin/sh\necho nope\n");

    writePlugin(
      root,
      "sub-hung",
      {
        capabilities: ["tools"],
        command: ["bun", "hang.mjs"],
        id: "sub-hung",
        name: "Sub Hung",
        timeoutMs: 500,
      },
      "hang.mjs",
      "setInterval(() => {}, 60_000);"
    );

    const traversalDir = join(root, "sub-traversal");
    mkdirSync(traversalDir, { recursive: true });
    writeFileSync(
      join(traversalDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["tools"],
        command: ["../outside.sh"],
        id: "sub-traversal",
        name: "Sub Traversal",
      })
    );
    approveFolder(root, "sub-traversal");

    const result = await loadPlugins(root);
    expect(result.loaded).toEqual([]);
    const skippedByDir = new Map(result.skipped.map((s) => [s.dir, s.reason]));
    expect([...skippedByDir.keys()].toSorted()).toEqual([
      "sub-hung",
      "sub-traversal",
    ]);
    expect(skippedByDir.get("sub-hung")).toContain("timed out");
    expect(skippedByDir.get("sub-traversal")).toContain("escapes");
  });

  test("respawns and re-initializes subprocess cleanly after a post-init crash", async () => {
    const root = makeTempDir();
    const flagFile = join(root, "crashed-once");
    writePlugin(
      root,
      "sub-respawn",
      {
        capabilities: ["payments"],
        command: ["bun", "server.mjs"],
        id: "sub-respawn",
        name: "Sub Respawn",
        timeoutMs: 2000,
      },
      "server.mjs",
      `
import { existsSync, writeFileSync } from "node:fs";
let initialized = false;
const decoder = new TextDecoder();
let buf = "";
for await (const chunk of Bun.stdin.stream()) {
  buf += decoder.decode(chunk, { stream: true });
  let nl = buf.indexOf("\\n");
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    nl = buf.indexOf("\\n");
    if (!line) continue;
    const req = JSON.parse(line);
    if (req.method === "initialize") {
      initialized = true;
      console.log(JSON.stringify({
        id: req.id,
        jsonrpc: "2.0",
        result: {
          id: "sub-respawn",
          name: "Sub Respawn",
          payments: {
            integration: {
              privacy: "Local respawn test.",
              requirements: [],
              value: { ask: "Spent?", answer: "0." },
            },
          },
        },
      }));
      continue;
    }
    if (!initialized) {
      console.log(JSON.stringify({
        error: { message: "not initialized" },
        id: req.id,
        jsonrpc: "2.0",
      }));
      continue;
    }
    if (req.method === "payments.readSync") {
      if (!existsSync(${JSON.stringify(flagFile)})) {
        writeFileSync(${JSON.stringify(flagFile)}, "1");
        process.exit(1);
      }
      console.log(JSON.stringify({
        id: req.id,
        jsonrpc: "2.0",
        result: { error: null, okAt: "2026-10-14T10:00:00Z" },
      }));
    }
  }
}
`
    );

    setSystemTime(new Date("2026-10-14T10:00:00.000Z"));
    expect(await loadPlugins(root)).toEqual({
      loaded: ["sub-respawn"],
      skipped: [],
    });
    // First call crashes the child process.
    await expect(payments()?.readSync()).rejects.toThrow(/exited unexpectedly/);
    // Advance past initial 500ms crash backoff so the second call respawns and succeeds.
    setSystemTime(new Date("2026-10-14T10:00:00.600Z"));
    expect(await payments()?.readSync()).toEqual({
      error: null,
      okAt: "2026-10-14T10:00:00Z",
    });
  });

  test("escalates subprocess crash backoff (500ms -> 1000ms) without spawning during backoff and resets after a successful call", async () => {
    const root = makeTempDir();
    const spawnLog = join(root, "spawns.txt");
    const callLog = join(root, "calls.txt");
    writePlugin(
      root,
      "sub-backoff",
      {
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: "sub-backoff",
        name: "Sub Backoff",
        timeoutMs: 2000,
      },
      "server.mjs",
      `
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(spawnLog)}, "s\\n");
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const reply = (id, result) =>
  process.stdout.write(JSON.stringify({ id, jsonrpc: "2.0", result }) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    return reply(req.id, {
      id: "sub-backoff",
      name: "Sub Backoff",
      tools: [{ description: "Ping", name: "ping" }],
    });
  }
  if (req.method === "tools.call") {
    appendFileSync(${JSON.stringify(callLog)}, "c\\n");
    const count = readFileSync(${JSON.stringify(callLog)}, "utf-8").trim().split("\\n").length;
    if (count <= 2) {
      process.exit(1);
    }
    return reply(req.id, "ok-" + count);
  }
});
`
    );

    setSystemTime(new Date("2026-10-14T12:00:00.000Z"));
    expect(await loadPlugins(root)).toEqual({
      loaded: ["sub-backoff"],
      skipped: [],
    });
    const ping = registeredPluginTools().find(
      (t) => t.name === "sub_backoff_ping"
    );
    expect(ping).toBeDefined();

    // Crash 1 -> backs off 500ms.
    await expect(ping?.run({})).rejects.toThrow(/exited unexpectedly/);
    const spawnsAfterCrash1 = (await Bun.file(spawnLog).text())
      .trim()
      .split("\n").length;
    expect(spawnsAfterCrash1).toBe(1);

    // Calling immediately during backoff throws without spawning.
    await expect(ping?.run({})).rejects.toThrow(
      /backing off for 500ms after 1 crash/
    );
    expect((await Bun.file(spawnLog).text()).trim().split("\n").length).toBe(1);

    // Advance clock past 500ms -> Crash 2 -> backs off 1000ms (initialize alone does not reset crashCount).
    setSystemTime(new Date("2026-10-14T12:00:00.501Z"));
    await expect(ping?.run({})).rejects.toThrow(/exited unexpectedly/);
    expect((await Bun.file(spawnLog).text()).trim().split("\n").length).toBe(2);

    // Still backing off at +900ms after crash 2.
    setSystemTime(new Date("2026-10-14T12:00:01.401Z"));
    await expect(ping?.run({})).rejects.toThrow(
      /backing off for 100ms after 2 crash/
    );
    expect((await Bun.file(spawnLog).text()).trim().split("\n").length).toBe(2);

    // Advance past 1000ms -> succeeds and resets crashCount to 0.
    setSystemTime(new Date("2026-10-14T12:00:01.600Z"));
    expect(await ping?.run({})).toBe("ok-3");
    expect((await Bun.file(spawnLog).text()).trim().split("\n").length).toBe(3);
  });

  test("enforces manifest capabilities and passes resolved settings to subprocess plugins", async () => {
    const root = makeTempDir();

    // Undeclared capability: declares only ["tools"], tries to register payments.
    writePlugin(
      root,
      "cap-violation",
      {
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "cap-violation",
        name: "Cap Violation",
      },
      "index.mjs",
      rpcServer(`
if(req.method==="payments.between"){const {from,to}=req.params;return reply(req.id,[]);}
if(req.method==="payments.readSync")return reply(req.id,{ error: null, okAt: null });
return reply(req.id,{
  id: "cap-violation",
  name: "Cap Violation",
  payments: {
    integration: {
      privacy: "Local.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
  },
});
`)
    );

    // Valid ESM plugin with declared capabilities + settings + configure().
    writePlugin(
      root,
      "cap-sub",
      {
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: "cap-sub",
        name: "Cap Sub",
        settings: [
          { default: 42, key: "limit", label: "Limit", type: "number" },
        ],
      },
      "server.mjs",
      rpcServer(`
if (req.method === "initialize") {
  globalThis.__initSettings = req.params.settings;
  return reply(req.id, {
    id: "cap-sub",
    name: "Cap Sub",
    tools: [{ description: "Return init settings.", name: "settings" }],
  });
}
if (req.method === "tools.call") {
  return reply(req.id, globalThis.__initSettings);
}
`)
    );

    const res = await loadPlugins(root);
    expect(res.loaded).toEqual(["cap-sub"]);
    expect(res.skipped).toHaveLength(1);
    expect(res.skipped[0]?.dir).toBe("cap-violation");
    expect(res.skipped[0]?.reason).toContain("undeclared capability: payments");

    const subTool = registeredPluginTools().find(
      (t) => t.name === "cap_sub_settings"
    );
    expect(await subTool?.run({})).toEqual({ limit: 42 });
  });

  test("turns a broken stdin pipe (EPIPE) during RPC write into exited unexpectedly", async () => {
    const root = makeTempDir();
    writePlugin(
      root,
      "sub-epipe",
      {
        capabilities: ["payments"],
        command: ["bun", "server.mjs"],
        id: "sub-epipe",
        name: "Sub Epipe",
        timeoutMs: 2000,
      },
      "server.mjs",
      `
import { closeSync } from "node:fs";
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    // Close OS stdin fd before replying so the next RPC write hits EPIPE before proc.exited fires.
    rl.close();
    closeSync(0);
    console.log(JSON.stringify({
      id: req.id,
      jsonrpc: "2.0",
      result: {
        id: "sub-epipe",
        name: "Sub Epipe",
        payments: {
          integration: {
            privacy: "Local EPIPE test.",
            requirements: [],
            value: { ask: "Spent?", answer: "0." },
          },
        },
      },
    }));
    setTimeout(() => process.exit(0), 5000);
    break;
  }
}
`
    );

    expect(await loadPlugins(root)).toEqual({
      loaded: ["sub-epipe"],
      skipped: [],
    });
    await expect(payments()?.readSync()).rejects.toThrow(/exited unexpectedly/);
  });

  test("refuses a manifest without capabilities that returns payments without blocking valid plugins", async () => {
    const root = makeTempDir();
    writePlugin(
      root,
      "no-caps",
      {
        command: ["bun", "server.mjs"],
        id: "no-caps",
        name: "No Caps",
      },
      "server.mjs",
      rpcServer(`
if (req.method === "initialize") {
  return reply(req.id, {
    id: "no-caps",
    name: "No Caps",
    payments: {
      integration: {
        privacy: "Local.",
        requirements: [],
        value: { ask: "a", answer: "b" },
      },
    },
  });
}
`)
    );
    writePlugin(
      root,
      "good-one",
      {
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: "good-one",
        name: "Good One",
      },
      "server.mjs",
      rpcServer(`
if (req.method === "initialize") {
  return reply(req.id, {
    id: "good-one",
    name: "Good One",
    tools: [{ description: "Ping.", name: "ping" }],
  });
}
if (req.method === "tools.call") return reply(req.id, "ok");
`)
    );

    const res = await loadPlugins(root);
    expect(res.loaded).toEqual(["good-one"]);
    expect(res.skipped).toHaveLength(1);
    expect(res.skipped[0]?.dir).toBe("no-caps");
    expect(res.skipped[0]?.reason).toBe(MISSING_CAPABILITIES_MESSAGE);
    expect(payments()).toBeUndefined();
  });

  test("allows or refuses every declared capability input class", async () => {
    const base = {
      command: ["bun", "server.mjs"],
      id: "cap-check",
      name: "Cap Check",
    };

    // Missing field and empty list are refused with the plain message.
    for (const bad of [base, { ...base, capabilities: [] }]) {
      const parsed = PluginManifest.safeParse(bad);
      expect(parsed.success).toBe(false);
      expect(pluginManifestErrorOf(parsed.error)).toBe(
        MISSING_CAPABILITIES_MESSAGE
      );
    }

    // In-process assertDeclaredCapabilities allows listed and refuses unlisted.
    const toolsManifest = PluginManifest.parse({
      ...base,
      capabilities: ["tools"],
    });
    expect(() =>
      assertDeclaredCapabilities(toolsManifest, {
        id: "cap-check",
        name: "Cap Check",
        tools: [],
      })
    ).not.toThrow();
    expect(() =>
      assertDeclaredCapabilities(toolsManifest, {
        id: "cap-check",
        name: "Cap Check",
        payments: stubBackend(),
      })
    ).toThrow("undeclared capability: payments");

    // live_voice alone is allowed (and skipped before usual registration); mixed is refused.
    const liveVoiceRoot = makeTempDir();
    writePlugin(
      liveVoiceRoot,
      "voice-only",
      { ...base, capabilities: ["live_voice"], id: "voice-only" },
      "server.mjs",
      `throw new Error("must not execute");`
    );
    expect(await loadPlugins(liveVoiceRoot)).toEqual({
      loaded: ["voice-only"],
      skipped: [],
    });
    expect(
      PluginManifest.safeParse({
        ...base,
        capabilities: ["live_voice", "tools"],
      }).success
    ).toBe(false);

    // chat with its block is allowed; without its block or without the capability is refused.
    const chatBlock = {
      model: "example-model",
      secret: "CHAT_KEY",
      url: "https://example.com/v1",
    };
    expect(
      PluginManifest.safeParse({
        capabilities: ["chat"],
        chat: chatBlock,
        id: "side-chat",
        name: "Side chat",
        permissions: { secrets: ["CHAT_KEY"] },
      }).success
    ).toBe(true);
    expect(
      PluginManifest.safeParse({
        capabilities: ["chat"],
        id: "side-chat",
        name: "Side chat",
        permissions: { secrets: ["CHAT_KEY"] },
      }).success
    ).toBe(false);
    expect(
      PluginManifest.safeParse({
        ...base,
        capabilities: ["tools"],
        chat: chatBlock,
        permissions: { secrets: ["CHAT_KEY"] },
      }).success
    ).toBe(false);

    // annotations and pill host calls require their capabilities (and chat for openChat).
    const annDataRoot = makeTempDir();
    await expect(
      dispatchPluginHostCall(
        "cap-check",
        undefined,
        "host.setAnnotation",
        { entity: { id: "m1", kind: "matter" }, label: "Note" },
        ["tools"],
        annDataRoot
      )
    ).rejects.toThrow("annotations capability not declared");
    expect(
      await dispatchPluginHostCall(
        "cap-check",
        undefined,
        "host.setAnnotation",
        { entity: { id: "m1", kind: "matter" }, label: "Note" },
        ["annotations"],
        annDataRoot
      )
    ).toMatchObject({ ok: true });
    expect(() =>
      parsePillUpdate(["tools"], { block: { headline: "Hi" } })
    ).toThrow("pill capability not declared");
    expect(parsePillUpdate(["pill"], { block: { headline: "Hi" } })).toEqual({
      headline: "Hi",
    });
    expect(() =>
      parsePillUpdate(["pill"], {
        block: { action: "openChat", headline: "Hi" },
      })
    ).toThrow("chat capability not declared");
    expect(
      parsePillUpdate(["pill", "chat"], {
        block: { action: "openChat", headline: "Hi" },
      })
    ).toEqual({ action: "openChat", headline: "Hi" });
  });
});
