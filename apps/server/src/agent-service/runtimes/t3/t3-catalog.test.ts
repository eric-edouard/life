import { expect, test, setSystemTime, spyOn } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  subscriptionReserveOf,
  readAgentChoices,
  selectionChoicesOf,
  providerFamilyOf,
  withCappedReasoningOf,
  withReasoningOf,
} from "../../../agent-service-reads/agent-choices";
import {
  READS_THREAD,
  READS_THREAD_PREFIXES,
} from "../../../agent-service-reads/t3-thread-class";
import { HOUR, clock } from "../../../core/clock";
import { memoryCodexHome } from "../../../core/codex-login";
import { readJson } from "../../../core/files";
import type { SelectionOption } from "../../../core/model-selection";
import { ModelSelection } from "../../../core/model-selection";
import { memoryPiHome } from "../../../core/pi-login";
import {
  setSettings,
  settings,
  selectedPiModels,
} from "../../../core/settings";
import {
  openRouterCatalogList,
  readOpenRouterCatalog,
} from "../../../models/runtime-auth";
import { renewPiRoute } from "./pi-routes";
import {
  classifyT3Refusal,
  planUsagesOf,
  agentChoicesOf,
  readT3Catalog,
  readT3Refusal,
  refreshAgentChoices,
  requireT3Selection,
  SelectionRefused,
} from "./t3-catalog";

// A made-up driver Life has never heard of: everything below must work for it with no provider-specific code. Its
// reasoning select is marked as ACP agents mark theirs (`role`).
const depth = {
  id: "depth",
  label: "Depth",
  options: [
    { id: "shallow", isDefault: true, label: "Shallow" },
    { id: "deep", label: "Deep" },
  ],
  role: "reasoning",
  type: "select",
};
const provider = {
  auth: { status: "authenticated" },
  displayName: "Studio",
  driver: "unfamiliar",
  hostHooks: {
    hostInstructions: true,
    personalConfigOff: true,
    toolHooks: true,
  },
  instanceId: "studio_one",
  models: [
    {
      capabilities: { optionDescriptors: [depth] },
      name: "Fast",
      slug: "fast-1",
    },
    {
      capabilities: { optionProfileId: "shared" },
      isDefault: true,
      name: "Big",
      slug: "big-2",
    },
  ],
  status: "ready",
};
/** The settings Life writes for T3: the send guard as tool hooks, his own provider setup off, web search off on reads threads. */
const lifeSettings = {
  hostedWebSearchOffThreads: [...READS_THREAD_PREFIXES],
  personalConfig: false,
  toolHooks: [{ argv: ["guard"], event: "preToolUse" }],
};
const config = {
  modelCapabilityProfiles: {
    shared: [{ id: "verbose", label: "Verbose", type: "boolean" }],
  },
  providers: [
    provider,
    { ...provider, instanceId: "warming", status: "warning" },
    {
      ...provider,
      auth: { status: "unauthenticated" },
      instanceId: "signed_out",
    },
  ],
  settings: lifeSettings,
};
const client = { config: () => Promise.resolve(config) };

test("the catalog keeps an unfamiliar driver, drops instances not ready or not signed in, and expands shared option profiles", async () => {
  const catalog = await readT3Catalog(client);
  expect(catalog.map((p) => p.instanceId)).toEqual(["studio_one"]);
  expect(
    catalog[0]?.models.map((m) => [m.slug, m.options.map((o) => o.id)])
  ).toEqual([
    ["fast-1", ["depth"]],
    ["big-2", ["verbose"]],
  ]);
});

test("the catalog lists only instances T3 refuses nothing (t3RefusalOf): a missing host hook, or T3 on its own defaults (it rejected Life's settings), lists nothing", async () => {
  const { hostHooks: _, ...bare } = provider;
  const hooks = provider.hostHooks;
  const lacking = [
    bare,
    { ...provider, hostHooks: { ...hooks, hostInstructions: false } },
    { ...provider, hostHooks: { ...hooks, toolHooks: false } },
    { ...provider, hostHooks: { hostInstructions: true, toolHooks: true } },
  ];
  expect(
    await readT3Catalog({
      config: () =>
        Promise.resolve({ providers: lacking, settings: lifeSettings }),
    })
  ).toEqual([]);
  for (const settings of [{}, { ...lifeSettings, personalConfig: true }]) {
    expect(
      await readT3Catalog({
        config: () => Promise.resolve({ ...config, settings }),
      })
    ).toEqual([]);
  }
});

test("a selection is T3's ModelSelection verbatim; a provider name in its place is refused", () => {
  const s = {
    instanceId: "studio_one",
    model: "fast-1",
    options: [{ id: "depth", value: "deep" }],
  };
  expect(ModelSelection.parse(s)).toEqual(s);
  expect(
    ModelSelection.safeParse({ model: "fast-1", provider: "studio_one" })
      .success
  ).toBe(false);
  expect(
    ModelSelection.safeParse({ instanceId: "studio one", model: "fast-1" })
      .success
  ).toBe(false);
});

