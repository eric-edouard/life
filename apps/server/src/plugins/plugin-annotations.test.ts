import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { PluginManifest } from "./contract";
import {
  annotationsForEntities,
  deletePluginAnnotation,
  pluginAnnotationsPath,
  setPluginAnnotation,
} from "./plugin-annotations";
import { createSubprocessPlugin } from "./plugin-process";
import { setPluginEnabled } from "./plugin-state";

const createdDirs: string[] = [];
const handles: { close: () => void }[] = [];

function makeTempDir(prefix = "life-plugin-annotations-"): string {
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
  for (const h of handles.splice(0)) {
    h.close();
  }
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("plugin annotations store", () => {
  test("set, batch read, update, delete, and excludes disabled plugins", () => {
    const pluginsDir = makeTempDir("life-plugins-");
    const dataRoot = makeTempDir("life-plugin-data-");

    writeSubprocessPlugin(
      pluginsDir,
      "alpha",
      {
        capabilities: ["annotations"],
        command: ["bun", "server.mjs"],
        id: "alpha",
        name: "Alpha",
      },
      ""
    );
    writeSubprocessPlugin(
      pluginsDir,
      "beta",
      {
        capabilities: ["annotations"],
        command: ["bun", "server.mjs"],
        id: "beta",
        name: "Beta",
      },
      ""
    );

    const a1 = setPluginAnnotation(
      "alpha",
      { id: "msg:whatsapp:1", kind: "message" },
      {
        detail: "Matched invoice #42",
        label: "Invoice",
        symbol: "doc",
        tone: "info",
      },
      dataRoot
    );
    expect(a1).toEqual({
      detail: "Matched invoice #42",
      label: "Invoice",
      pluginId: "alpha",
      symbol: "doc",
      tone: "info",
    });

    setPluginAnnotation(
      "beta",
      { id: "msg:whatsapp:1", kind: "message" },
      { label: "Check sender", tone: "warning" },
      dataRoot
    );
    setPluginAnnotation(
      "alpha",
      { id: "msg:whatsapp:2", kind: "message" },
      { label: "Follow up" },
      dataRoot
    );

    const both = annotationsForEntities(
      "message",
      ["msg:whatsapp:1", "msg:whatsapp:2", "msg:whatsapp:3"],
      pluginsDir,
      dataRoot
    );
    expect(both.get("msg:whatsapp:1")).toHaveLength(2);
    expect(both.get("msg:whatsapp:2")).toEqual([
      { label: "Follow up", pluginId: "alpha", tone: "neutral" },
    ]);
    expect(both.has("msg:whatsapp:3")).toBe(false);

    // Disable beta -> beta's annotations must disappear at read time.
    setPluginEnabled("beta", false, pluginsDir);
    const afterDisable = annotationsForEntities(
      "message",
      ["msg:whatsapp:1"],
      pluginsDir,
      dataRoot
    );
    expect(afterDisable.get("msg:whatsapp:1")).toEqual([a1]);

    // Enabled plugin without "annotations" capability is ignored even if annotations.json exists on disk.
    writeSubprocessPlugin(
      pluginsDir,
      "gamma",
      {
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: "gamma",
        name: "Gamma",
      },
      ""
    );
    setPluginAnnotation(
      "gamma",
      { id: "msg:whatsapp:1", kind: "message" },
      { label: "Undeclared", tone: "warning" },
      dataRoot
    );
    expect(
      annotationsForEntities(
        "message",
        ["msg:whatsapp:1"],
        pluginsDir,
        dataRoot
      ).get("msg:whatsapp:1")
    ).toEqual([a1]);

    // Delete alpha's annotation on msg 1.
    expect(
      deletePluginAnnotation(
        "alpha",
        { id: "msg:whatsapp:1", kind: "message" },
        dataRoot
      )
    ).toBe(true);
    expect(
      deletePluginAnnotation(
        "alpha",
        { id: "msg:whatsapp:1", kind: "message" },
        dataRoot
      )
    ).toBe(false);
    expect(
      annotationsForEntities(
        "message",
        ["msg:whatsapp:1"],
        pluginsDir,
        dataRoot
      ).size
    ).toBe(0);
  });

  test("enforces max 1000 entries per plugin while allowing in-place updates", () => {
    const dataRoot = makeTempDir("life-plugin-data-");
    const path = pluginAnnotationsPath("capped", dataRoot);
    mkdirSync(join(dataRoot, "capped"), { recursive: true });
    const seed: Record<string, unknown> = {};
    for (let i = 0; i < 1000; i += 1) {
      seed[`message:m${i}`] = {
        label: `Item ${i}`,
        pluginId: "capped",
        tone: "neutral",
      };
    }
    writeFileSync(path, JSON.stringify(seed));

    // Updating an existing key succeeds even at 1000 entries.
    const updated = setPluginAnnotation(
      "capped",
      { id: "m0", kind: "message" },
      { label: "Updated 0", tone: "caution" },
      dataRoot
    );
    expect(updated.label).toBe("Updated 0");

    // Adding a 1001st entry throws.
    expect(() =>
      setPluginAnnotation(
        "capped",
        { id: "m1000", kind: "message" },
        { label: "Overflow" },
        dataRoot
      )
    ).toThrow(/1000/);
  });

  test("recovers gracefully from corrupt annotations.json", () => {
    const pluginsDir = makeTempDir("life-plugins-");
    const dataRoot = makeTempDir("life-plugin-data-");
    writeSubprocessPlugin(
      pluginsDir,
      "corrupt-one",
      {
        capabilities: ["annotations"],
        command: ["bun", "server.mjs"],
        id: "corrupt-one",
        name: "Corrupt",
      },
      ""
    );
    mkdirSync(join(dataRoot, "corrupt-one"), { recursive: true });
    writeFileSync(
      pluginAnnotationsPath("corrupt-one", dataRoot),
      "{not-valid-json"
    );

    expect(
      annotationsForEntities("message", ["msg:1"], pluginsDir, dataRoot).size
    ).toBe(0);

    // Subsequent write overwrites cleanly.
    const written = setPluginAnnotation(
      "corrupt-one",
      { id: "msg:1", kind: "message" },
      { label: "Recovered" },
      dataRoot
    );
    expect(written.label).toBe("Recovered");
    expect(
      annotationsForEntities("message", ["msg:1"], pluginsDir, dataRoot).get(
        "msg:1"
      )
    ).toEqual([written]);
  });
});

const ANNOTATION_SERVER = `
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
        name: "Annotator",
        tools: [
          {
            description: "Set or delete an annotation via host reverse-RPC",
            input: {
              action: { type: "string" },
              entityId: { type: "string" },
              label: { optional: true, type: "string" },
            },
            name: "annotate",
          },
        ],
      },
    });
    return;
  }
  if (req.method === "tools.call") {
    const { action, entityId, label } = req.params.args;
    if (action === "set") {
      const res = await callHost("set-1", "host.setAnnotation", {
        detail: "Flagged by subprocess",
        entity: { id: entityId, kind: "message" },
        label: label ?? "Flagged",
        pluginId: "spoofed-other-plugin",
        symbol: "sparkles",
        tone: "caution",
      });
      write({ id: req.id, jsonrpc: "2.0", result: res });
      return;
    }
    if (action === "delete") {
      const res = await callHost("del-1", "host.deleteAnnotation", {
        entity: { id: entityId, kind: "message" },
      });
      write({ id: req.id, jsonrpc: "2.0", result: res });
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

describe("plugin host reverse-RPC (host.setAnnotation / host.deleteAnnotation)", () => {
  test("refuses -32003 when annotations capability is omitted, succeeds when declared, stamps authentic pluginId, and projects cleanly", async () => {
    const pluginsDir = makeTempDir("life-plugins-rpc-");
    const dataRoot = makeTempDir("life-plugin-data-rpc-");

    // 1. Plugin WITHOUT "annotations" capability -> -32003 on set and delete.
    const deniedManifest = PluginManifest.parse({
      capabilities: ["tools"],
      command: ["bun", "server.mjs"],
      id: "no-annot",
      name: "No Annot",
    });
    const deniedDir = writeSubprocessPlugin(
      pluginsDir,
      "no-annot",
      deniedManifest,
      ANNOTATION_SERVER
    );
    const deniedSub = await createSubprocessPlugin(
      deniedManifest,
      deniedDir,
      join(dataRoot, "no-annot")
    );
    handles.push(deniedSub.handle);
    const deniedTool = deniedSub.plugin.tools?.[0];
    expect(deniedTool).toBeDefined();

    const RpcErrorReply = z.object({
      error: z.object({ code: z.number(), message: z.string() }),
    });
    const setDenied = RpcErrorReply.parse(
      await deniedTool?.run({ action: "set", entityId: "msg:whatsapp:99" })
    );
    expect(setDenied.error.code).toBe(-32_003);
    expect(setDenied.error.message).toContain("annotations capability");

    const delDenied = RpcErrorReply.parse(
      await deniedTool?.run({ action: "delete", entityId: "msg:whatsapp:99" })
    );
    expect(delDenied.error.code).toBe(-32_003);

    // 2. Plugin WITH "annotations" capability -> succeeds, stamps authentic pluginId (ignores spoofed), projects, and deletes.
    const okManifest = PluginManifest.parse({
      capabilities: ["tools", "annotations"],
      command: ["bun", "server.mjs"],
      id: "real-annot",
      name: "Real Annot",
    });
    const okDir = writeSubprocessPlugin(
      pluginsDir,
      "real-annot",
      okManifest,
      ANNOTATION_SERVER
    );
    const okSub = await createSubprocessPlugin(
      okManifest,
      okDir,
      join(dataRoot, "real-annot")
    );
    handles.push(okSub.handle);
    const okTool = okSub.plugin.tools?.[0];
    expect(okTool).toBeDefined();

    const setRes = await okTool?.run({
      action: "set",
      entityId: "msg:whatsapp:99",
      label: "Needs review",
    });
    expect(setRes).toMatchObject({
      result: {
        annotation: {
          detail: "Flagged by subprocess",
          label: "Needs review",
          pluginId: "real-annot",
          symbol: "sparkles",
          tone: "caution",
        },
        ok: true,
      },
    });

    const projected = annotationsForEntities(
      "message",
      ["msg:whatsapp:99"],
      pluginsDir,
      dataRoot
    );
    expect(projected.get("msg:whatsapp:99")).toEqual([
      {
        detail: "Flagged by subprocess",
        label: "Needs review",
        pluginId: "real-annot",
        symbol: "sparkles",
        tone: "caution",
      },
    ]);

    const delRes = await okTool?.run({
      action: "delete",
      entityId: "msg:whatsapp:99",
    });
    expect(delRes).toMatchObject({ result: { deleted: true, ok: true } });
    expect(
      annotationsForEntities(
        "message",
        ["msg:whatsapp:99"],
        pluginsDir,
        dataRoot
      ).size
    ).toBe(0);
  });
});
