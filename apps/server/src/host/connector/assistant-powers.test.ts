import { describe, expect, test } from "bun:test";

import { CONNECTOR_TOOLS } from "../http/mcp";
import {
  EXTERNAL_TOOL_GROUPS,
  OWNER_APP_ONLY_LIMITS,
  readAssistantPowers,
} from "./assistant-powers";

describe("readAssistantPowers", () => {
  test("classifies every connector tool in CONNECTOR_TOOLS with zero drift", () => {
    const connectorTools = CONNECTOR_TOOLS.filter((t) =>
      t.surfaces.includes("connector")
    );
    const external = connectorTools.filter((t) => !t.ownerAppOnly);
    const ownerOnly = connectorTools.filter((t) => t.ownerAppOnly);

    const powers = readAssistantPowers({
      pluginActions: [],
      pluginTools: [],
    });

    const classifiedExternal = powers.groups.flatMap((g) => g.tools);
    expect(new Set(classifiedExternal)).toEqual(
      new Set(external.map((t) => t.name))
    );
    expect(classifiedExternal).toHaveLength(external.length);

    // Every ownerAppOnly tool is excluded from assistant powers and covered in OWNER_APP_ONLY_LIMITS.
    for (const tool of ownerOnly) {
      expect(classifiedExternal).not.toContain(tool.name);
      expect(tool.name in OWNER_APP_ONLY_LIMITS).toBe(true);
    }

    // No stale keys in either map.
    for (const key of Object.keys(EXTERNAL_TOOL_GROUPS)) {
      expect(external.some((t) => t.name === key)).toBe(true);
    }
    for (const key of Object.keys(OWNER_APP_ONLY_LIMITS)) {
      expect(ownerOnly.some((t) => t.name === key)).toBe(true);
    }

    // Without plugins, only the 3 built-in groups appear.
    expect(powers.groups.map((g) => g.id)).toEqual(["read", "update", "act"]);
    expect(powers.cannotDo.some((line) => line.includes("plugins on"))).toBe(
      true
    );
  });

  test("throws when a new unclassified connector tool is added", () => {
    expect(() =>
      readAssistantPowers({
        pluginActions: [],
        pluginTools: [],
        tools: [
          ...CONNECTOR_TOOLS,
          { name: "brand_new_unclassified_tool", surfaces: ["connector"] },
        ],
      })
    ).toThrow(/Unclassified external connector tool/);

    expect(() =>
      readAssistantPowers({
        pluginActions: [],
        pluginTools: [],
        tools: [
          ...CONNECTOR_TOOLS,
          {
            name: "brand_new_owner_only_tool",
            ownerAppOnly: "phoneOrMac",
            surfaces: ["connector"],
          },
        ],
      })
    ).toThrow(/Unclassified ownerAppOnly connector tool/);
  });

  test("adds the plugins group when enabled plugins expose tools or actions", () => {
    const powers = readAssistantPowers({
      pluginActions: [{ name: "github_open_pr", pluginId: "github" }],
      pluginTools: [{ name: "linear_list_issues", pluginId: "linear" }],
    });

    const pluginGroup = powers.groups.find((g) => g.id === "plugins");
    expect(pluginGroup).toBeDefined();
    expect(pluginGroup?.tools).toEqual([
      "linear_list_issues",
      "github_open_pr",
    ]);
    expect(pluginGroup?.items[0]).toContain("github, linear");
  });

  test("reflects post-Builder-5 deletion and plugin-approval limits when enabled", () => {
    const live = readAssistantPowers({
      ownerAppOnlyDeletionsAndPlugins: false,
      pluginActions: [],
      pluginTools: [],
    });
    const postB5 = readAssistantPowers({
      ownerAppOnlyDeletionsAndPlugins: true,
      pluginActions: [],
      pluginTools: [],
    });

    expect(
      live.groups
        .find((g) => g.id === "update")
        ?.items.some((i) => i.includes("Preview and confirm memory deletions"))
    ).toBe(true);
    expect(
      postB5.groups
        .find((g) => g.id === "update")
        ?.items.some((i) =>
          i.includes("confirming a deletion requires your tap")
        )
    ).toBe(true);
    expect(
      postB5.cannotDo.some((i) =>
        i.includes("confirm memory deletions, or approve plugins")
      )
    ).toBe(true);
  });
});