test("an unknown, removed or signed-out instance refuses visibly, never another in its place; so do an unknown model or option", async () => {
  for (const instanceId of ["removed", "warming", "signed_out"]) {
    const refused = requireT3Selection(client, { instanceId, model: "fast-1" });
    await expect(refused).rejects.toBeInstanceOf(SelectionRefused);
    await expect(refused).rejects.toThrow(
      `${instanceId} can't run agents on T3 now (`
    );
  }
  await expect(
    requireT3Selection(client, { instanceId: "studio_one", model: "gone" })
  ).rejects.toThrow("Studio no longer offers gone");
  await expect(
    requireT3Selection(client, {
      instanceId: "studio_one",
      model: "fast-1",
      options: [{ id: "depth", value: "abyssal" }],
    })
  ).rejects.toThrow("has no depth abyssal");
  await expect(
    requireT3Selection(client, {
      instanceId: "studio_one",
      model: "big-2",
      options: [{ id: "verbose", value: "yes" }],
    })
  ).rejects.toThrow("takes on or off for verbose");
});

test("a selection T3 offers runs as given; with no model, on the instance's default model", async () => {
  expect(
    await requireT3Selection(client, {
      instanceId: "studio_one",
      model: "fast-1",
      options: [{ id: "depth", value: "deep" }],
    })
  ).toEqual({
    instanceId: "studio_one",
    model: "fast-1",
    options: [{ id: "depth", value: "deep" }],
  });
  expect(
    await requireT3Selection(client, { instanceId: "studio_one", model: null })
  ).toEqual({
    instanceId: "studio_one",
    model: "big-2",
  });
});

test("the owner's choices come from the catalog: each instance, model and reasoning value is a pick", async () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "life-choices-")),
    "agent-choices.json"
  );
  const choices = await refreshAgentChoices(client, path);
  expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual(choices);
  expect(selectionChoicesOf(choices).map((c): unknown => c.value)).toEqual([
    {
      instanceId: "studio_one",
      model: "fast-1",
      options: [{ id: "depth", value: "shallow" }],
    },
    {
      instanceId: "studio_one",
      model: "fast-1",
      options: [{ id: "depth", value: "deep" }],
    },
    { instanceId: "studio_one", model: "big-2" },
  ]);
});

// Claude's and Codex's descriptors as T3's catalog gives them (a live catalog's, with Life's T3 patch 0008 marking
// their effort selects `role: "reasoning"`).
const CLAUDE_EFFORT = {
  id: "effort",
  label: "Reasoning",
  options: [
    { id: "low", label: "Low" },
    { id: "medium", isDefault: true, label: "Medium" },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra High" },
    { id: "max", label: "Max" },
    { id: "ultrathink", label: "Ultrathink" },
  ],
  promptInjectedValues: ["ultrathink"],
  role: "reasoning",
  type: "select",
};
const CODEX_EFFORT = {
  currentValue: "medium",
  id: "reasoningEffort",
  label: "Reasoning",
  options: [
    { id: "low", label: "Low" },
    { id: "medium", isDefault: true, label: "Medium" },
  ],
  role: "reasoning",
  type: "select",
};
const CODEX_TIER = {
  currentValue: "default",
  id: "serviceTier",
  label: "Service Tier",
  options: [
    { id: "default", isDefault: true, label: "Standard" },
    { description: "2x speed, increased usage", id: "priority", label: "Fast" },
  ],
  type: "select",
};

const on = (
  instanceId: string,
  model: string | null
): {
  instanceId: string;
  model: string | null;
  options?: SelectionOption[];
} => ({
  instanceId,
  model,
});

