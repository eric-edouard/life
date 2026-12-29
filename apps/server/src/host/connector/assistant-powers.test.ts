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

    for (const tool of ownerOnly) {
      expect(classifiedExternal).not.toContain(tool.name);
      expect(tool.name in OWNER_APP_ONLY_LIMITS).toBe(true);
    }
    expect(new Set(powers.ownerAppOnlyTools)).toEqual(
      new Set(ownerOnly.map((t) => t.name))
    );

    for (const key of Object.keys(EXTERNAL_TOOL_GROUPS)) {
      expect(external.some((t) => t.name === key)).toBe(true);
    }
    for (const key of Object.keys(OWNER_APP_ONLY_LIMITS)) {
      expect(ownerOnly.some((t) => t.name === key)).toBe(true);
    }

    expect(powers.groups.map((g) => g.id)).toEqual(["read", "update", "act"]);
    expect(powers.onlyYou).toContain("Delete memories");
    expect(powers.onlyYou).toContain("turn plugins on");
    expect(powers.onlyYou).toContain("approve plugins");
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

  test("adds the plugins group with display names when enabled plugins expose tools or actions", () => {
    const powers = readAssistantPowers({
      pluginActions: [{ name: "github_open_pr", pluginId: "github" }],
      pluginNames: { github: "GitHub", weather: "Weather" },
      pluginTools: [{ name: "weather_forecast", pluginId: "weather" }],
    });

    const pluginGroup = powers.groups.find((g) => g.id === "plugins");
    expect(pluginGroup).toBeDefined();
    expect(pluginGroup?.title).toBe("Use your plugins");
    expect(pluginGroup?.detail).toBe("GitHub and Weather.");
    expect(pluginGroup?.tools).toEqual(["weather_forecast", "github_open_pr"]);
  });
});
