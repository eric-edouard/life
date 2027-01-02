import "../../test-data/only-in-tests";
import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import type { AgentChoices } from "../../agent-service-reads/agent-choices";
import * as catalog from "../../agent-service-reads/agent-choices";
import { accountLabelOf } from "../../agent-service-reads/agent-choices";
import { HOUR } from "../../core/clock";
import { MEMORY_QUOTA_STATE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { readAIAccountsOverview } from "../../host/settings/ai-accounts-overview";
import { changeSetting } from "../../host/settings/settings-gate";
import { readSettingsView } from "../../host/setup/settings-view";
import { PROVIDERS, quota, readLatestMemoryQuota } from "../../models/llm";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  encodeStoredFailure,
  presentThreadFailure,
} from "../../wire/main-session-wire";
import { programLabelOf } from "../runtimes/runtime-for";
import { fakeRuntime } from "../test-support/fake-runtime";
import { advance, seeding, setup } from "../test-support/test-agent-service";
import { followRuntimeSettings } from "./agent-changes";
import { recordReassignmentOrRuntimeSwitch } from "./agent-moves";

// Synthetic acceptance cases 3, 4, 5, 6, 7, 8, 9, 11 for the shared AI accounts overview projection.

const NOW = new Date("2026-12-21T22:30:00Z");

const baseCatalog = (overrides: Partial<AgentChoices> = {}): AgentChoices => ({
  at: "2026-12-21T22:25:00Z",
  instances: [
    {
      driver: "codex",
      instanceId: "codex",
      label: "Codex",
      models: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", options: [] }],
    },
    {
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      label: "Claude",
      models: [
        { id: "claude-opus-5-5", name: "Claude Opus 5.5", options: [] },
        { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", options: [] },
      ],
    },
    {
      driver: "pi",
      instanceId: "pi",
      label: "OpenRouter",
      models: [{ id: "pi-fast", name: "Pi Fast", options: [] }],
    },
  ],
  ...overrides,
});

afterEach(() => {
  setSettings({ agentService: null, engine: null });
  rmSync(MEMORY_QUOTA_STATE, { force: true });
});

test("Ask Life distinguishes an absent setup, a deliberate pause and a missing choice", async () => {
  const overview = async () =>
    (
      await readSettingsView({ section: "ai" }, () =>
        Promise.resolve(new Map<string, "done">())
      )
    ).aiOverview?.askLife;
  setSettings({ agentService: null });
  expect(await overview()).toMatchObject({ setup: "needed", source: "unset" });
  setSettings({ agentService: { off: true } });
  expect(await overview()).toMatchObject({ setup: "paused", source: "unset" });
  setSettings({ agentService: {} });
  const noChoice = await overview();
  expect(noChoice?.setup).toBeUndefined();
  expect(noChoice?.hasNoAccount).toBe(true);
});

test("case-3-effective-account-and-pending-or-failed-move: real DB transitions for Codex main session switched to Claude", async () => {
  const t = setup();
  const codex = fakeRuntime();
  const claude = fakeRuntime();
  t.agentService.runtimes = {
    claudeAgent: claude.runtime,
    codex: codex.runtime,
  };

  // Seed active Codex main session and record Codex as seen in role_runtime_seen.
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
    },
    engine: "openrouter",
  });
  seeding(t.agentService.db).run(
    "insert into agent (id, brief, folder, runtime, role, status, created_at) values ('agt_main', 'main', '/tmp', 'codex', 'main', 'active', '2026-11-18T08:00:00Z')"
  );
  await followRuntimeSettings(t.agentService);

  // User switches Agents run on to Claude.
  setSettings({
    agentService: {
      defaultSelection: {
        instanceId: "claudeAgent",
        model: "claude-opus-5-5",
      },
    },
    engine: "openrouter",
  });

  // 1. Before followRuntimeSettings runs: standing session is still on Codex, switch to Claude is pending.
  const beforeFollow = readAIAccountsOverview({
    catalog: baseCatalog(),
    db: t.agentService.db,
    now: NOW,
  });
  expect(beforeFollow.askLife).toMatchObject({
    configured: "Follows Agents run on",
    effective: "Codex",
    source: "inherited_agents",
    switch: {
      reason: "Switch to Claude pending.",
      status: "pending",
      target: "Claude",
    },
  });
  expect(beforeFollow.agents).toMatchObject({
    configured: "Chosen by you",
    effective: "Claude · Claude Opus 5.5",
  });

  // 2. When Claude is blocked, followRuntimeSettings records a real failed move row in SQLite.
  claude.blocked = "Claude isn't signed in";
  advance(HOUR);
  await followRuntimeSettings(t.agentService);
  const failed = readAIAccountsOverview({
    catalog: baseCatalog(),
    db: t.agentService.db,
    now: NOW,
    words: (s) => s.replace("Mac", "computer"),
  });
  expect(failed.askLife.effective).toBe("Codex");
  expect(failed.askLife.switch?.status).toBe("failed");
  expect(failed.askLife.switch?.target).toBe("Claude");
  expect(failed.askLife.switch?.reason).toContain("can’t run on your computer");

  // 3. When a move starts (starting phase, not yet committed to Claude), overview shows pending starting switch.
  claude.blocked = undefined;
  advance(HOUR);
  seeding(t.agentService.db).run(
    "insert into move (ask, agent_id, to_runtime, asked_at) values ('setting:main:claudeAgent:next', 'agt_main', 'claudeAgent', '2026-11-18T12:00:00Z')"
  );
  const starting = readAIAccountsOverview({
    catalog: baseCatalog(),
    db: t.agentService.db,
    now: NOW,
  });
  expect(starting.askLife.effective).toBe("Codex");
  expect(starting.askLife.switch).toEqual({
    reason: "Waiting for the current turn to finish.",
    status: "pending",
    target: "Claude",
  });
});