test("the select T3's catalog marks reasoning is the reasoning option, whatever its id; another select is not", async () => {
  const catalog = await readT3Catalog({
    config: () =>
      Promise.resolve({
        settings: lifeSettings,
        providers: [
          {
            ...provider,
            instanceId: "claudeAgent",
            models: [
              {
                capabilities: {
                  optionDescriptors: [
                    CLAUDE_EFFORT,
                    { id: "fastMode", label: "Fast Mode", type: "boolean" },
                  ],
                },
                name: "Opus",
                slug: "claude-opus-5-5",
              },
            ],
          },
          {
            ...provider,
            instanceId: "codex",
            models: [
              {
                capabilities: {
                  optionDescriptors: [
                    CODEX_EFFORT,
                    CODEX_TIER,
                    // An effort id alone marks nothing: only T3's role does.
                    { ...CODEX_TIER, id: "effort" },
                  ],
                },
                name: "GPT",
                slug: "gpt-test",
              },
            ],
          },
        ],
      }),
  });
  const choices = agentChoicesOf(catalog);
  expect(
    choices.instances.map((i) =>
      i.models[0]?.options.map((o) => [o.id, o.role ?? null])
    )
  ).toEqual([
    [
      ["effort", "reasoning"],
      ["fastMode", null],
    ],
    [
      ["reasoningEffort", "reasoning"],
      ["serviceTier", null],
      ["effort", null],
    ],
  ]);
  // The main session's quick default reaches both.
  expect(
    withReasoningOf(on("claudeAgent", "claude-opus-5-5"), "low", choices)
      .options
  ).toEqual([{ id: "effort", value: "low" }]);
  expect(withReasoningOf(on("codex", null), "low", choices).options).toEqual([
    { id: "reasoningEffort", value: "low" },
  ]);

  // Capping reasoning for live voice replaces concrete values strictly above "low" in-place and leaves default/unset/lower untouched.
  const choicesWithDefault = {
    ...choices,
    instances: choices.instances.map((inst) => ({
      ...inst,
      models: inst.models.map((m) => ({
        ...m,
        options: m.options.map((o) =>
          o.role === "reasoning" && o.values
            ? {
                ...o,
                values: [
                  { id: "default", isDefault: true, label: "Default" },
                  { id: "minimal", label: "Minimal" },
                  ...o.values,
                ],
              }
            : o
        ),
      })),
    })),
  };
  expect(
    withCappedReasoningOf(
      {
        ...on("claudeAgent", "claude-opus-5-5"),
        options: [
          { id: "fastMode", value: true },
          { id: "effort", value: "high" },
        ],
      },
      "low",
      choicesWithDefault
    ).options
  ).toEqual([
    { id: "fastMode", value: true },
    { id: "effort", value: "low" },
  ]);
  expect(
    withCappedReasoningOf(
      {
        ...on("codex", null),
        options: [
          { id: "reasoningEffort", value: "medium" },
          { id: "serviceTier", value: "fast" },
        ],
      },
      "low",
      choicesWithDefault
    ).options
  ).toEqual([
    { id: "reasoningEffort", value: "low" },
    { id: "serviceTier", value: "fast" },
  ]);
  for (const unchanged of [
    undefined,
    [],
    [{ id: "effort", value: "default" }],
    [{ id: "effort", value: "minimal" }],
    [{ id: "effort", value: "low" }],
  ]) {
    const base = {
      ...on("claudeAgent", "claude-opus-5-5"),
      ...(unchanged === undefined ? {} : { options: unchanged }),
    };
    expect(withCappedReasoningOf(base, "low", choicesWithDefault)).toEqual(
      base
    );
  }
});

const refusalOf = (providers: unknown[], settings: unknown = lifeSettings) =>
  readT3Refusal(
    { config: () => Promise.resolve({ providers, settings }) },
    "studio_one"
  );

test("an unfamiliar driver with every host hook runs, on Life's settings", async () => {
  expect(await refusalOf([provider])).toBeUndefined();
});

test("a missing, unready or signed-out instance refuses in T3's own words", async () => {
  expect(await refusalOf([])).toBe("T3 lists no instance studio_one");
  expect(
    await refusalOf([
      { ...provider, message: "Codex CLI not found", status: "error" },
    ])
  ).toBe("its status is error: Codex CLI not found");
  expect(
    await refusalOf([{ ...provider, auth: { status: "unauthenticated" } }])
  ).toBe("it isn't signed in (unauthenticated)");
});

test("signed-out accounts point to Life’s account menu without exposing raw provider errors", async () => {
  const account = {
    ...provider,
    enabled: true,
    installed: true,
    setup: { canAuthenticate: true },
    auth: { status: "unauthenticated" },
    status: "error",
    message: "run a command in a private folder",
  };
  const signIn = `On your computer, open Life’s menu and choose AI accounts. Sign in to Studio, then ask again.`;
  expect(await refusalOf([account])).toEqual({ signIn });
  expect(
    await refusalOf([{ ...account, setup: { canAuthenticate: false } }])
  ).toBe("it isn't signed in (unauthenticated)");
  const accountClient = {
    config: () =>
      Promise.resolve({ settings: lifeSettings, providers: [account] }),
  };
  expect(await readT3Catalog(accountClient)).toEqual([]);
  await expect(
    requireT3Selection(accountClient, { instanceId: account.instanceId })
  ).rejects.toThrow(signIn);
  expect(await refusalOf([account], {})).toContain("send guard");
});

test("only a confirmed, available sign-in is a repair, even with another account signed out", () => {
  const other = {
    ...provider,
    enabled: true,
    installed: true,
    setup: { canAuthenticate: true },
    auth: { status: "unauthenticated" },
    instanceId: "other",
  };
  const reason = (over: Partial<typeof other>) =>
    classifyT3Refusal(
      {
        ...config,
        providers: [{ ...other, instanceId: "studio_one", ...over }, other],
      },
      "studio_one"
    )?.refusal.reason;
  expect(reason({})).toBe("signed_out");
  expect(reason({ status: "warning" })).toBe("signed_out");
  expect(reason({ auth: { status: "unknown" } })).toBe("check_unavailable");
  expect(reason({ auth: { status: "checking" } })).toBe("check_unavailable");
  expect(reason({ auth: { status: "unknown" }, status: "error" })).toBe(
    "account_unavailable"
  );
  expect(reason({ enabled: false })).toBe("account_unavailable");
  expect(reason({ installed: false })).toBe("account_unavailable");
  expect(reason({ setup: { canAuthenticate: false } })).toBe(
    "account_unavailable"
  );
});

