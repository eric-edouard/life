import { expect, spyOn, test } from "bun:test";

import { BUILTIN_ENGINES, Engine } from "../core/engine";
import { setSettings, settings } from "../core/settings";
import {
  buildMemoryCommand,
  PROCESSING_COMMANDS,
} from "../host/commands/memory-command";
import * as spending from "../host/health/spending";
import type { ProcessingStepName } from "../host/night/processing-steps";
import { PROCESSING_STEPS } from "../host/night/processing-steps";
import { historyLimitOf, reserved, spareQuota } from "../memory/runs/schedule";
import { TIERS } from "../models/contract/model-call";
import { billingBasisOf, providerOf, PROVIDERS } from "../models/llm";
import { claudeQuotaOf } from "../models/providers/claude";

test("provider registration supplies every tier and spend basis without caller branches", (): void => {
  expect(Object.keys(PROVIDERS).sort()).toStrictEqual(
    [...BUILTIN_ENGINES].sort()
  );
  for (const [engine, provider] of Object.entries(PROVIDERS)) {
    expect(Object.keys(provider.models).sort()).toStrictEqual(
      [...TIERS].sort()
    );
    expect(billingBasisOf(engine)).toBe(provider.basis);
    expect(provider.integration).toBeDefined();
  }
  expect(Engine.parse("local-ollama")).toBe("local-ollama");
  expect(billingBasisOf("whisper")).toBeUndefined();
  expect(billingBasisOf("unknown")).toBeUndefined();
  expect(billingBasisOf("constructor")).toBeUndefined();
  expect(() => providerOf("constructor")).toThrow(/unknown engine/);
  expect(BUILTIN_ENGINES.filter((e) => historyLimitOf(e) === 1).sort()).toEqual(
    ["claude", "codex"]
  );
  const before = PROVIDERS.openrouter;
  PROVIDERS.openrouter = {
    ...before,
    basis: "estimatedListPriceCost",
  };
  try {
    expect(billingBasisOf("openrouter")).toBe("estimatedListPriceCost");
  } finally {
    PROVIDERS.openrouter = before;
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
      PROCESSING_STEPS.filter(
        (s) => PROCESSING_COMMANDS[s.name]?.spendsOnCli === true
      )
        .map((s) => s.name)
        .sort()
    ).toStrictEqual(modelSteps.sort());
  } finally {
    guard.mockRestore();
  }
});

test("model-cli-steps-check-spend: nightly-reserve-shared-provider: each workload checks its own subscription", async (): Promise<void> => {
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
    await spareQuota("openrouter");
    expect(quotaRead).not.toHaveBeenCalled();
    await expect(spareQuota("codex")).rejects.toThrow("Codex quota: 99%");
    setSettings({ engine: "codex" });
    await expect(
      buildMemoryCommand({ code: 0 }).parseAsync(["episodes"], {
        from: "user",
      })
    ).rejects.toThrow("Codex quota: 99%");
    expect(quotaRead).toHaveBeenCalledTimes(2);
    expect(heavy).not.toHaveBeenCalled();
  } finally {
    quotaRead.mockRestore();
    heavy.mockRestore();
    setSettings({ engine: before ?? null });
  }
});

test("changing Claude login invalidates a prior reading and a probe in progress", async () => {
  const { WINDOWS, HOME } = await import("../core/platform");
  if (WINDOWS) return; // Windows uses a fixed machine directory.
  const { join } = await import("node:path");
  const { readLatestMemoryQuota } = await import("../models/llm");
  const before = settings().agentService;
  const choose = (name: string) =>
    setSettings({
      agentService: { claudeLogin: { configDir: join(HOME, name) } },
    });
  using probe = spyOn(PROVIDERS.claude, "quota").mockResolvedValue({
    used: 89,
    resetsAt: null,
  });
  try {
    choose("first");
    await expect(spareQuota("claude")).rejects.toThrow("89%");
    expect(readLatestMemoryQuota("claude")?.used).toBe(89);
    choose("second");
    expect(readLatestMemoryQuota("claude")).toBeUndefined();
    probe.mockImplementationOnce(() => {
      choose("third");
      return Promise.resolve({ used: 1, resetsAt: null });
    });
    await expect(spareQuota("claude")).rejects.toThrow("login changed");
    expect(readLatestMemoryQuota("claude")).toBeUndefined();
    probe.mockResolvedValue(undefined);
    await spareQuota("claude");
  } finally {
    setSettings({ agentService: before ?? null });
  }
});