test("case-4-explicit-hand-over-and-subsequent-setting-change: real DB handover survives unchanged setting but yields to a new setting change", async () => {
  const t = setup();
  const codex = fakeRuntime();
  const claude = fakeRuntime();
  const pi = fakeRuntime();
  t.agentService.runtimes = {
    claudeAgent: claude.runtime,
    codex: codex.runtime,
    pi: pi.runtime,
  };

  setSettings({
    agentService: {
      defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
    },
    engine: "openrouter",
  });
  seeding(t.agentService.db).run(
    "insert into agent (id, brief, folder, runtime, role, status, created_at) values ('agt_main', 'main', '/tmp', 'codex', 'main', 'active', '2026-11-18T08:00:00Z')"
  );
  // Record Codex as seen in role_runtime_seen at T0.
  await followRuntimeSettings(t.agentService);

  // Explicit hand_over to Claude at T0 + 1h (asked_at >= seen_at).
  advance(HOUR);
  const moved = recordReassignmentOrRuntimeSwitch(
    t.agentService,
    "ask:hand-over-claude",
    { action: "hand_over", agent: "agt_main", runtime: "claudeAgent" },
    {}
  );
  expect("error" in moved).toBe(false);
  // Complete the runtime switch in DB (as advanceReassignmentsAndRuntimeSwitches does once idle).
  seeding(t.agentService.db).run(
    "update agent set runtime = 'claudeAgent' where id = 'agt_main'"
  );
  seeding(t.agentService.db).run(
    "update move set moved_at = '2026-11-18T10:00:00Z' where ask = 'ask:hand-over-claude'"
  );
  seeding(t.agentService.db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_main', 'agt_main', '2026-11-18T08:00:00Z', 'owner', '2026-12-30T00:00:00Z')"
  );
  seeding(t.agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, move, started_at, begun_at, ended_at, outcome) values ('agt_main', 'asg_main', 'main', 'ask:hand-over-claude', '2026-11-18T10:01:00Z', '2026-11-18T10:01:00Z', '2026-11-18T10:02:00Z', 'replied')"
  );

  // Running followRuntimeSettings again does NOT undo the explicit handover while setting stays Codex.
  await followRuntimeSettings(t.agentService);
  const handed = readAIAccountsOverview({
    catalog: baseCatalog(),
    db: t.agentService.db,
    now: NOW,
  });
  expect(handed.askLife).toMatchObject({
    configured: "Handed over (Follows Agents run on)",
    effective: "Claude",
    source: "hand_over",
  });
  expect(handed.askLife.switch).toBeUndefined();
  expect(handed.agents.effective).toBe("Codex · GPT-6.3-Astra");

  // Now the user changes Agents run on to Pi: the prior handover MUST NOT hide the newly pending switch!
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "pi", model: "pi-fast" },
    },
    engine: "openrouter",
  });
  const afterSettingChange = readAIAccountsOverview({
    catalog: baseCatalog(),
    db: t.agentService.db,
    now: NOW,
  });
  expect(afterSettingChange.askLife).toMatchObject({
    configured: "Follows Agents run on",
    effective: "Claude",
    source: "inherited_agents",
    switch: {
      reason: "Switch to OpenRouter pending.",
      status: "pending",
      target: "OpenRouter",
    },
  });
  expect(afterSettingChange.agents.effective).toBe("OpenRouter · Pi Fast");
});