test("a driver short of any host hook refuses, naming each it lacks", async () => {
  const { hostHooks: _, ...bare } = provider;
  expect(await refusalOf([bare])).toBe(
    "its unfamiliar driver lacks the send guard's tool hooks, host instructions, keeping his own provider setup out"
  );
  expect(
    await refusalOf([
      {
        ...provider,
        hostHooks: { hostInstructions: true, toolHooks: true },
      },
    ])
  ).toBe("its unfamiliar driver lacks keeping his own provider setup out");
});

test("a Codex account T3's settings take off Life's Codex home is refused, saying why", async () => {
  const codex = { ...provider, driver: "codex" };
  const refusalFor = (entry: unknown) =>
    refusalOf([codex], {
      ...lifeSettings,
      providerInstances: { studio_one: entry },
    });
  const why =
    "its codex driver lacks Life's own Codex home (this account names a home of its own, or is set up as managed)";
  for (const entry of [
    { config: { homePath: "~/.codex" } },
    { config: { setupMode: "managed" } },
    { environment: [{ name: "CODEX_HOME", value: "/made-up/home" }] },
    { environment: [{ name: "Codex_Home", value: "" }] },
    { environment: [{ name: "CODEX_HOME", sensitive: true }] },
    { config: "unreadable" },
  ]) {
    expect(await refusalFor(entry)).toBe(why);
  }
  for (const entry of [
    undefined,
    { driver: "codex" },
    { config: { homePath: " ", shadowHomePath: "/made-up/account" } },
    { config: { homePath: memoryCodexHome } },
    { environment: [{ name: "CODEX_HOME", value: memoryCodexHome }] },
  ]) {
    expect(await refusalFor(entry)).toBeUndefined();
  }
  // Another driver's `homePath` is its own.
  expect(
    await refusalOf([provider], {
      ...lifeSettings,
      providerInstances: { studio_one: { config: { homePath: "/elsewhere" } } },
    })
  ).toBeUndefined();
});

test("T3 on its defaults (it rejected Life's settings) runs no agent, whatever its drivers report", async () => {
  expect(await refusalOf([provider], {})).toBe(
    "T3 runs without the send guard's tool hooks (it didn't take Life's settings)"
  );
  expect(
    await refusalOf([provider], {
      ...lifeSettings,
      personalConfig: true,
    })
  ).toBe("T3 loads his own provider setup (it didn't take Life's settings)");
  expect(
    await refusalOf([provider], {
      ...lifeSettings,
      hostedWebSearchOffThreads: [],
    })
  ).toBe(
    "T3 leaves Codex's web search on read-only turns (it didn't take Life's settings)"
  );
  expect(
    await refusalOf([provider], {
      ...lifeSettings,
      hostedWebSearchOffThreads: [READS_THREAD],
    })
  ).toBe(
    "T3 leaves Codex's web search on read-only turns (it didn't take Life's settings)"
  );
});

test("setup subscription requires the primary signed-in account and one declared model, even on a later turn", async () => {
  for (const [driver, type] of [
    ["codex", "chatgpt"],
    ["claudeAgent", "pro"],
    ["claudeAgent", "max"],
    ["claudeAgent", "Max"],
    ["claudeAgent", "max5"],
    ["claudeAgent", "max20"],
    ["claudeAgent", "claude_max_20x_subscription"],
    ["claudeAgent", "claude_pro_subscription"],
    ["claudeAgent", "claude_max_subscription"],
    // Regression case (#4632): T3 passes on a plan name Life had not listed.
    ["claudeAgent", "Claude Ultra"],
    ["claudeAgent", "Claude Pro"],
    ["claudeAgent", "Claude Max"],
    ["claudeAgent", "a plan named tomorrow"],
  ] as const) {
    const account = {
      ...provider,
      driver,
      instanceId: driver,
      auth: { status: "authenticated", type },
    };
    const selection = { instanceId: driver, setupProvider: driver };
    const check = (...providers: unknown[]) =>
      requireT3Selection(
        { config: () => Promise.resolve({ ...config, providers }) },
        selection
      );
    expect(await check(provider, account)).toEqual({
      instanceId: driver,
      model: "big-2",
    });
    for (const accounts of [
      [provider],
      [{ ...account, auth: { status: "unauthenticated" } }],
      [{ ...account, auth: { status: "authenticated", type: "apiKey" } }],
      [
        {
          ...account,
          auth: { ...account.auth, endpoint: "https://example.invalid" },
        },
      ],
      [{ ...account, driver: "other" }],
      [{ ...account, instanceId: "other" }],
      [account, { ...account, instanceId: "another" }],
      [{ ...account, models: provider.models.slice(0, 1) }],
      [
        {
          ...account,
          models: provider.models.map((m) => ({ ...m, isDefault: true })),
        },
      ],
    ])
      await expect(check(...accounts)).rejects.toThrow(SelectionRefused);
  }
});

