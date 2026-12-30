import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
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

import { PluginActionProposalSchema } from "./contract";
import {
  closePlugins,
  executeRegisteredPluginAction,
  loadPlugins,
} from "./loader";
import {
  clearPluginActionProposals,
  consumePluginActionProposal,
  mintPluginActionProposal,
  PLUGIN_ACTION_PROPOSAL_ID_RE,
  registerPendingPluginAction,
  settlePluginAction,
} from "./plugin-actions";
import { installPluginFromDir, removeInstalledPlugin } from "./plugin-state";

const createdDirs: string[] = [];

function makeTempDir(prefix = "life-plugin-actions-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function makeSourcePlugin(
  manifest: Record<string, unknown>,
  files: Record<string, string>
): string {
  const dir = makeTempDir("life-plugin-act-src-");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify(manifest, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

afterEach(() => {
  setSystemTime();
  closePlugins();
  clearPluginActionProposals();
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("plugin-actions proposal tokens and pending settlement", () => {
  test("PluginActionProposalSchema accepts bounded payload and rejects oversized payload (> 16 KiB)", () => {
    const ok = PluginActionProposalSchema.safeParse({
      payload: { body: "hello", issueNumber: 1 },
      summary: "Post comment",
      title: "Comment",
    });
    expect(ok.success).toBe(true);

    const oversized = PluginActionProposalSchema.safeParse({
      payload: { body: "x".repeat(17_000) },
      summary: "Too big",
      title: "Too big",
    });
    expect(oversized.success).toBe(false);
  });

  test("mintPluginActionProposal and consumePluginActionProposal enforce single-use, format, TTL expiry, and cap", () => {
    const base = new Date("2026-12-25T12:00:00.000Z");
    setSystemTime(base);

    const entry = {
      actionName: "comment_issue",
      payload: { body: "Ship it", issueNumber: 7, repo: "org/repo" },
      pluginId: "demo-plugin",
      proposal: {
        summary: "Comment on org/repo#7",
        title: "Comment on org/repo#7",
      },
    };

    const token = mintPluginActionProposal(entry);
    expect(token).toMatch(PLUGIN_ACTION_PROPOSAL_ID_RE);

    // First consume succeeds.
    expect(consumePluginActionProposal(token)).toEqual(entry);

    // Second consume fails (single-use).
    expect(() => consumePluginActionProposal(token)).toThrow(
      "Not done: unknown or expired plugin action proposal"
    );

    // Malformed or unknown tokens fail closed.
    expect(() => consumePluginActionProposal("not-a-token")).toThrow(
      "Not done: unknown or expired plugin action proposal"
    );
    expect(() =>
      consumePluginActionProposal("pp_000000000000000000000000")
    ).toThrow("Not done: unknown or expired plugin action proposal");

    // TTL expiry: 30 min + 1 ms expires token without sleeping.
    const expiring = mintPluginActionProposal(entry);
    setSystemTime(new Date(base.getTime() + 30 * 60 * 1000 + 1));
    expect(() => consumePluginActionProposal(expiring)).toThrow(
      "Not done: unknown or expired plugin action proposal"
    );

    // Max 100 entries evicts oldest entry.
    const first = mintPluginActionProposal(entry);
    let last = first;
    for (let i = 0; i < 100; i += 1) {
      last = mintPluginActionProposal(entry);
    }
    expect(() => consumePluginActionProposal(first)).toThrow(
      "Not done: unknown or expired plugin action proposal"
    );
    expect(consumePluginActionProposal(last)).toEqual(entry);
  });

  test("settlePluginAction executes strictly once on allow, deletes before execute (never retries on failure), and never executes on deny", async () => {
    const pluginsDir = makeTempDir();
    const logPath = join(makeTempDir(), "exec-log.jsonl");

    const src = makeSourcePlugin(
      {
        capabilities: ["actions"],
        command: ["bun", "index.mjs"],
        id: "act-demo",
        name: "Act Demo",
      },
      {
        "index.mjs": `
import { appendFileSync } from "node:fs";
import {createInterface} from "node:readline";
createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params}=JSON.parse(line);
 if(method==="initialize")return console.log(JSON.stringify({id,result:{id:"act-demo",name:"Act Demo",actions:["succeed","fail_once"].map(name=>({name,description:name}))}}));
 const {name:op,payload}=params;
 appendFileSync(${JSON.stringify(logPath)},JSON.stringify({op,payload})+"\\n");
 console.log(JSON.stringify(op==="fail_once"?{id,error:{message:"remote write failed"}}:{id,result:{ok:true,echoed:payload}}));
});
`,
      }
    );

    const installed = installPluginFromDir(src, { dir: pluginsDir });
    expect(await loadPlugins(pluginsDir)).toEqual({
      loaded: ["act-demo"],
      skipped: [],
    });

    // Fast-path null when pending-actions.json does not exist yet.
    expect(
      await settlePluginAction("dec_missing00001", ["allow"], pluginsDir)
    ).toBeNull();

    // 1. Deny never invokes execute and removes pending entry.
    await registerPendingPluginAction(
      "dec_deny00000001",
      {
        actionName: "succeed",
        payload: { step: "denied" },
        pluginId: "act-demo",
        installId: installed.installId,
        requestedAt: "2026-12-25T12:00:00.000Z",
      },
      pluginsDir
    );
    expect(
      await settlePluginAction("dec_deny00000001", ["deny"], pluginsDir)
    ).toEqual({
      actionName: "succeed",
      executed: false,
      pluginId: "act-demo",
    });
    expect(existsSync(logPath)).toBe(false);
    expect(
      await settlePluginAction("dec_deny00000001", ["allow"], pluginsDir)
    ).toBeNull();

    // 2. Allow executes strictly once; repeat returns null and never re-executes.
    await registerPendingPluginAction(
      "dec_allow0000001",
      {
        actionName: "succeed",
        payload: { step: "allowed" },
        pluginId: "act-demo",
        installId: installed.installId,
        requestedAt: "2026-12-25T12:01:00.000Z",
      },
      pluginsDir
    );
    expect(
      await settlePluginAction("dec_allow0000001", ["allow"], pluginsDir)
    ).toEqual({
      actionName: "succeed",
      executed: true,
      pluginId: "act-demo",
      result: { echoed: { step: "allowed" }, ok: true },
    });
    expect(
      await settlePluginAction("dec_allow0000001", ["allow"], pluginsDir)
    ).toBeNull();

    // 3. Failure deletes pending entry BEFORE executing so a second settle never retries.
    await registerPendingPluginAction(
      "dec_fail00000001",
      {
        actionName: "fail_once",
        payload: { step: "boom" },
        pluginId: "act-demo",
        installId: installed.installId,
        requestedAt: "2026-12-25T12:02:00.000Z",
      },
      pluginsDir
    );
    await expect(
      settlePluginAction("dec_fail00000001", ["allow"], pluginsDir)
    ).rejects.toThrow("remote write failed");
    expect(
      await settlePluginAction("dec_fail00000001", ["allow"], pluginsDir)
    ).toBeNull();

    // Verify exact execution count: 1 succeed + 1 fail_once = 2 lines total.
    const LogEntrySchema = z.object({ op: z.string(), payload: z.unknown() });
    const lines = readFileSync(logPath, "utf-8")
      .trim()
      .split("\n")
      .map((line) => LogEntrySchema.parse(JSON.parse(line)));
    expect(lines).toEqual([
      { op: "succeed", payload: { step: "allowed" } },
      { op: "fail_once", payload: { step: "boom" } },
    ]);

    // executeRegisteredPluginAction refuses unloaded plugin/action.
    await expect(
      executeRegisteredPluginAction("missing-plugin", "succeed", {})
    ).rejects.toThrow(/is not loaded/);
  });

  test("removeInstalledPlugin purges pending actions for that plugin while preserving others", async () => {
    const pluginsDir = makeTempDir();
    const srcA = makeSourcePlugin(
      {
        capabilities: ["actions"],
        command: ["bun", "index.mjs"],
        id: "purge-alpha",
        name: "Purge Alpha",
      },
      {
        "index.mjs":
          'export default { id: "purge-alpha", name: "Purge Alpha" };',
      }
    );
    const srcB = makeSourcePlugin(
      {
        capabilities: ["actions"],
        command: ["bun", "index.mjs"],
        id: "purge-beta",
        name: "Purge Beta",
      },
      {
        "index.mjs": 'export default { id: "purge-beta", name: "Purge Beta" };',
      }
    );

    const installedA = installPluginFromDir(srcA, { dir: pluginsDir });
    const installedB = installPluginFromDir(srcB, { dir: pluginsDir });

    await registerPendingPluginAction(
      "dec_alpha0000001",
      {
        actionName: "do_a",
        payload: { n: 1 },
        pluginId: "purge-alpha",
        installId: installedA.installId,
        requestedAt: "2026-12-25T12:00:00.000Z",
      },
      pluginsDir
    );
    await registerPendingPluginAction(
      "dec_beta00000001",
      {
        actionName: "do_b",
        payload: { n: 2 },
        pluginId: "purge-beta",
        installId: installedB.installId,
        requestedAt: "2026-12-25T12:00:00.000Z",
      },
      pluginsDir
    );

    expect(removeInstalledPlugin("purge-alpha", { dir: pluginsDir })).toBe(
      true
    );

    const remaining = z
      .record(z.string(), z.unknown())
      .parse(
        JSON.parse(
          readFileSync(join(pluginsDir, "pending-actions.json"), "utf-8")
        )
      );
    expect(Object.keys(remaining)).toEqual(["dec_beta00000001"]);
  });
});