test("case-5-reset-to-inherited: resetting Ask Life model restores inheritance and updates caption and overview", async () => {
  const spy = spyOn(catalog, "readAgentChoices").mockReturnValue(baseCatalog());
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
    expect(view.aiOverview?.memory.isPausedReserve).toBeUndefined();
  } finally {
    spy.mockRestore();
  }
});

test("case-7-and-11-quota-isolation: O(1) memory quota cache isolates engines, clears unread measurements, and stays separate from agent limits", async () => {
  // 1. Memory on Codex is over reserve (82%), while agent Codex has NO T3 limit.
  const codexQuotaSpy = spyOn(PROVIDERS.codex, "quota").mockResolvedValue({
    resetsAt: "2026-12-22T01:30:00Z",
    used: 82,
  });
  try {
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      },
      engine: "codex",
    });
    await quota("codex");
    const memoryPausedOnly = readAIAccountsOverview({
      catalog: baseCatalog(),
      now: NOW,
    });
    expect(memoryPausedOnly.memory.isPausedReserve).toBe(true);
    expect(memoryPausedOnly.memory.status).toContain("82% used, paused until");
    // Agent Codex must NOT inherit memory's quota or reset time.
    expect(memoryPausedOnly.askLife.status).toBeUndefined();
    expect(memoryPausedOnly.agents.status).toBeUndefined();

    // Switching memory engine to Claude does not inherit Codex's cached quota.
    expect(readLatestMemoryQuota("claude", NOW)).toBeUndefined();

    // An unread measurement (provider returns undefined) clears the prior cached quota rather than returning stale data.
    codexQuotaSpy.mockResolvedValue(undefined);
    await quota("codex");
    expect(readLatestMemoryQuota("codex", NOW)).toBeUndefined();

    // 2. Ask Life / agent Codex hits a T3 limit while memory Codex is below reserve (40%).
    codexQuotaSpy.mockResolvedValue({
      resetsAt: "2026-12-22T01:30:00Z",
      used: 40,
    });
    await quota("codex");
    const agentLimitedOnly = readAIAccountsOverview({
      catalog: baseCatalog({
        accounts: [
          {
            instanceId: "codex",
            limit: {
              kind: "session",
              resetsAt: "2026-12-22T03:00:00Z",
              windowDurationMins: 300,
            },
          },
        ],
      }),
      now: NOW,
    });
    expect(agentLimitedOnly.memory.isPausedReserve).toBeUndefined();
    expect(agentLimitedOnly.memory.status).toBe("40% used");
    expect(agentLimitedOnly.askLife.status).toContain(
      "Codex reached its 5-hour limit until"
    );
    expect(agentLimitedOnly.agents.status).toContain(
      "Codex reached its 5-hour limit until"
    );
  } finally {
    codexQuotaSpy.mockRestore();
  }
});