test("a Claude account that is not a personal paid plan never runs setup's pick", async () => {
  // Vertex, Foundry and gateways come without a type.
  for (const type of [
    undefined,
    "",
    "apiKey",
    "Claude API",
    "bedrock",
    "customEndpoint",
    "free",
    "team",
    "enterprise",
    "Claude Free",
    "Claude Team",
    "Claude Enterprise",
    "claude_team_subscription",
    "team_premium",
  ]) {
    const account = {
      ...provider,
      auth: { status: "authenticated", type },
      driver: "claudeAgent",
      instanceId: "claudeAgent",
    };
    await expect(
      requireT3Selection(
        {
          config: () => Promise.resolve({ ...config, providers: [account] }),
        },
        { instanceId: "claudeAgent", setupProvider: "claudeAgent" }
      ),
      String(type)
    ).rejects.toThrow("Claude Pro or Max");
  }
});

test("failure diagnostics identify additional accounts by driver only", () => {
  const catalog = {
    at: "2026-01-01T10:00:00Z",
    instances: [
      {
        driver: "claudeAgent",
        instanceId: "secondary",
        label: "Private",
        models: [],
      },
      { driver: "unknown", instanceId: "another", label: "Claude", models: [] },
    ],
  };
  expect(providerFamilyOf("secondary", catalog)).toBe("Claude");
  expect(providerFamilyOf("another", catalog)).toBe("AI provider");
});

test("the poll caches only scoped, expiring decisions and clears them on timeout", async () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "life-reserve-")),
    "agent-choices.json"
  );
  const now = clock().getTime();
  const reading = {
    model: "big-2",
    over: true,
    observedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 120_000).toISOString(),
  };
  await refreshAgentChoices(
    {
      ...client,
      rpc: (_tag, input) => {
        expect(input).toEqual({ reservePercent: 75 });
        return Promise.resolve({
          accounts: [
            {
              instanceId: "studio_one",
              reserves: [{ ...reading, raw: "private" }],
            },
          ],
          selection: null,
          backup: null,
        });
      },
    },
    path
  );
  const choices = readAgentChoices(path);
  const selected = { instanceId: "studio_one", model: null };
  if (!choices) throw new Error("Missing choices");
  const at = Date.parse(choices.at);
  expect(subscriptionReserveOf(selected, choices, 75, at)).toEqual(reading);
  expect(
    subscriptionReserveOf(selected, choices, 75, at + 60_000)
  ).toBeUndefined();
  expect(subscriptionReserveOf(selected, choices, 80, at)).toBeUndefined();
  expect(
    subscriptionReserveOf({ ...selected, model: "fast-1" }, choices, 75, at)
  ).toBeUndefined();
  expect(
    subscriptionReserveOf({ ...selected, instanceId: "other" }, choices, 75, at)
  ).toBeUndefined();
  await refreshAgentChoices(
    { ...client, rpc: () => new Promise(() => {}) },
    path
  );
  expect(readAgentChoices(path)?.accounts).toBeUndefined();
});

test("Pi catalog exposes user-selectable OpenRouter models alongside Flash and refuses custom endpoints on setupProvider pi", async () => {
  const flash = "openrouter/deepseek/deepseek-v4.1-flash-1214";
  const pi = {
    ...provider,
    driver: "pi",
    instanceId: "pi",
    models: [
      { name: "Other", slug: "openrouter/other", isDefault: true },
      { name: "Flash", slug: flash },
    ],
  };
  const catalog = await readT3Catalog({
    config: () => Promise.resolve({ ...config, providers: [pi] }),
  });
  expect(catalog[0]?.models.map((m) => [m.slug, m.isDefault])).toEqual([
    ["openrouter/other", true],
    [flash, false],
  ]);
  await expect(
    requireT3Selection(
      {
        config: () =>
          Promise.resolve({
            ...config,
            providers: [
              {
                ...pi,
                auth: { ...pi.auth, endpoint: "https://custom.example.test" },
              },
            ],
          }),
      },
      { instanceId: "pi", model: flash, setupProvider: "pi" }
    )
  ).rejects.toThrow("Life needs OpenRouter ready in AI accounts");
});

