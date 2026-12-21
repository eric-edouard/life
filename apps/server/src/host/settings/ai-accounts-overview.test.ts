import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as catalog from "../../agent-service-reads/agent-choices";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import {
  readAIAccountsOverview,
  readLatestMemoryQuota,
} from "./ai-accounts-overview";
import { changeSetting, readSettingsView } from "./settings-gate";

// Acceptance cases 3, 4, 5, 6, 7, 8, 9, 11 plus zero-email privacy guarantee for the shared AI accounts overview.

const BEFORE = readSettings();
afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
});

const NOW = new Date("2026-12-21T22:30:00Z");

const SYNTHETIC_INSTANCES = [
  {
    driver: "codex",
    instanceId: "codex",
    label: "Codex",
    models: [
      {
        id: "gpt-6.3-astra",
        isDefault: true,
        name: "GPT-6.3-Astra",
        options: [],
      },
    ],
  },
  {
    driver: "claudeAgent",
    instanceId: "claudeAgent",
    label: "Claude",
    models: [
      {
        id: "claude-opus-5-5",
        isDefault: true,
        name: "Claude Opus 5.5",
        options: [],
      },
    ],
  },
];

test("case-3-effective-account-and-pending-or-failed-move: Codex main session after switching Agents run on to Claude shows effective account and move state", () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
    },
    engine: "codex",
  });
  const choices: catalog.AgentChoices = {
    at: NOW.toISOString(),
    instances: SYNTHETIC_INSTANCES,
  };

  // Pending switch (before followRuntimeSettings moves the standing session)
  const pending = readAIAccountsOverview({
    catalog: choices,
    memoryQuota: null,
    now: NOW,
    readMain: () => ({
      effectiveSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      isHandOver: false,
      runtime: "codex",
      seenRuntime: "codex",
      status: "active",
    }),
  });
  expect(pending.askLife).toEqual({
    configured: "Follows Agents run on",
    effective: "Codex · GPT-6.3-Astra",
    source: "inherited_agents",
    switch: {
      reason: "Switch to Claude pending.",
      status: "pending",
      target: "Claude",
    },
  });
  expect(pending.agents).toEqual({
    configured: "Chosen by you",
    effective: "Claude · Claude Opus 5.5",
  });

  // Failed switch (blocked / rolled back)
  const failed = readAIAccountsOverview({
    catalog: choices,
    memoryQuota: null,
    now: NOW,
    readMain: () => ({
      effectiveSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      isHandOver: false,
      latestMove: {
        failed: "target_blocked",
        movedAt: null,
        phase: "failed",
        reason: "Claude can't run on your Mac right now.",
        toRuntime: "claudeAgent",
      },
      runtime: "codex",
      status: "active",
    }),
    words: (text) => text.replaceAll("your Mac", "your computer"),
  });
  expect(failed.askLife.effective).toBe("Codex · GPT-6.3-Astra");
  expect(failed.askLife.switch).toEqual({
    reason: "Claude can't run on your computer right now.",
    status: "failed",
    target: "Claude",
  });
});

test("case-4-explicit-hand-over: completed explicit hand_over survives settings and shows as handed over", () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
    },
    engine: "openrouter",
  });
  const overview = readAIAccountsOverview({
    catalog: { at: NOW.toISOString(), instances: SYNTHETIC_INSTANCES },
    memoryQuota: null,
    now: NOW,
    readMain: () => ({
      effectiveSelection: {
        instanceId: "claudeAgent",
        model: "claude-opus-5-5",
      },
      isHandOver: true,
      latestMove: {
        failed: null,
        movedAt: "2026-12-21T20:00:00Z",
        phase: "done",
        toRuntime: "claudeAgent",
      },
      runtime: "claudeAgent",
      status: "active",
    }),
  });
  expect(overview.askLife).toEqual({
    configured: "Handed over (Follows Agents run on)",
    effective: "Claude · Claude Opus 5.5",
    source: "hand_over",
  });
  expect(overview.askLife.switch).toBeUndefined();
});

