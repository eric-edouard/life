import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { ARTIFACTS_DIR } from "../../core/paths";
import * as platform from "../../core/platform";
import { HOME } from "../../core/platform";
import { PINNED_FRONTEND_DESIGN_SOURCE } from "../../host/outputs/artifact-context";
import { register } from "../assignments/assignment-writes";
import { turnsIn } from "../main-session/main-session-turn-state";
import type { AgentPower } from "../runtimes/contract";
import { issueTurnCredential } from "../runtimes/session-tool-credentials";
import {
  callAgentToolOf,
  fetchAtReadsOf,
  listAgentTools,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { agentToolRequestHandler } from "./agent-tool-server";

const originalCodexHome = process.env.CODEX_HOME;
const originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
const tempDirs: string[] = [];

const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-artifact-reset-"));
  tempDirs.push(dir);
  return dir;
};

const restoreEnv = (key: string, prev: string | undefined) => {
  if (prev === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = prev;
  }
};

beforeEach(() => {
  delete process.env.CODEX_HOME;
  delete process.env.CLAUDE_CONFIG_DIR;
  rmSync(ARTIFACTS_DIR, { force: true, recursive: true });
  rmSync(HOME, { force: true, recursive: true });
});

afterEach(() => {
  rmSync(ARTIFACTS_DIR, { force: true, recursive: true });
  rmSync(HOME, { force: true, recursive: true });
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
  restoreEnv("CODEX_HOME", originalCodexHome);
  restoreEnv("CLAUDE_CONFIG_DIR", originalClaudeConfigDir);
});

const McpSseResult = z.object({
  error: z.object({ message: z.string() }).optional(),
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
});

function toolAnswerOf(sse: string) {
  const line = sse.split("\n").find((l) => l.startsWith("data:"));
  const raw: unknown = JSON.parse(line !== undefined ? line.slice(5) : sse);
  const parsed = McpSseResult.parse(raw);
  const text = parsed.error?.message ?? parsed.result?.content?.[0]?.text ?? "";
  return {
    isError: parsed.error !== undefined || parsed.result?.isError === true,
    text,
  };
}

function toolJsonOf<T>(sse: string, schema: z.ZodType<T>): T {
  const text = toolAnswerOf(sse).text.trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const raw: unknown = JSON.parse(text.slice(start, end + 1));
  return schema.parse(raw);
}

function openMainTurn(
  t: ReturnType<typeof setup>,
  mainId: string,
  text: string,
  options: {
    cause?: string;
    isStopped?: boolean;
    isTap?: boolean;
    power?: AgentPower;
  } = {}
) {
  const assignment = on(t.agentService, mainId);
  seeding(t.agentService.db).run(
    "update turn set ended_at = ? where agent_id = ? and ended_at is null",
    [new Date().toISOString(), mainId]
  );
  const turnId = Number(
    seeding(t.agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, ?, ?)",
      [
        mainId,
        assignment.id,
        options.cause ?? "main_ask",
        new Date().toISOString(),
      ]
    ).lastInsertRowid
  );
  turnsIn(t.agentService.db).set(turnId, {
    acts: [],
    entry: turnId,
    followUps: new Map(),
    isStopped: options.isStopped ?? false,
    isTap: options.isTap ?? false,
    say: () => undefined,
    words: [{ ask: `test-${turnId}`, isSpoken: false, screen: "null", text }],
  });
  const grant = issueTurnCredential(t.agentService.db, {
    agentId: mainId,
    assignmentId: assignment.id,
    power: options.power ?? "full",
    subjectId: assignment.matter_id ?? null,
    turnId,
  });
  return { key: grant.key };
}

