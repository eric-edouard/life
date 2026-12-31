import { describe, expect, test } from "bun:test";

import { PluginCard } from "../wire/plugin-card";
import { PluginCapability, PluginMemoryScope } from "./contract";
import { pluginCardOf, pluginFactsOf } from "./plugin-card-facts";

const ACCENT = ["#", "8A", "B4", "F8"].join("");

describe("plugin card", () => {
  test("a manifest that repeats itself is said once", () => {
    const rows = pluginFactsOf({
      capabilities: Array.from({ length: 10 }, () => "tools" as const),
      permissions: { memoryRead: ["people", "people"] },
    });
    expect(rows).toEqual(
      pluginFactsOf({
        capabilities: ["tools"],
        permissions: { memoryRead: ["people"] },
      })
    );
  });

  test("a tool plugin's rows, as drawn", () => {
    const card = pluginCardOf(
      {
        appearance: { accent: ACCENT, symbol: "leaf" },
        capabilities: ["tools"],
        description: "Reads your garden sensors.",
        dir: "garden",
        enabled: false,
        hasCommand: true,
        name: "Garden",
        permissions: {
          network: ["sheets.googleapis.com"],
          secrets: ["GARDEN_KEY"],
        },
      },
      "garden",
      "add"
    );
    expect(
      PluginCard.parse(card).facts.map((f) => [f.title, f.detail])
    ).toEqual([
      ["Gives Life new tools", undefined],
      ["Sends this to Google", "With your own key"],
      ["Runs on your computer", "Add only plugins you trust"],
    ]);
  });

  test("true of other plugins: a chat plugin runs nothing here, a host is named as it is, no key is no key", () => {
    expect(
      pluginFactsOf({
        capabilities: ["chat"],
        chat: { model: "m", secret: "K", url: "https://chat.example.com/v1" },
      }).map((f) => f.title)
    ).toEqual(["Adds a chat", "Sends this to chat.example.com"]);
    expect(
      pluginFactsOf({
        hasCommand: true,
        permissions: { network: ["evilgoogleapis.com"] },
      })
    ).toEqual([
      { icon: "network", title: "Connects to evilgoogleapis.com" },
      {
        detail: "Add only plugins you trust",
        icon: "computer",
        title: "Runs on your computer",
      },
    ]);
  });

  test("a plugin that declares everything still fits its card, a row for each capability", () => {
    const card = pluginCardOf(
      {
        capabilities: [...PluginCapability.options],
        chat: { model: "m", secret: "K", url: "https://chat.example.com/v1" },
        dir: "all",
        enabled: false,
        hasCommand: true,
        permissions: {
          dataDir: true,
          memoryRead: [...PluginMemoryScope.options],
          network: Array.from(
            { length: 20 },
            (_, i) => `h${i}.${"long-".repeat(20)}com`
          ),
          secrets: ["K"],
        },
      },
      "all",
      "turnOn"
    );
    expect(PluginCard.parse(card).facts.length).toBeGreaterThan(
      PluginCapability.options.length
    );
    expect(
      pluginCardOf({ dir: "x", enabled: false }, "x", "add")
    ).toBeUndefined();
  });
});
