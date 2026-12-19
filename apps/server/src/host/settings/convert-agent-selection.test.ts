import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Settings } from "../../core/settings";
import {
  agentSelectionSettingsOf,
  convertAgentSelectionSettings,
} from "./convert-agent-selection";

// Made-up models; the shape is what an installation from before T3 selections holds.
const old = {
  agentService: {
    defaultRuntime: "codex",
    off: true,
    roleRuntimes: { main: "claude", siri: "codex" },
    runtimes: {
      claude: { model: "made-up-claude" },
      codex: { effort: "medium", model: "made-up-codex" },
      pi: { effort: "high" },
    },
  },
};

test("runtime settings become T3 selections, losslessly: default, roles, each runtime's model and effort; a retired role is dropped", () => {
  const { next, unconverted } = agentSelectionSettingsOf(old);
  expect(next).toStrictEqual({
    agentService: {
      defaultSelection: {
        instanceId: "codex",
        model: "made-up-codex",
        options: [{ id: "reasoningEffort", value: "medium" }],
      },
      instanceDefaults: {
        claudeAgent: { model: "made-up-claude" },
        codex: {
          model: "made-up-codex",
          options: [{ id: "reasoningEffort", value: "medium" }],
        },
        pi: { options: [{ id: "thinking", value: "high" }] },
      },
      off: true,
      roleSelections: {
        main: { instanceId: "claudeAgent", model: "made-up-claude" },
      },
    },
  });
  expect(unconverted).toEqual([]);
  expect(agentSelectionSettingsOf(next).next).toBe(next);
});

test("settings already converted lose a retired role's selection and keep the rest", () => {
  const main = { instanceId: "claudeAgent", model: "made-up-claude" };
  const { next } = agentSelectionSettingsOf({
    agentService: {
      roleSelections: { main, siri: { instanceId: "codex" } },
    },
  });
  expect(next).toStrictEqual({ agentService: { roleSelections: { main } } });
  expect(
    agentSelectionSettingsOf({
      agentService: { roleSelections: { siri: { instanceId: "codex" } } },
    }).next
  ).toStrictEqual({ agentService: {} });
});

test("a value with no exact T3 equivalent is never guessed: left out, with its reason; a runtime with no model keeps its instance on its default model", () => {
  const { next, unconverted } = agentSelectionSettingsOf({
    agentService: {
      defaultRuntime: "pi",
      roleRuntimes: { main: "elsewhere" },
      runtimes: { elsewhere: { model: "made-up" }, pi: { effort: "high" } },
    },
  });
  expect(next.agentService).toStrictEqual({
    defaultSelection: {
      instanceId: "pi",
      options: [{ id: "thinking", value: "high" }],
    },
    instanceDefaults: { pi: { options: [{ id: "thinking", value: "high" }] } },
  });
  expect(
    Settings.parse(next).agentService?.defaultSelection?.model
  ).toBeUndefined();
  expect(unconverted).toEqual([
    "runtimes.elsewhere: T3 has no instance for elsewhere",
    "roleRuntimes.main elsewhere: T3 has no instance for it",
  ]);
});

test("the file is converted once, whole, beside a dated copy", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-convert-selection-"));
  const path = join(dir, "settings.json");
  writeFileSync(path, JSON.stringify(old));
  expect(convertAgentSelectionSettings(path)).toEqual([]);
  expect(convertAgentSelectionSettings(path)).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf8")).agentService).toMatchObject({
    defaultSelection: { instanceId: "codex" },
    instanceDefaults: { claudeAgent: { model: "made-up-claude" } },
  });
  expect(
    readdirSync(dir).filter((f) =>
      f.startsWith("settings.json.before-agent-selection-")
    )
  ).toHaveLength(1);
});