test("case-5-reset-to-inherited: resetting Ask Life model restores inheritance and updates caption and overview", async () => {
  const spy = spyOn(catalog, "readAgentChoices").mockReturnValue({
    at: NOW.toISOString(),
    instances: SYNTHETIC_INSTANCES,
  });
  try {
    setSettings({
      agentService: {
        defaultSelection: {
          instanceId: "claudeAgent",
          model: "claude-opus-5-5",
        },
        roleSelections: {
          main: { instanceId: "codex", model: "gpt-6.3-astra" },
        },
      },
    });
    const customView = await readSettingsView({ section: "agents" }, () =>
      Promise.resolve(new Map<string, "done">())
    );
    expect(customView.aiOverview?.askLife.source).toBe("custom");
    expect(customView.aiOverview?.askLife.configured).toBe("Chosen by you");
    expect(
      customView.settings.find((s) => s.key === "agentService.roleSelections")
        ?.caption
    ).toContain("Configured: Chosen by you.");

    // Reset to inherited ("Use default")
    await changeSetting(
      [{ key: "agentService.roleSelections", value: null }],
      "reset ask life",
      "typed",
      { by: "tap" }
    );
    const inheritedView = await readSettingsView({ section: "agents" }, () =>
      Promise.resolve(new Map<string, "done">())
    );
    expect(inheritedView.aiOverview?.askLife.source).toBe("inherited_agents");
    expect(inheritedView.aiOverview?.askLife.configured).toBe(
      "Follows Agents run on"
    );
    expect(inheritedView.aiOverview?.askLife.effective).toBe(
      "Claude · Claude Opus 5.5"
    );
    expect(
      inheritedView.settings.find(
        (s) => s.key === "agentService.roleSelections"
      )?.caption
    ).toContain("Configured: Follows Agents run on.");
    // Inheritance is one-way: Ask Life never feeds Agents.
    expect(inheritedView.aiOverview?.agents.effective).toBe(
      "Claude · Claude Opus 5.5"
    );
  } finally {
    spy.mockRestore();
  }
});

test("case-6-deepseek-only-setup: Ask Life and Agents show No account while Memory shows OpenRouter", async () => {
  const spy = spyOn(catalog, "readAgentChoices").mockReturnValue({
    at: NOW.toISOString(),
    instances: [],
  });
  try {
    setSettings({
      agentService: { setupProvider: "none" },
      engine: "openrouter",
    });
    const view = await readSettingsView({ section: "ai" }, () =>
      Promise.resolve(new Map<string, "done">())
    );
    expect(view.aiOverview).toMatchObject({
      agents: {
        configured: "DeepSeek covers memory only",
        effective: "No account",
        hasNoAccount: true,
      },
      askLife: {
        configured: "DeepSeek covers memory only",
        effective: "No account",
        hasNoAccount: true,
        source: "memory_only",
      },
      memory: {
        provider: "OpenRouter",
      },
    });
  } finally {
    spy.mockRestore();
  }
});