test("case-8-weekly-unknown-and-expired-reset: weekly limit, unknown reset, and expired reset render cleanly reusing #4343", async () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
    },
    engine: "codex",
  });

  // 1. Weekly limit with future reset
  const weekly = readAIAccountsOverview({
    catalog: baseCatalog({
      accounts: [
        {
          instanceId: "codex",
          limit: {
            kind: "weekly",
            resetsAt: "2026-12-25T10:00:00Z",
            windowDurationMins: 10_080,
          },
        },
      ],
      backup: { instanceId: "claudeAgent", model: "claude-sonnet-5-5" },
    }),
    now: NOW,
  });
  expect(weekly.askLife.status).toContain("Codex reached its weekly limit");
  expect(weekly.agents.status).toContain("Codex reached its weekly limit");
  expect(weekly.backup).toBe("Claude · Claude Sonnet 5.5");

  // 2. Expired reset: limit clears cleanly while backup remains shown
  const expired = readAIAccountsOverview({
    catalog: baseCatalog({
      accounts: [
        {
          instanceId: "codex",
          limit: {
            kind: "session",
            resetsAt: "2026-12-21T22:00:00Z",
            windowDurationMins: 300,
          },
        },
      ],
      backup: { instanceId: "claudeAgent", model: "claude-sonnet-5-5" },
    }),
    now: NOW,
  });
  expect(expired.askLife.status).toBeUndefined();
  expect(expired.agents.status).toBeUndefined();
  expect(expired.backup).toBe("Claude · Claude Sonnet 5.5");
  expect(expired.backupInstanceId).toBe("claudeAgent");

  // 3. Unknown reset: memory reserve pause without resetsAt, and thread usage_limit without reset time
  using unreadReset = spyOn(PROVIDERS.codex, "quota").mockResolvedValue({
    resetsAt: null,
    used: 88,
  });
  await quota("codex");
  expect(unreadReset).toHaveBeenCalled();
  const unknownMemoryReset = readAIAccountsOverview({
    catalog: baseCatalog(),
    now: NOW,
  });
  expect(unknownMemoryReset.memory).toEqual({
    engine: "codex",
    isPausedReserve: true,
    provider: "Codex",
    status: "88% used, paused over reserve",
    usage: { usedPercent: 88 },
  });

  const unknownAgentReset = presentThreadFailure(
    encodeStoredFailure({ failure: "usage_limit", provider: "Codex" }),
    {
      currentInstanceId: "codex",
      now: NOW,
      timeZoneOf: () => "UTC",
    }
  );
  expect(unknownAgentReset).toMatchObject({
    canContinue: true,
    isBlocked: false,
  });
  expect(unknownAgentReset?.text).toContain("Codex");
  expect(unknownAgentReset?.text).not.toContain("until");
});

test("case-9-combined-setup-and-no-emails: OpenRouter memory + Claude agents both shown cleanly with zero emails leaked", async () => {
  const spy = spyOn(catalog, "readAgentChoices").mockReturnValue(baseCatalog());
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
    expect(JSON.stringify(view.aiOverview)).not.toContain(
      "private-owner@example.test"
    );
    expect(JSON.stringify(view.aiOverview)).not.toContain("@");
  } finally {
    spy.mockRestore();
  }
});

test("two accounts of one provider keep their own usage, memory's stays apart, and a window past its reset is unknown", () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude_2", model: "claude-opus-5-5" },
    },
    engine: "claude",
  });
  const usage = (
    instanceId: string,
    usedPercent: number,
    resetsAt: string
  ) => ({
    checkedAt: "2026-12-21T22:20:00Z",
    driver: "claudeAgent",
    instanceId,
    windows: [
      {
        id: "week",
        kind: "weekly" as const,
        label: "Week",
        resetsAt,
        usedPercent,
      },
    ],
  });
  const overview = readAIAccountsOverview({
    catalog: baseCatalog({
      planUsages: [
        usage("claudeAgent", 90, "2026-12-21T22:00:00Z"),
        usage("claude_2", 10, "2026-12-25T00:00:00Z"),
      ],
    }),
    now: NOW,
  });
  expect(overview.accounts?.map((a) => [a.instanceId, a.windows[0]])).toEqual([
    [
      "claudeAgent",
      {
        id: "week",
        kind: "weekly",
        label: "Week",
        resetsAt: "2026-12-21T22:00:00Z",
      },
    ],
    [
      "claude_2",
      {
        id: "week",
        kind: "weekly",
        label: "Week",
        resetsAt: "2026-12-25T00:00:00Z",
        usedPercent: 10,
      },
    ],
  ]);
  expect(overview.agents.instanceId).toBe("claude_2");
  // The phone's fixture, with every part an account may carry.
  expectWire(
    "read_settings_ai_accounts",
    readAIAccountsOverview({
      catalog: baseCatalog({
        backup: { instanceId: "claude_2", model: "claude-sonnet-5-5" },
        planUsages: [
          {
            ...usage("claudeAgent", 90, "2026-12-21T22:00:00Z"),
            needsUsageAccess: true,
            unavailable: "probeFailed",
          },
          {
            ...usage("claude_2", 10, "2026-12-25T00:00:00Z"),
            savedResets: {
              count: 1,
              nextCreditId: "credit-1",
              nextExpiresAt: "2026-12-30T00:00:00Z",
            },
          },
        ],
      }),
      now: NOW,
    })
  );
  // Memory's login has no reading: unknown, never the agents' account's.
  expect(overview.memory).toEqual({
    engine: "claude",
    provider: "Claude",
    status: "Remaining allowance unknown",
  });
});