async function callWithKey(
  t: ReturnType<typeof setup>,
  agentId: string,
  key: string,
  name: string,
  args: object
) {
  const res = await agentToolRequestHandler(t.agentService)(
    new Request(`http://127.0.0.1/mcp/${agentId}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: args, name },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  return toolAnswerOf(await res.text());
}

const PinnedSourceSchema = z.object({
  commit: z.string(),
  directory: z.string(),
  files: z.array(
    z.object({
      path: z.string(),
      sha256: z.string(),
      url: z.string(),
    })
  ),
  license: z.string(),
  name: z.literal("frontend-design"),
  repository: z.string(),
  url: z.string(),
});

const PrefsSchema = z.object({
  defaultShareDays: z.number().nullable(),
  designSkill: z.string().nullable().optional(),
  designSkillOffer: z.object({
    decidedAt: z.string().optional(),
    scope: z.string().optional(),
    source: z.string().optional(),
    status: z.string(),
    version: z.string().optional(),
  }),
  footer: z.string().nullable(),
  themeSwitch: z.boolean(),
  useLifeTheme: z.boolean(),
});

const ContextSchema = z.object({
  designSkills: z.object({
    offerState: PrefsSchema.shape.designSkillOffer,
    pinnedFrontendDesignSource: PinnedSourceSchema.nullable(),
    preferredAvailable: z.string().nullable(),
    shouldOfferFrontendDesign: z.boolean(),
  }),
  preferences: PrefsSchema,
});

describe("artifact designSkill reset and pinned frontend-design source", () => {
  test("owner-quoted resetDesignSkill restores automatic discovery after null opt-out and custom names without repeating offers", async () => {
    const t = setup();
    const { agentService } = t;
    const mainId = register(agentService, {
      brief: "Main",
      role: "main",
      runtime: "fake",
    });
    const codexHome = makeTempDir();
    process.env.CODEX_HOME = codexHome;

    const readContext = async () =>
      toolJsonOf(
        await callAgentToolOf(t, mainId, "read_artifact_context", {}),
        ContextSchema
      );

    // 1. Fresh context is eligible and supplies the exact verified pinned upstream source.
    openMainTurn(t, mainId, "Make a weekend trip guide.");
    const eligible = await readContext();
    expect(eligible.designSkills.shouldOfferFrontendDesign).toBe(true);
    expect(eligible.designSkills.pinnedFrontendDesignSource).toEqual({
      commit: "e4bb5d960d87126ff3b3a8af1a104b7db67560ba",
      directory: "skills/frontend-design/",
      files: [
        {
          path: "SKILL.md",
          sha256:
            "d91970639e9f5c37682ac7ab60094d35f1c7c1f38d731bd56396563aee10c1d3",
          url: "https://raw.githubusercontent.com/anthropics/skills/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design/SKILL.md",
        },
        {
          path: "LICENSE.txt",
          sha256:
            "0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594",
          url: "https://raw.githubusercontent.com/anthropics/skills/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design/LICENSE.txt",
        },
      ],
      license: "Apache-2.0",
      name: "frontend-design",
      repository: "anthropics/skills",
      url: "https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design",
    });

    // Record the one-time offer once; subsequent reads hide pinnedFrontendDesignSource and never re-offer.
    const offered = toolJsonOf(
      await callAgentToolOf(t, mainId, "update_artifact_preferences", {
        designSkillOffer: {
          scope: "user",
          source: PINNED_FRONTEND_DESIGN_SOURCE.repository,
          status: "offered",
          version: PINNED_FRONTEND_DESIGN_SOURCE.commit,
        },
      }),
      z.object({ preferences: PrefsSchema })
    );
    expect(offered.preferences.designSkillOffer.status).toBe("offered");

    const afterOffer = await readContext();
    expect(afterOffer.designSkills.shouldOfferFrontendDesign).toBe(false);
    expect(afterOffer.designSkills.pinnedFrontendDesignSource).toBeNull();

    // 2. Owner opts out (`designSkill: null`) alongside custom standing prefs while an active skill exists.
    const frontendDir = join(codexHome, "skills", "frontend-design");
    const autoSkillDir = join(codexHome, "skills", "auto");
    mkdirSync(frontendDir, { recursive: true });
    mkdirSync(autoSkillDir, { recursive: true });
    writeFileSync(join(frontendDir, "SKILL.md"), "# frontend-design\n", "utf8");
    writeFileSync(join(autoSkillDir, "SKILL.md"), "# auto\n", "utf8");

    const optOutTurn =
      "Disable artifact design skills, remove the default footer, use neutral styling, hide theme switch, and default shares to 7 days.";
    openMainTurn(t, mainId, optOutTurn);
    const optedOut = toolJsonOf(
      await callAgentToolOf(t, mainId, "update_artifact_preferences", {
        defaultShareDays: 7,
        designSkill: null,
        footer: null,
        said: optOutTurn,
        themeSwitch: false,
        useLifeTheme: false,
      }),
      z.object({ preferences: PrefsSchema })
    );
    expect(optedOut.preferences.designSkill).toBeNull();
    expect((await readContext()).designSkills.preferredAvailable).toBeNull();

    // 3. Owner-quoted reset after `designSkill: null` restores automatic discovery and preserves everything else.
    const resetFromNullTurn =
      "Go back to automatic design skill discovery for artifacts.";
    openMainTurn(t, mainId, resetFromNullTurn);
    const resetFromNull = toolJsonOf(
      await callAgentToolOf(t, mainId, "update_artifact_preferences", {
        resetDesignSkill: true,
        said: resetFromNullTurn,
      }),
      z.object({ preferences: PrefsSchema })
    );
    expect(resetFromNull.preferences.designSkill).toBeUndefined();
    expect(resetFromNull.preferences).toMatchObject({
      defaultShareDays: 7,
      designSkillOffer: {
        scope: "user",
        source: PINNED_FRONTEND_DESIGN_SOURCE.repository,
        status: "offered",
        version: PINNED_FRONTEND_DESIGN_SOURCE.commit,
      },
      footer: null,
      themeSwitch: false,
      useLifeTheme: false,
    });
    const ctxAfterNullReset = await readContext();
    expect(ctxAfterNullReset.designSkills.preferredAvailable).toBe(
      "frontend-design"
    );
    expect(ctxAfterNullReset.designSkills.shouldOfferFrontendDesign).toBe(
      false
    );
    expect(
      ctxAfterNullReset.designSkills.pinnedFrontendDesignSource
    ).toBeNull();

    // 4. Setting a custom skill literally named "auto" works (not reserved), then reset restores auto discovery.
    const customTurn = "Use my auto skill for artifacts.";
    openMainTurn(t, mainId, customTurn);
    const setAuto = toolJsonOf(
      await callAgentToolOf(t, mainId, "update_artifact_preferences", {
        designSkill: "auto",
        said: customTurn,
      }),
      z.object({ preferences: PrefsSchema })
    );
    expect(setAuto.preferences.designSkill).toBe("auto");
    expect((await readContext()).designSkills.preferredAvailable).toBe("auto");

    const resetFromCustomTurn =
      "Stop pinning a custom artifact design skill and detect automatically.";
    openMainTurn(t, mainId, resetFromCustomTurn);
    const resetFromCustom = toolJsonOf(
      await callAgentToolOf(t, mainId, "update_artifact_preferences", {
        resetDesignSkill: true,
        said: resetFromCustomTurn,
      }),
      z.object({ preferences: PrefsSchema })
    );
    expect(resetFromCustom.preferences.designSkill).toBeUndefined();
    expect(resetFromCustom.preferences.defaultShareDays).toBe(7);
    expect(resetFromCustom.preferences.footer).toBeNull();
    expect(resetFromCustom.preferences.designSkillOffer.status).toBe("offered");

    // Even after removing all installed skills, the preserved offer history prevents any repeat offer.
    rmSync(frontendDir, { force: true, recursive: true });
    rmSync(autoSkillDir, { force: true, recursive: true });
    const ctxAfterRemove = await readContext();
    expect(ctxAfterRemove.designSkills.preferredAvailable).toBeNull();
    expect(ctxAfterRemove.designSkills.shouldOfferFrontendDesign).toBe(false);
    expect(ctxAfterRemove.designSkills.pinnedFrontendDesignSource).toBeNull();

    const repeatOffer = toolAnswerOf(
      await callAgentToolOf(t, mainId, "update_artifact_preferences", {
        designSkillOffer: {
          scope: "user",
          source: PINNED_FRONTEND_DESIGN_SOURCE.repository,
          status: "offered",
          version: PINNED_FRONTEND_DESIGN_SOURCE.commit,
        },
      })
    );
    expect(repeatOffer.isError).toBe(true);
    expect(repeatOffer.text).toContain("not eligible");
  });

  test("rejects conflicting resetDesignSkill writes, mixed quote-free offers, missing quotes and unauthorized callers", async () => {
    const t = setup();
    const { agentService } = t;
    const mainId = register(agentService, {
      brief: "Main",
      role: "main",
      runtime: "fake",
    });
    const workerId = register(agentService, {
      brief: "Worker",
      runtime: "fake",
    });

    const resetTurn = "Reset my artifact design skill to automatic.";
    const fullMain = openMainTurn(t, mainId, resetTurn);

    // Conflicting writes, mixed quote-free offers, missing/wrong quote, and invalid boolean `false`.
    for (const badArgs of [
      { designSkill: null, resetDesignSkill: true, said: resetTurn },
      { designSkill: "studio-design", resetDesignSkill: true, said: resetTurn },
      { designSkillOffer: { status: "offered" }, resetDesignSkill: true },
      {
        designSkillOffer: { status: "offered" },
        resetDesignSkill: true,
        said: resetTurn,
      },
      { resetDesignSkill: true },
      { resetDesignSkill: true, said: "unrelated text not in turn" },
      { resetDesignSkill: false, said: resetTurn },
    ]) {
      const res = await callWithKey(
        t,
        mainId,
        fullMain.key,
        "update_artifact_preferences",
        badArgs
      );
      expect(res.isError).toBe(true);
    }

    // Worker and non-full/stopped/tap main turns cannot call resetDesignSkill.
    const workerReset = toolAnswerOf(
      await callAgentToolOf(t, workerId, "update_artifact_preferences", {
        resetDesignSkill: true,
        said: resetTurn,
      })
    );
    expect(workerReset.isError).toBe(true);

    for (const opts of [
      { power: "reads" as const },
      { isStopped: true },
      { isTap: true },
    ]) {
      const deniedTurn = openMainTurn(t, mainId, resetTurn, opts);
      const res = await callWithKey(
        t,
        mainId,
        deniedTurn.key,
        "update_artifact_preferences",
        { resetDesignSkill: true, said: resetTurn }
      );
      expect(res.isError).toBe(true);
    }
  });

  test("first visible descriptions for context, creation and preference updates carry concise guidance", async () => {
    const t = setup();
    const { agentService } = t;
    const mainId = register(agentService, {
      brief: "Main",
      role: "main",
      runtime: "fake",
    });

    const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      const mainTools = await listAgentTools(agentService, mainId, "full");
      const byName = new Map(
        mainTools.map((tool) => [tool.name, tool.description])
      );

      const contextFirstLine = byName.get("read_artifact_context") ?? "";
      for (const phrase of [
        "pinnedFrontendDesignSource",
        "create_artifact_draft",
        "offline",
        "agent workflow",
        "approval",
        "both files/scope",
        "no overwrite",
      ]) {
        expect(contextFirstLine).toContain(phrase);
      }

      const draftFirstLine = byName.get("create_artifact_draft") ?? "";
      for (const phrase of [
        "read_artifact_context",
        "offline",
        "both files/scope",
        "no overwrite",
      ]) {
        expect(draftFirstLine).toContain(phrase);
      }

      const prefFirstLine = byName.get("update_artifact_preferences") ?? "";
      expect(prefFirstLine).toContain("resetDesignSkill");
      expect(prefFirstLine).toContain("said");

      const contextPage = await fetchAtReadsOf(
        agentService,
        mainId,
        "ask/read_artifact_context",
        "full"
      );
      expect(contextPage).toContain("SKILL.md");
      expect(contextPage).toContain("LICENSE.txt");
      expect(contextPage).toContain("never overwrite");

      const prefPage = await fetchAtReadsOf(
        agentService,
        mainId,
        "ask/update_artifact_preferences",
        "full"
      );
      expect(prefPage).toContain("resetDesignSkill: true");
      expect(prefPage).toContain("designSkill: null");
    } finally {
      own.mockRestore();
    }
  });
});
