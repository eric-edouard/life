import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../core/engine";
import { LIFE_CODE_DIR } from "../core/paths";
import { exec } from "../core/proc";
import { setSettings, settings } from "../core/settings";
import {
  buildMemoryCommand,
  PROCESSING_COMMANDS,
} from "../host/commands/memory-command";
import type { ProcessingStepName } from "../host/night/processing-steps";
import { PROCESSING_STEPS } from "../host/night/processing-steps";
// biome-ignore lint/performance/noNamespaceImport: spying on the real spending boundary
import * as spending from "../host/outputs/spending";
import { reserved, spareQuota } from "../memory/runs/schedule";
import {
  billingBasisOf,
  engineOfRuntime,
  PROVIDERS,
  runtimeOfEngine,
} from "../models/llm";
import { TIERS } from "../models/model-call";
import { claudeQuotaOf } from "../models/providers/claude";

test("provider registration supplies every tier, spend basis and runtime without caller branches", (): void => {
  expect(Object.keys(PROVIDERS).sort()).toStrictEqual(
    [...Engine.options].sort()
  );
  for (const [engine, provider] of Object.entries(PROVIDERS)) {
    expect(Object.keys(provider.models).sort()).toStrictEqual(
      [...TIERS].sort()
    );
    expect(billingBasisOf(engine)).toBe(provider.basis);
    expect(provider.integration).toBeDefined();
  }
  expect(billingBasisOf("unknown")).toBeUndefined();
  expect(runtimeOfEngine()).toBe("pi");
  expect(engineOfRuntime()).toBeUndefined();
  expect(engineOfRuntime("claude")).toBe("claude");
  expect(engineOfRuntime("pi")).toBeUndefined();
  const before = PROVIDERS.allmodels;
  PROVIDERS.allmodels = { ...before, basis: "equivalent", runtime: "codex" };
  try {
    expect(billingBasisOf("allmodels")).toBe("equivalent");
    expect(runtimeOfEngine("allmodels")).toBe("codex");
  } finally {
    PROVIDERS.allmodels = before;
  }
});

test("claude-quota-reserve-stops-heavy-work: the real subscription guard rejects above 75% and releases an expired window", async (): Promise<void> => {
  const now = new Date("2026-12-10T12:00:00Z");
  const usage = (used: number) =>
    claudeQuotaOf(
      JSON.stringify({
        local_command: "usage",
        num_turns: 0,
        result: `Current week (all models): ${used}% used · resets Dec 16 at 12pm (UTC)`,
        total_cost_usd: 0,
      }),
      now
    );
  expect(reserved(usage(75), now.getTime())).toBe(false);
  expect(reserved(usage(76), now.getTime())).toBe(true);
  expect(reserved(usage(99), Date.parse("2026-12-16T12:00:00Z"))).toBe(false);
  const fake = spyOn(PROVIDERS.claude, "quota").mockResolvedValue({
    resetsAt: null,
    used: 99,
  });
  try {
    await expect(spareQuota("claude")).rejects.toThrow("Claude quota: 99%");
    fake.mockResolvedValue(undefined);
    await spareQuota("claude");
  } finally {
    fake.mockRestore();
  }
});

test("model-cli-steps-check-spend: every model step rejects before its heavy preparation", async (): Promise<void> => {
  const modelSteps: ProcessingStepName[] = [
    "episodes",
    "extract",
    "project-situations",
    "closeness",
    "pages",
    "communication-styles",
    "situations",
    "appointments",
    "personas",
    "histories",
    "exchange-reads",
    "conversation-summaries",
    "voice-naming",
    "hear-voice-notes",
  ];
  const guard = spyOn(spending, "spendGuard").mockRejectedValue(
    new Error("reserve fixture")
  );
  try {
    for (const name of modelSteps) {
      const step = PROCESSING_STEPS.find((s) => s.name === name);
      expect(PROCESSING_COMMANDS[name]?.spendsOnCli).toBe(true);
      if (!step) {
        throw new Error(name);
      }
      const run = spyOn(step, "run").mockRejectedValue(
        new Error("heavy work reached")
      );
      try {
        const command = buildMemoryCommand({ code: 0 });
        // biome-ignore lint/performance/noAwaitInLoops: command spies share the same real registry
        await expect(
          command.parseAsync([name], { from: "user" })
        ).rejects.toThrow("reserve fixture");
        expect(run).not.toHaveBeenCalled();
      } finally {
        run.mockRestore();
      }
    }
    expect(guard).toHaveBeenCalledTimes(modelSteps.length);
    expect(
      PROCESSING_STEPS.filter((s) => PROCESSING_COMMANDS[s.name]?.spendsOnCli)
        .map((s) => s.name)
        .sort()
    ).toStrictEqual(modelSteps.sort());
  } finally {
    guard.mockRestore();
  }
});

test("icon fixture-only CLI mode never queries a provider", async (): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), "life-eval-validation-"));
  const preload = join(root, "no-network.ts");
  writeFileSync(
    preload,
    'globalThis.fetch = () => { throw new Error("provider read in fixture validation"); };'
  );
  try {
    const modes = [["icon-cases", "--check", "icon fixtures valid:"]] as const;
    const runs = await Promise.all(
      modes.map(async ([script, flag, output]) => ({
        output,
        run: await exec(
          [
            process.execPath,
            "--preload",
            preload,
            `scripts/evals/${script}.ts`,
            flag,
          ],
          {
            cwd: LIFE_CODE_DIR,
            env: {
              LIFE_CODE_DIR,
              LIFE_MACHINE_DIR: join(root, "machine"),
              LIFE_OWNER_DATA_DIR: join(root, "owner"),
              LIFE_STATE_DIR: join(root, "state"),
              NODE_ENV: "production",
              PATH: process.env.PATH,
            },
            timeout: 4000,
          }
        ),
      }))
    );
    for (const { run, output } of runs) {
      expect(run.stderr).toBe("");
      expect(run.code).toBe(0);
      expect(run.stdout).toContain(output);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("model-cli-steps-check-spend: nightly-reserve-shared-provider: only work sharing the nightly subscription waits", async (): Promise<void> => {
  const before = settings().engine;
  const entry = PROCESSING_STEPS.find((step) => step.name === "episodes");
  if (!entry) {
    throw new Error("no episodes step");
  }
  const heavy = spyOn(entry, "run").mockRejectedValue(
    new Error("heavy preparation reached")
  );
  const quotaRead = spyOn(PROVIDERS.codex, "quota").mockResolvedValue({
    resetsAt: null,
    used: 99,
  });
  try {
    setSettings({ engine: "openrouter" });
    await spareQuota("codex");
    expect(quotaRead).not.toHaveBeenCalled();
    setSettings({ engine: "codex" });
    await expect(
      buildMemoryCommand({ code: 0 }).parseAsync(["episodes"], { from: "user" })
    ).rejects.toThrow("Codex quota: 99%");
    expect(quotaRead).toHaveBeenCalledTimes(1);
    expect(heavy).not.toHaveBeenCalled();
  } finally {
    quotaRead.mockRestore();
    heavy.mockRestore();
    setSettings({ engine: before ?? null });
  }
});