test("each signed-in account's plan usage is its own row, with no email, token or fingerprint, and unknown shapes left out", () => {
  const usageLimits = {
    checkedAt: "2026-12-22T08:00:00.000Z",
    credentialFingerprint: "fingerprint-one",
    externalUsage: { label: "Elsewhere", url: "https://example.test/usage" },
    resetCredits: { availableCount: 1, nextCreditId: "credit_1" },
    unavailable: { message: "token sk-made-up", reason: "probeFailed" },
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "5 hours",
        resetsAt: "2026-12-22T12:00:00.000Z",
        usedPercent: 40,
      },
      { id: "new", kind: "hourly", label: "New kind", usedPercent: 1 },
      { id: "odd", kind: "other", label: "a@example.test", usedPercent: 1 },
    ],
  };
  const usages = planUsagesOf({
    ...config,
    providers: [
      {
        ...provider,
        auth: { email: "one@example.test", status: "authenticated" },
        displayName: "one@example.test",
        usageLimits,
      },
      {
        ...provider,
        instanceId: "studio_two",
        status: "warning",
        usageLimits: { ...usageLimits, resetCredits: undefined, windows: [] },
      },
      {
        ...provider,
        auth: { status: "unauthenticated" },
        instanceId: "signed_out",
        usageLimits,
      },
      { ...provider, instanceId: "unread" },
      { ...provider, instanceId: "odd", usageLimits: "a shape unknown" },
    ],
  });
  expect(usages).toEqual([
    {
      checkedAt: "2026-12-22T08:00:00.000Z",
      driver: "unfamiliar",
      instanceId: "studio_one",
      savedResets: { count: 1, nextCreditId: "credit_1" },
      unavailable: "probeFailed",
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "5 hours",
          resetsAt: "2026-12-22T12:00:00.000Z",
          usedPercent: 40,
        },
      ],
    },
    {
      checkedAt: "2026-12-22T08:00:00.000Z",
      driver: "unfamiliar",
      instanceId: "studio_two",
      label: "Studio",
      unavailable: "probeFailed",
      windows: [],
    },
  ]);
  expect(JSON.stringify(usages)).not.toMatch(/@|fingerprint|sk-|https:/);
});

