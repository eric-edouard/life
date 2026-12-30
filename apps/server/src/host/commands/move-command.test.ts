import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readMovedPlugins } from "./move-command";

test("a move's list reads the plugins here, and outlives a broken list of them", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-moved-plugins-"));
  const add = (id: string, manifest: string) => {
    mkdirSync(join(dir, id));
    writeFileSync(join(dir, id, "plugin.json"), manifest);
  };
  try {
    add(
      "weather",
      JSON.stringify({
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: "weather",
        name: "Weather",
        permissions: { secrets: ["WEATHER_KEY"] },
      })
    );
    add("broken", "not json");
    writeFileSync(join(dir, "state.json"), '{"disabled":["weather"]}');
    expect(readMovedPlugins(dir)).toEqual([
      { id: "weather", isOn: false, isStarted: false, keys: ["WEATHER_KEY"] },
    ]);
    writeFileSync(join(dir, "state.json"), "not json");
    expect(readMovedPlugins(dir)).toEqual([]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
