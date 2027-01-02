import { afterEach, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";

import { clock } from "../core/clock";
import { writeJson, writeWhole } from "../core/files";
import { AGENT_CHOICES } from "../core/paths";
import { setSettings, settings } from "../core/settings";
import { ZONES } from "../memory/store/memory-paths";
import { accountNameOf, selectionChoicesOf, builtInOf } from "./agent-choices";
import type { AgentChoices } from "./agent-choices";
import { selectionOf } from "./agent-selection-read";

// His defaults (his words of 19 and 23 Dec 2026) for what he set none of: Claude Sonnet 5.6 at medium (Opus 5.5 where
// an account doesn't list it), else Codex GPT-6.3-Astra at
// medium, else Pi on DeepSeek V4.1 (1214), each only while T3 lists it; what he set always stands.

const before = settings().agentService;
afterEach(() => {
  setSettings({ agentService: before ?? null });
  rmSync(AGENT_CHOICES, { force: true });
});

const effort = (id: string) => ({
  id,
  label: "Effort",
  role: "reasoning" as const,
  type: "select" as const,
  values: ["low", "medium", "high"].map((v) => ({ id: v, label: v })),
});
const instance = (
  instanceId: string,
  model: string,
  option?: string,
  driver = instanceId
) => ({
  driver,
  instanceId,
  label: instanceId,
  models: [
    {
      id: model,
      name: model,
      options: option === undefined ? [] : [effort(option)],
    },
  ],
});
const listing = (...instances: AgentChoices["instances"]): AgentChoices => ({
  at: clock().toISOString(),
  instances,
});

const CLAUDE = instance("claudeAgent", "claude-sonnet-5-6", "effort");
const OLDER_CLAUDE = instance("claudeAgent", "claude-opus-5-5", "effort");
const CODEX = instance("codex", "gpt-6.3-astra", "reasoningEffort");
const PI = instance("pi", "openrouter/deepseek/deepseek-v4.1-flash-1214");

test("an account is called what T3 calls it, else its id in words", () => {
  const rows = [
    [{ displayName: "Work", instanceId: "claude_2" }, "Work"],
    [{ displayName: "", instanceId: "codex" }, "Codex"],
    [{ instanceId: "claude_2" }, "Claude, second account"],
    [{ instanceId: "codex_3" }, "Codex, third account"],
    [{ instanceId: "codex_0b8f3c2e1d4a" }, "Codex, another account"],
    [{ instanceId: "claudeAgent_0123456789ab" }, "Claude, another account"],
    [{ instanceId: "made_up" }, "made_up"],
  ] as const;
  for (const [account, name] of rows) {
    expect(accountNameOf(account)).toBe(name);
  }
});

test("the first of his defaults T3 lists, with its model and option, in his order", () => {
  expect(builtInOf(undefined, listing(PI, CODEX, CLAUDE))?.instanceId).toBe(
    "claudeAgent"
  );
  expect(builtInOf(undefined, listing(PI, CODEX))?.instanceId).toBe("codex");
  expect(builtInOf(undefined, listing(PI))?.instanceId).toBe("pi");
  // An account without Sonnet 5.6 keeps Opus 5.5, still before the other programs; with both, Sonnet 5.6.
  expect(builtInOf(undefined, listing(CODEX, OLDER_CLAUDE))?.modelId).toBe(
    "claude-opus-5-5"
  );
  const both = {
    ...CLAUDE,
    models: [...OLDER_CLAUDE.models, ...CLAUDE.models],
  };
  expect(builtInOf(undefined, listing(both))?.modelId).toBe(
    "claude-sonnet-5-6"
  );
  // An instance T3 lists without that model, or without that effort, is not his default.
  expect(
    builtInOf(
      undefined,
      listing(instance("claudeAgent", "claude-opus-4-8", "effort"), PI)
    )?.instanceId
  ).toBe("pi");
  expect(
    builtInOf(undefined, listing(instance("codex", "gpt-6.3-astra")))
  ).toBeUndefined();
  expect(builtInOf(undefined, undefined)).toBeUndefined();
});

test("an added account of a provider has that provider's default, on its own instance", () => {
  const codex2 = instance(
    "codex_a1b2c3d4e5f6",
    "gpt-6.3-astra",
    "reasoningEffort",
    "codex"
  );
  writeJson(AGENT_CHOICES, listing(CODEX, codex2));
  setSettings({ agentService: {} });
  expect(selectionOf({ runtime: "codex_a1b2c3d4e5f6" })).toEqual({
    instanceId: "codex_a1b2c3d4e5f6",
    model: "gpt-6.3-astra",
    options: [{ id: "reasoningEffort", value: "medium" }],
  });
  // With nothing named, the provider's first account T3 lists.
  expect(builtInOf(undefined, listing(CODEX, codex2))?.instanceId).toBe(
    "codex"
  );
  expect(builtInOf(undefined, listing(codex2))?.instanceId).toBe(
    "codex_a1b2c3d4e5f6"
  );
});

test("a fresh install starts on his default T3 lists; what he set stays, and only what he left unset fills in", () => {
  writeJson(AGENT_CHOICES, listing(CODEX, CLAUDE));
  setSettings({ agentService: {} });
  expect(selectionOf({})).toEqual({
    instanceId: "claudeAgent",
    model: "claude-sonnet-5-6",
    options: [{ id: "effort", value: "medium" }],
  });
  // An agent's own instance with no model takes his default for it.
  expect(selectionOf({ runtime: "codex" })).toEqual({
    instanceId: "codex",
    model: "gpt-6.3-astra",
    options: [{ id: "reasoningEffort", value: "medium" }],
  });
  // His own default, model and instance defaults win.
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "codex", model: "gpt-made-up" },
      instanceDefaults: { claudeAgent: { model: "claude-made-up" } },
    },
  });
  expect(selectionOf({})).toEqual({
    instanceId: "codex",
    model: "gpt-made-up",
  });
  expect(selectionOf({ runtime: "claudeAgent" })).toEqual({
    instanceId: "claudeAgent",
    model: "claude-made-up",
  });
  // An agent's own model stands.
  expect(selectionOf({ model: "gpt-own", runtime: "codex" })).toEqual({
    instanceId: "codex",
    model: "gpt-own",
  });
  // Nothing set and nothing listed: no choice, a start is refused until he picks.
  rmSync(AGENT_CHOICES, { force: true });
  setSettings({ agentService: {} });
  expect(selectionOf({})).toBeUndefined();
});

test("price hints never invent a model, effort or cost for an unknown T3 listing", () => {
  const catalog = listing(
    OLDER_CLAUDE,
    instance("codex", "gpt-6.1-sol"),
    instance("claudeAgent", "claude-haiku-5-5"),
    instance("codex", "new-release"),
    PI
  );
  const choices = selectionChoicesOf(catalog);
  expect(choices[0]?.label).toContain("High list price");
  expect(choices[0]?.value.model).toBe("claude-opus-5-5");
  expect(choices[3]?.label).toContain("Mid list price");
  expect(choices[4]?.label).toContain("Low list price");
  expect(choices[5]?.agent.model).toBe("new-release");
  expect(choices[6]?.label).not.toContain("list price");
});

test("setup shows list prices before the first time zone is recorded", () => {
  const saved = readFileSync(ZONES, "utf8");
  try {
    rmSync(ZONES);
    expect(selectionChoicesOf(listing(CODEX))[0]?.label).toContain(
      "High list price"
    );
  } finally {
    writeWhole(ZONES, saved);
  }
});