test("Pi checks each override and cannot extend expiring evidence on a failed refresh", async () => {
  const before = settings();
  const id = "example/private";
  const other = "example/marked";
  const pick = (model: string) => ({
    instanceId: "pi",
    model: `openrouter/${model}`,
  });
  const pi = {
    ...provider,
    instanceId: "pi",
    driver: "pi",
    models: [id, other].map((model) => ({
      slug: pick(model).model,
      name: model,
    })),
  };
  const client = {
    config: () => Promise.resolve({ ...config, providers: [pi] }),
  };
  const file = join(memoryPiHome, "openrouter-routes.json");
  const read = () =>
    readJson<
      Record<
        string,
        { provider: { only?: string[]; zdr?: boolean }; until: number }
      >
    >(file) ?? {};
  const epoch = Date.parse("2028-04-04T00:00:00Z");
  setSystemTime(epoch);
  let hostsOffline = false;
  let withdrawn = false;
  let tag = "example";
  let gate: Promise<void> | undefined;
  let lookups = 0;
  let offline = false;
  const fetcher = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === "string" ? input : "";
      await Promise.resolve();
      if (offline || (hostsOffline && url.endsWith("/endpoints")))
        throw new Error("offline");
      if (url.endsWith("/models"))
        return Response.json({
          data: [id, other].map((model) => ({
            id: model,
            name: model,
            architecture: { input_modalities: ["text", "image"] },
            context_length: 300_000,
            supported_parameters: ["reasoning"],
          })),
        });
      if (url.endsWith("/zdr"))
        return Response.json({
          data: withdrawn
            ? []
            : [{ model_id: id, tag, safety_retention: false }],
        });
      const captured = tag;
      lookups++;
      await gate;
      return Response.json({
        data: {
          endpoints: [
            {
              tag: captured,
              context_length: 300_000,
              supported_parameters: ["reasoning"],
            },
          ],
        },
      });
    }, fetch)
  );
  try {
    setSettings({
      agentService: {
        roleSelections: { main: pick(id) },
        scopes: { "project:sample": { selection: pick(other) } },
      },
      openrouter: null,
    });
    expect([...selectedPiModels(settings())]).toEqual([id, other]);
    const catalog = await readOpenRouterCatalog();
    const choices = agentChoicesOf(
      await readT3Catalog(client),
      openRouterCatalogList(catalog)
    );
    expect(choices.instances[0]?.models).toMatchObject([
      {
        id: pick(id).model,
        retention: "nothing",
        isAccepted: false,
        openRouterModel: id,
      },
      {
        id: pick(other).model,
        retention: "noPromise",
        isAccepted: false,
        openRouterModel: other,
      },
    ]);
    await expect(requireT3Selection(client, pick(other))).rejects.toMatchObject(
      { refusal: { reason: "model_paused" } }
    );
    setSettings({ openrouter: { mayKeepCopy: [other] } });
    await requireT3Selection(client, pick(other));
    expect(read()[other]?.provider.zdr).toBeUndefined();
    setSettings({ openrouter: { mayKeepCopy: [] } });
    await requireT3Selection(client, pick(id));
    expect(read()[other]).toBeUndefined();
    expect(Object.keys(read()[id] ?? {}).sort()).toEqual(["provider", "until"]);
    setSettings({ openrouter: { mayKeepCopy: [other] } });
    await requireT3Selection(client, pick(other));
    setSettings({ openrouter: { mayKeepCopy: [] } });
    const stopMarked = renewPiRoute(pick(other).model);
    stopMarked();
    expect(read()[other]).toBeUndefined();
    setSystemTime(epoch + HOUR - 100);
    await requireT3Selection(client, pick(id));
    expect(read()[id]).toMatchObject({
      until: epoch + HOUR,
      provider: { only: ["example"], zdr: true },
    });
    const flush = async () => {
      for (let i = 0; i < 6; i += 1) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
      }
    };
    const waitFor = async (ready: () => boolean) => {
      for (let i = 0; i < 400 && !ready(); i += 1) {
        await Bun.sleep(5);
      }
      expect(ready()).toBe(true);
    };
    hostsOffline = true;
    const stopUnresolved = renewPiRoute(pick(id).model);
    await waitFor(() => read()[id] === undefined);
    stopUnresolved();
    expect(read()[id]).toBeUndefined();
    hostsOffline = false;
    await requireT3Selection(client, pick(id));
    const expires = epoch + 2 * HOUR - 100;
    setSystemTime(expires - 100);
    offline = true;
    const beforeOfflineCheck = fetcher.mock.calls.length;
    const stop = renewPiRoute(pick(id).model);
    try {
      await waitFor(() => fetcher.mock.calls.length > beforeOfflineCheck);
      await flush();
      expect(read()[id]?.until).toBe(expires);
      setSystemTime(expires);
      await expect(requireT3Selection(client, pick(id))).rejects.toMatchObject({
        refusal: { reason: "check_unavailable" },
      });
      expect(read()[id]).toBeUndefined();
    } finally {
      stop();
    }
    setSystemTime(expires - 100);
    offline = false;
    await requireT3Selection(client, pick(id));
    offline = true;
    // Overlapping turns share one retry, even after the evidence expires.
    const renewal = spyOn(globalThis, "setInterval");
    const beforeRenewal = fetcher.mock.calls.length;
    const releaseOne = renewPiRoute(pick(id).model);
    const releaseTwo = renewPiRoute(pick(id).model);
    try {
      const tick = renewal.mock.calls[0]?.[0];
      if (typeof tick !== "function") throw new Error("Missing renewal tick");
      await waitFor(() => fetcher.mock.calls.length > beforeRenewal);
      await flush();
      const calls = fetcher.mock.calls.length;
      releaseOne();
      releaseOne();
      setSystemTime(expires + 1);
      tick();
      await waitFor(() => read()[id] === undefined);
      await flush();
      expect(read()[id]).toBeUndefined();
      expect(fetcher.mock.calls.length).toBe(calls);
      offline = false;
      setSystemTime(expires + 16_000);
      const count = lookups;
      tick();
      tick();
      await waitFor(() => read()[id]?.until === expires + 16_000 + HOUR);
      expect(read()[id]?.until).toBe(expires + 16_000 + HOUR);
      expect(lookups).toBe(count + 1);
      expect(renewal.mock.calls).toHaveLength(1);

      const secret = await import("../../../core/secret");
      const writer = spyOn(secret, "writePrivate").mockImplementationOnce(
        () => {
          throw new Error("disk busy");
        }
      );
      try {
        setSystemTime(expires + HOUR);
        tick();
        await waitFor(() => writer.mock.calls.length > 0);
        await flush();
        const requests = fetcher.mock.calls.length;
        expect(read()[id]?.until).toBe(expires + 16_000 + HOUR);
        tick();
        await waitFor(() => read()[id]?.until === expires + 2 * HOUR);
        expect(read()[id]?.until).toBe(expires + 2 * HOUR);
        expect(fetcher.mock.calls.length).toBe(requests);
      } finally {
        writer.mockRestore();
      }

      const late = Promise.withResolvers<void>();
      gate = late.promise;
      const beforeLate = lookups;
      setSystemTime(expires + 2 * HOUR - 100);
      tick();
      await waitFor(() => lookups > beforeLate);
      releaseTwo();
      late.resolve();
      await flush();
      tick();
      expect(read()[id]?.until).toBe(expires + 2 * HOUR);
    } finally {
      gate = undefined;
      releaseTwo();
      renewal.mockRestore();
    }
    // Withdrawal while expired also ends retries after connectivity returns.
    setSettings({ openrouter: { mayKeepCopy: [other] } });
    await requireT3Selection(client, pick(other));
    const deadline = read()[other]?.until;
    if (deadline === undefined) throw new Error("Missing grant");
    setSystemTime(deadline - 100);
    offline = true;
    const timers = spyOn(globalThis, "setInterval");
    const beforeOther = fetcher.mock.calls.length;
    const release = renewPiRoute(pick(other).model);
    try {
      const tick = timers.mock.calls[0]?.[0];
      if (typeof tick !== "function") throw new Error("Missing renewal tick");
      await waitFor(() => fetcher.mock.calls.length > beforeOther);
      await flush();
      setSystemTime(deadline + 16_000);
      const attempts = fetcher.mock.calls.length;
      tick();
      await waitFor(
        () =>
          read()[other] === undefined && fetcher.mock.calls.length > attempts
      );
      await flush();
      expect(read()[other]).toBeUndefined();
      expect(fetcher.mock.calls.length).toBeGreaterThan(attempts);
      const failed = fetcher.mock.calls.length;
      tick();
      setSettings({ openrouter: { mayKeepCopy: [] } });
      tick();
      offline = false;
      setSystemTime(deadline + 32_000);
      setSettings({ openrouter: { mayKeepCopy: [other] } });
      tick();
      await flush();
      expect(fetcher.mock.calls.length).toBe(failed);
      expect(read()[other]).toBeUndefined();
    } finally {
      release();
      timers.mockRestore();
      setSettings({ openrouter: { mayKeepCopy: [] } });
    }
    setSystemTime(expires);
    // A replacement catalog can arrive mid-turn.
    offline = false;
    await requireT3Selection(client, pick(id));
    expect(read()[id]?.until).toBe(expires + HOUR);
    // Distinct snapshots can share an expiry. A removed host cannot serve
    // retries during discovery, even if a second refresh overtakes the first.
    tag = "next";
    await readOpenRouterCatalog(undefined, true);
    const deferred = Promise.withResolvers<void>();
    gate = deferred.promise;
    const intervals = spyOn(globalThis, "setInterval");
    const beforeDeferred = lookups;
    const stopRenew = renewPiRoute(pick(id).model);
    try {
      const tick = intervals.mock.calls[0]?.[0];
      if (typeof tick !== "function") throw new Error("Missing renewal tick");
      expect(read()[id]).toBeUndefined();
      await waitFor(() => lookups > beforeDeferred);
      tag = "final";
      await readOpenRouterCatalog(undefined, true);
      tick();
      deferred.resolve();
      await flush();
      tick();
      await waitFor(() => read()[id]?.provider.only?.[0] === "final");
      expect(read()[id]?.provider).toMatchObject({
        only: ["final"],
        zdr: true,
      });

      // A late failure cannot clear a newer selection.
      const late = Promise.withResolvers<void>();
      gate = late.promise;
      tag = "late";
      await readOpenRouterCatalog(undefined, true);
      const beforeLateLookup = lookups;
      tick();
      await waitFor(() => lookups > beforeLateLookup);
      gate = undefined;
      tag = "current";
      await readOpenRouterCatalog(undefined, true);
      await requireT3Selection(client, pick(id));
      late.resolve();
      await flush();
      expect(read()[id]?.provider).toMatchObject({ only: ["current"] });

      withdrawn = true;
      await readOpenRouterCatalog(undefined, true);
      tick();
      await waitFor(() => read()[id] === undefined);
      await flush();
      expect(read()[id]).toBeUndefined();
      const count = lookups;
      tick();
      await flush();
      expect(lookups).toBe(count);
    } finally {
      stopRenew();
      intervals.mockRestore();
    }
    setSettings({ openrouter: { mayKeepCopy: [id] } });
    await requireT3Selection(client, pick(id));
    expect(read()[id]?.provider.zdr).toBeUndefined();
    // A failed removal must not tie a newly admitted turn to a revoked timer.
    const writes = spyOn(await import("../../../core/secret"), "writePrivate");
    const ticks = spyOn(globalThis, "setInterval");
    const old = renewPiRoute(pick(id).model);
    try {
      const first = ticks.mock.calls[0]?.[0];
      if (typeof first !== "function") throw new Error("Missing first tick");
      setSettings({ openrouter: { mayKeepCopy: [] } });
      writes.mockImplementationOnce(() => {
        throw new Error("disk busy");
      });
      first();
      await flush();
      setSettings({ openrouter: { mayKeepCopy: [id] } });
      await requireT3Selection(client, pick(id));
      const fresh = renewPiRoute(pick(id).model);
      try {
        expect(ticks.mock.calls).toHaveLength(2);
        old();
        first();
        expect(read()[id]).toBeDefined();
      } finally {
        fresh();
      }
    } finally {
      old();
      ticks.mockRestore();
      writes.mockRestore();
    }
    withdrawn = false;
    await readOpenRouterCatalog(undefined, true);
    const stopUpgrade = renewPiRoute(pick(id).model);
    try {
      expect(read()[id]).toBeUndefined();
      await waitFor(() => read()[id]?.provider.zdr === true);
      expect(read()[id]?.provider.zdr).toBe(true);
    } finally {
      stopUpgrade();
    }
    setSettings({ openrouter: { mayKeepCopy: [] } });
    withdrawn = true;
    setSystemTime(expires + 1000);
    await readOpenRouterCatalog(undefined, true);
    const stopWithdrawn = renewPiRoute(pick(id).model);
    await waitFor(() => read()[id] === undefined);
    stopWithdrawn();
    expect(read()[id]).toBeUndefined();
  } finally {
    fetcher.mockRestore();
    setSystemTime();
    setSettings({
      agentService: before.agentService ?? null,
      openrouter: before.openrouter ?? null,
    });
  }
});