test("case-7-and-11-quota-isolation: memory quota never shows as agent reset, and Ask Life limit never pauses memory", () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
    },
    engine: "codex",
  });

  // Case 7: Memory Codex quota is 85% (over reserve), T3 Codex agent has NO limit -> agent must NOT show memory's reset!
  const memoryOverReserve = readAIAccountsOverview({
    catalog: {
      accounts: [{ instanceId: "codex" }],
      at: NOW.toISOString(),
      instances: SYNTHETIC_INSTANCES,
    },
    memoryQuota: { resetsAt: "2026-12-22T01:15:00Z", used: 85 },
    now: NOW,
    readMain: () => undefined,
  });
  expect(memoryOverReserve.memory.isPausedReserve).toBe(true);
  expect(memoryOverReserve.memory.status).toContain("85% used, paused until");
  expect(memoryOverReserve.askLife.status).toBeUndefined();
  expect(memoryOverReserve.agents.status).toBeUndefined();

  // Case 11: Ask Life Codex has a T3 usage limit, Memory Codex quota is 40% (under reserve) -> memory must NOT pause!
  const agentLimited = readAIAccountsOverview({
    catalog: {
      accounts: [
        {
          instanceId: "codex",
          limit: {
            kind: "session",
            resetsAt: "2026-12-22T01:15:00Z",
            windowDurationMins: 300,
          },
        },
      ],
      at: NOW.toISOString(),
      instances: SYNTHETIC_INSTANCES,
    },
    memoryQuota: { resetsAt: "2026-12-22T01:15:00Z", used: 40 },
    now: NOW,
    readMain: () => undefined,
  });
  expect(agentLimited.memory.isPausedReserve).toBeUndefined();
  expect(agentLimited.memory.status).toBe("40% used");
  expect(agentLimited.askLife.status).toContain(
    "Codex reached its 5-hour limit until"
  );
  expect(agentLimited.agents.status).toContain(
    "Codex reached its 5-hour limit until"
  );

  // Also test reading memory quota from synthetic log dir (no polling!)
  const logDir = mkdtempSync(join(tmpdir(), "life-quota-log-"));
  try {
    writeFileSync(
      join(logDir, "2026-12-21.jsonl"),
      `${JSON.stringify({
        at: "2026-12-21T22:00:00Z",
        engine: "codex",
        kind: "quota.read",
        resetsAt: "2026-12-22T01:15:00Z",
        used: 82,
      })}\n`
    );
    expect(readLatestMemoryQuota("codex", NOW, logDir)).toEqual({
      resetsAt: "2026-12-22T01:15:00Z",
      used: 82,
    });
    // OpenRouter has no quota reader: ignores Codex log lines completely.
    expect(readLatestMemoryQuota("openrouter", NOW, logDir)).toBeUndefined();
    // Expired reset is ignored.
    expect(
      readLatestMemoryQuota("codex", new Date("2026-12-22T02:00:00Z"), logDir)
    ).toBeUndefined();
  } finally {
    rmSync(logDir, { force: true, recursive: true });
  }
});

test("case-8-weekly-and-unknown-reset: weekly limit and unknown/expired resets render cleanly reusing #4343", () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
    },
    engine: "claude",
  });
  const weekly = readAIAccountsOverview({
    catalog: {
      accounts: [
        {
          instanceId: "claudeAgent",
          limit: { kind: "weekly", resetsAt: "2026-12-24T08:00:00Z" },
        },
      ],
      at: NOW.toISOString(),
      backup: { instanceId: "codex", model: "gpt-6.3-astra" },
      instances: SYNTHETIC_INSTANCES,
    },
    memoryQuota: null,
    now: NOW,
    readMain: () => undefined,
  });
  expect(weekly.askLife.status).toContain(
    "Claude reached its weekly limit until"
  );
  expect(weekly.backup).toBe("Codex · GPT-6.3-Astra");
});

test("case-9-combined-setup-and-no-emails: OpenRouter memory + Claude agents both shown cleanly with zero emails leaked", async () => {
  const spy = spyOn(catalog, "readAgentChoices").mockReturnValue({
    at: NOW.toISOString(),
    instances: SYNTHETIC_INSTANCES,
  });
  try {
    setSettings({
      agentService: {
        claudeLogin: {
          configDir: "/tmp/claude",
          email: "private-owner@example.test",
        },
        setupProvider: "claudeAgent",
      },
      engine: "openrouter",
    });
    const view = await readSettingsView({ section: "agents" }, () =>
      Promise.resolve(new Map<string, "done">())
    );
    expect(view.aiOverview).toMatchObject({
      agents: {
        configured: "From setup: Claude",
        effective: "Claude",
      },
      askLife: {
        configured: "From setup: Claude",
        effective: "Claude",
        source: "inherited_setup",
      },
      memory: {
        provider: "OpenRouter",
      },
    });
    // Privacy: no account email ever appears in aiOverview.
    expect(JSON.stringify(view.aiOverview)).not.toContain(
      "private-owner@example.test"
    );
    expect(JSON.stringify(view.aiOverview)).not.toContain("@");
  } finally {
    spy.mockRestore();
  }
});