test("case-9b-email-shaped-account-label: a custom account label that is an email never reaches the shared read", () => {
  const choices = baseCatalog({
    instances: [
      {
        driver: "codex",
        instanceId: "codex_2",
        label: "someone@example.test",
        models: [],
      },
    ],
  });
  expect(accountLabelOf(choices, "codex_2")).toBe("Codex, second account");
  expect(
    catalog.selectionLabelOf({ instanceId: "codex_2", model: "m" }, choices)
  ).toBe("Codex, second account · m");
  expect(accountLabelOf(undefined, "x@example.test")).toBe("Your account");
});

test("AI account status shows only a fresh reserve for the selected agent model, separately from unknown memory allowance", () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
    },
    engine: "codex",
  });
  const catalog = baseCatalog({
    at: NOW.toISOString(),
    reservePercent: 75,
    accounts: [
      {
        instanceId: "claudeAgent",
        reserves: [
          {
            model: "claude-opus-5-5",
            observedAt: NOW.toISOString(),
            expiresAt: new Date(NOW.getTime() + 300000).toISOString(),
            over: true,
          },
        ],
      },
    ],
  });
  const view = readAIAccountsOverview({ catalog, now: NOW });
  expect(view.agents.status).toContain("Above reserve");
  expect(view.memory.status).toBe("Remaining allowance unknown");
  expect(
    readAIAccountsOverview({ catalog, now: new Date(NOW.getTime() + 60000) })
      .agents.status
  ).toBeUndefined();
});

test("D4: independent memory-ok / agent-down and inverse memory-paused / agent-ready readiness", async () => {
  setSettings({
    agentService: { setupProvider: "claudeAgent" },
    engine: "claude",
  });
  // Memory healthy (no reserve pause), while T3 catalog has zero ready Claude agent instances.
  const emptyCatalog: AgentChoices = {
    at: "2026-12-21T22:25:00Z",
    instances: [],
  };
  const memoryOkAgentDown = readAIAccountsOverview({
    catalog: emptyCatalog,
    now: NOW,
  });
  expect(memoryOkAgentDown.memory.provider).toBe("Claude");
  expect(memoryOkAgentDown.memory.isPausedReserve).toBeUndefined();
  // The list of ready accounts never says why one is missing: no sign-in is advised.
  for (const { status } of [
    memoryOkAgentDown.agents,
    memoryOkAgentDown.askLife,
  ]) {
    expect(status).toContain("couldn’t confirm this account is ready");
    expect(status).not.toMatch(/sign/i);
  }

  // Inverse: Memory paused over reserve while Claude agent is ready in T3 catalog.
  const claudeQuotaSpy = spyOn(PROVIDERS.claude, "quota").mockResolvedValue({
    resetsAt: new Date(NOW.getTime() + HOUR).toISOString(),
    used: 95,
  });
  try {
    await quota("claude");
    const memoryPausedAgentReady = readAIAccountsOverview({
      catalog: baseCatalog(),
      now: NOW,
    });
    expect(memoryPausedAgentReady.memory.isPausedReserve).toBe(true);
    expect(memoryPausedAgentReady.memory.status).toContain("paused");
    expect(memoryPausedAgentReady.agents.status).toBeUndefined();
    expect(memoryPausedAgentReady.askLife.status).toBeUndefined();
  } finally {
    claudeQuotaSpy.mockRestore();
  }
});

test("with no catalog, an instance reads as the same program on his settings and in an agent's refusal", () => {
  for (const [instanceId, label] of [
    ["codex", "Codex"],
    ["claudeAgent", "Claude"],
    ["pi", "OpenRouter"],
    ["codex_2", "Codex, second account"],
  ] as const) {
    expect(accountLabelOf(undefined, instanceId)).toBe(label);
    expect(programLabelOf(instanceId)).toBe(label);
    expect(catalog.selectionLabelOf({ instanceId }, undefined)).toBe(label);
  }
  // Only a stored agent may still carry the id from before T3's instances.
  expect(programLabelOf("claude")).toBe("Claude");
  expect(accountLabelOf(undefined, "claude")).toBe("Claude");
});
