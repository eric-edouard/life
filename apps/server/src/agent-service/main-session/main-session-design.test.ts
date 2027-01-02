import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { agentInRole } from "../../agent-service-reads/agent-service-read";
import type { AgentPower } from "../../core/agent-role";
import { insideDataTagOf } from "../../core/data-tag";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "../../core/paths";
import * as platform from "../../core/platform";
import { setSettings } from "../../core/settings";
import { designBasics, designListOf } from "../../host/design/design-basics";
import { designCatalogAt } from "../../host/design/design-catalog-store";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { readMainBrief } from "../assignments/agent-packet";
import { register } from "../assignments/assignment-writes";
import { readsServerOf } from "../registered-agent-tools/agent-tool-mcp";
import {
  agentToolRpcOf,
  askedOf,
  callAgentToolOf,
  listAgentTools,
  seeding,
  setup,
} from "../test-support/test-agent-service";

const CommandSpec = z.object({
  argv: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});
const CatalogValues = z.record(z.string(), z.object({ value: z.string() }));

const COMMAND = /\(not shell syntax\): (.+?); on Test's words/;

test("Ask Life reads the catalog with the helper and changes it only on his words", async () => {
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const store = designCatalogAt();
  const before = store.read();
  const words = "Make the answer body font larger.";
  try {
    await askedOf(t, words, async (ref) => {
      const rules = t.fake.said[0]?.rules ?? "";
      const command = CommandSpec.parse(
        JSON.parse(COMMAND.exec(rules)?.[1] ?? "")
      );
      expect(command.env.BUN_BE_BUN).toBe("");
      const result = Bun.spawnSync(command.argv, {
        env: {
          ...process.env,
          BUN_BE_BUN: "1",
          ...command.env,
          LIFE_OWNER_DATA_DIR: OWNER_DATA_DIR,
          NODE_ENV: "development",
        },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(
        CatalogValues.parse(JSON.parse(result.stdout.toString()))[
          "answer.body.size"
        ]?.value
      ).toBe(before.basics["answer.body.size"]);
      const id = agentInRole(t.agentService.db, "main")?.id ?? "";
      const set = { kind: "set", name: "answer.body.size", value: "25" };
      const call = (change: unknown, said: string) =>
        callAgentToolOf(t, id, "change_design", { change, said });
      expect(await call(set, words)).toContain("25");
      expect(store.read().basics["answer.body.size"]).toBe("25");
      expect(await call({ kind: "undo" }, "Undo that change")).toContain(
        before.basics["answer.body.size"] ?? ""
      );
      expect(store.read().basics).toEqual(before.basics);
      t.fake.hear(ref, { kind: "words", text: "Done." });
    });
  } finally {
    rmSync(join(LIFE_STATE_DIR, "design-history.jsonl"), { force: true });
  }
});

test("the installed helper reads the catalog under BUN_BE_BUN", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-design-helper-"));
  try {
    const helper = join(
      dir,
      process.platform === "win32" ? "life.exe" : "life"
    );
    const built = Bun.spawnSync(
      [
        process.execPath,
        "build",
        "--compile",
        "--minify",
        join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts"),
        "--outfile",
        helper,
      ],
      { env: { ...process.env, NODE_ENV: "development" } }
    );
    expect(built.exitCode, built.stderr.toString()).toBe(0);
    const command = CommandSpec.parse(
      JSON.parse(COMMAND.exec(readMainBrief())?.[1] ?? "")
    );
    const result = Bun.spawnSync([helper, ...command.argv.slice(-2)], {
      env: {
        ...process.env,
        BUN_BE_BUN: "1",
        ...command.env,
        LIFE_STATE_DIR: dir,
        NODE_ENV: "development",
      },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(
      CatalogValues.parse(JSON.parse(result.stdout.toString()))[
        "answer.body.size"
      ]?.value
    ).toBe("17");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

const RpcPayload = z.object({
  error: z.unknown().optional(),
  result: z
    .object({
      content: z.array(z.object({ text: z.string() })).optional(),
      isError: z.boolean().optional(),
      tools: z.array(z.object({ name: z.string() })).optional(),
    })
    .optional(),
});

const DesignDefinition = z.object({
  choices: z.array(z.string()).optional(),
  default: z.string(),
  description: z.string(),
  hexPair: z.boolean().optional(),
  max: z.number().optional(),
  min: z.number().optional(),
  value: z.string().optional(),
});

const DesignCatalogPayload = z.object({
  basics: z.record(z.string(), z.string()).optional(),
  definitions: z.record(z.string(), DesignDefinition).optional(),
  unchanged: z.boolean().optional(),
  version: z.string(),
});

test("read_design_catalog enriches only the main session on reads and invalidates on definition or undo changes", async () => {
  const t = setup();
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const historyPath = join(LIFE_STATE_DIR, "design-history.jsonl");
  rmSync(historyPath, { force: true });

  const makeAgent = (
    role?: "host_update" | "main" | "peers" | "plugin_chat" | "reminders"
  ) => {
    const id = register(t.agentService, {
      brief: `Test brief: a made-up ${role ?? "worker"}`,
      folder: t.dir,
      runtime: "fake",
    });
    if (role !== undefined) {
      seeding(t.agentService.db).run("update agent set role = ? where id = ?", [
        role,
        id,
      ]);
    }
    return id;
  };

  const parseSseJson = (raw: string) => {
    const line = raw.split("\n").find((l) => l.startsWith("data:"));
    return RpcPayload.parse(
      JSON.parse(line !== undefined ? line.slice(5) : raw)
    );
  };

  const readAtReads = async (
    id: string,
    args: Record<string, unknown> = {},
    power: AgentPower = "full"
  ) => {
    const payload = parseSseJson(
      await agentToolRpcOf(
        t.agentService,
        "reads",
        id,
        {
          method: "tools/call",
          params: { arguments: args, name: "read_design_catalog" },
        },
        power
      )
    );
    const text = payload.result?.content?.[0]?.text;
    return {
      body: text !== undefined ? insideDataTagOf(text) : undefined,
      isError: payload.result?.isError,
      payload,
    };
  };

  const parseDesign = (body: string | undefined) =>
    DesignCatalogPayload.parse(JSON.parse(body ?? ""));

  const listAtReads = async (id: string, power: AgentPower = "full") => {
    const payload = parseSseJson(
      await agentToolRpcOf(
        t.agentService,
        "reads",
        id,
        { method: "tools/list" },
        power
      )
    );
    return (payload.result?.tools ?? []).map((tool) => tool.name);
  };

  const readAtConnector = async (
    agentClaim: string | undefined,
    args: Record<string, unknown> = {}
  ) => {
    const response = await rpc(
      await token({ agent: agentClaim }),
      "tools/call",
      { arguments: args, name: "read_design_catalog" }
    );
    const parsed = RpcPayload.parse(response.json);
    expect(parsed.result?.isError).toBe(false);
    return parseDesign(parsed.result?.content?.[0]?.text);
  };

  const originalBodySize = designBasics["answer.body.size"];
  try {
    const mainId = makeAgent("main");
    const workerId = makeAgent();
    const narrowExcludedIds = (
      ["reminders", "peers", "host_update"] as const
    ).map((role) => [role, makeAgent(role)] as const);
    const pluginChatId = makeAgent("plugin_chat");

    // Real readsServerOf flags: only main sets isMainSession on reads.
    const mainServer = readsServerOf(t.agentService, mainId);
    expect(mainServer.mode).toBe("reads");
    expect(mainServer.isMainSession).toBe(true);
    expect(
      readsServerOf(t.agentService, workerId).isMainSession
    ).toBeUndefined();
    expect(
      readsServerOf(t.agentService, workerId, {
        agentId: workerId,
        assignmentId: "asg_reader",
        key: "trn_reader",
        power: "reads",
        subjectId: null,
        traceId: "trc_reader",
        turnId: 1,
      }).isMainSession
    ).toBeUndefined();

    // Main session read: enriched with shared CLI projection, no writes.
    const ordinary = designCatalogAt().read();
    const mainFirstRaw = await readAtReads(mainId);
    expect(mainFirstRaw.isError).toBe(false);
    const mainFirst = parseDesign(mainFirstRaw.body);
    expect(mainFirst.basics).toEqual(ordinary.basics);
    expect(mainFirst.definitions).toEqual(designListOf(ordinary.basics));
    const ownerBg = designBasics["owner.background"];
    if (ownerBg === undefined) {
      throw new Error("Missing owner.background definition");
    }
    expect(mainFirst.definitions?.["owner.background"]).toEqual({
      ...ownerBg,
      value: ordinary.basics["owner.background"],
    });
    expect(mainFirst.definitions?.["owner.background"]?.choices).toContain(
      "tint"
    );
    expect(mainFirst.definitions?.["owner.background"]?.hexPair).toBe(true);
    expect(mainFirst.definitions?.["owner.alignment"]?.choices).toEqual([
      "right",
      "center",
    ]);
    expect(mainFirst.definitions?.["owner.alignment"]?.default).toBe("right");
    expect(mainFirst.definitions?.["answer.body.size"]?.min).toBe(11);
    expect(mainFirst.definitions?.["answer.body.size"]?.max).toBe(96);
    expect(mainFirst.definitions?.["answer.body.size"]?.default).toBe("17");
    expect(mainFirst.definitions?.["answer.body.size"]?.value).toBe("17");
    expect(mainFirst.version).not.toBe(ordinary.version);
    expect(existsSync(historyPath)).toBe(false);

    // ifNot honors the combined hash, not the ordinary catalog version.
    const mainWithOrdinaryIfNot = parseDesign(
      (await readAtReads(mainId, { ifNot: ordinary.version })).body
    );
    expect(mainWithOrdinaryIfNot).toEqual(mainFirst);
    const mainUnchanged = parseDesign(
      (await readAtReads(mainId, { ifNot: mainFirst.version })).body
    );
    expect(mainUnchanged).toEqual({
      unchanged: true,
      version: mainFirst.version,
    });

    // Changed definitions invalidate the main-session hash with zero writes.
    expect(originalBodySize).toBeDefined();
    if (originalBodySize !== undefined) {
      designBasics["answer.body.size"] = { ...originalBodySize, max: 100 };
    }
    expect(designCatalogAt().read().version).toBe(ordinary.version);
    const mainAfterDefChange = parseDesign(
      (await readAtReads(mainId, { ifNot: mainFirst.version })).body
    );
    expect(mainAfterDefChange.unchanged).toBeUndefined();
    expect(mainAfterDefChange.definitions?.["answer.body.size"]?.max).toBe(100);
    expect(mainAfterDefChange.version).not.toBe(mainFirst.version);
    expect(
      parseDesign(
        (await readAtReads(mainId, { ifNot: mainAfterDefChange.version })).body
      )
    ).toEqual({ unchanged: true, version: mainAfterDefChange.version });
    expect(existsSync(historyPath)).toBe(false);
    if (originalBodySize !== undefined) {
      designBasics["answer.body.size"] = originalBodySize;
    }

    // Worker (full and reads), owner app, and paired agent on connector stay ordinary.
    for (const power of ["full", "reads"] as const) {
      const workerRead = parseDesign(
        (await readAtReads(workerId, {}, power)).body
      );
      expect(workerRead).toEqual(ordinary);
      expect(workerRead).not.toHaveProperty("definitions");
      expect(
        parseDesign(
          (await readAtReads(workerId, { ifNot: ordinary.version }, power)).body
        )
      ).toEqual({ unchanged: true, version: ordinary.version });
      expect(
        parseDesign(
          (await readAtReads(workerId, { ifNot: mainFirst.version }, power))
            .body
        )
      ).toEqual(ordinary);
    }
    expect(
      (await listAgentTools(t.agentService, workerId, "full")).map(
        (tool) => tool.name
      )
    ).toContain("change_design");

    for (const claim of [undefined, "Orbit"]) {
      const connectorRead = await readAtConnector(claim);
      expect(connectorRead).toEqual(ordinary);
      expect(connectorRead).not.toHaveProperty("definitions");
      expect(await readAtConnector(claim, { ifNot: ordinary.version })).toEqual(
        { unchanged: true, version: ordinary.version }
      );
    }

    // Excluded roles omit read_design_catalog and fail on direct invocation.
    for (const [role, id] of narrowExcludedIds) {
      expect(await listAtReads(id, "reads"), `${role} list`).not.toContain(
        "read_design_catalog"
      );
      const call = await readAtReads(id, {}, "reads");
      expect(
        call.isError === true || call.payload.error !== undefined,
        `${role} call refused`
      ).toBe(true);
    }
    const pluginChatServer = readsServerOf(t.agentService, pluginChatId);
    expect(pluginChatServer.isMainSession).toBeUndefined();
    const pluginChatRpc = async (body: object) => {
      const handler = createMcpHandler(() => pluginChatServer.mcp, {});
      const res = await handler.fetch(
        new Request("http://127.0.0.1/reads", {
          body: JSON.stringify({ id: 1, jsonrpc: "2.0", ...body }),
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          method: "POST",
        })
      );
      return parseSseJson(await res.text());
    };
    const pluginChatTools = (
      (await pluginChatRpc({ method: "tools/list" })).result?.tools ?? []
    ).map((tool) => tool.name);
    expect(pluginChatTools).not.toContain("read_design_catalog");
    const pluginChatCall = await pluginChatRpc({
      method: "tools/call",
      params: { arguments: {}, name: "read_design_catalog" },
    });
    expect(
      pluginChatCall.result?.isError === true ||
        pluginChatCall.error !== undefined
    ).toBe(true);
    await pluginChatServer.mcp.close();

    // Set and undo update both basics and definitions and invalidate prior hashes.
    await designCatalogAt().change(
      { kind: "set", name: "answer.body.size", value: "25" },
      { allowedBy: "Make the answer body font larger.", from: "typed" }
    );
    const mainAfterSet = parseDesign(
      (await readAtReads(mainId, { ifNot: mainFirst.version })).body
    );
    expect(mainAfterSet.basics?.["answer.body.size"]).toBe("25");
    expect(mainAfterSet.definitions?.["answer.body.size"]?.value).toBe("25");
    expect(mainAfterSet.version).not.toBe(mainFirst.version);

    await designCatalogAt().change(
      { kind: "undo" },
      { allowedBy: "Undo that change.", from: "typed" }
    );
    const mainAfterUndo = parseDesign(
      (await readAtReads(mainId, { ifNot: mainAfterSet.version })).body
    );
    expect(mainAfterUndo.basics?.["answer.body.size"]).toBe("17");
    expect(mainAfterUndo.definitions?.["answer.body.size"]?.value).toBe("17");
    expect(mainAfterUndo.version).not.toBe(mainAfterSet.version);
    expect(mainAfterUndo.version).not.toBe(mainFirst.version);
    expect(
      parseDesign(
        (await readAtReads(mainId, { ifNot: mainAfterUndo.version })).body
      )
    ).toEqual({ unchanged: true, version: mainAfterUndo.version });
  } finally {
    if (originalBodySize !== undefined) {
      designBasics["answer.body.size"] = originalBodySize;
    }
    own.mockRestore();
    rmSync(historyPath, { force: true });
  }
});
