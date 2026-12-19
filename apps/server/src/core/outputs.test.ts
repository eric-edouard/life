import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import { isOn, off } from "./outputs";
import { setSettings } from "./settings";

afterEach(() => setSettings({ agentService: null }));

test("his switch turns the whole agent service on and off", () => {
  setSettings({ agentService: {} });
  expect(isOn("agentService")).toBe(true);
  setSettings({ agentService: { off: true } });
  expect(isOn("agentService")).toBe(false);
  expect(off("agentService")).toBe(
    "Run agents is off (settings: agentService)"
  );
  setSettings({ agentService: null });
  expect(isOn("agentService")).toBe(false);
});

// A raw read of the preference (`isAgentServiceOn`, `agentService?.off`) would skip `OUTPUTS`.
test("every production reader of the agent service's switch goes through `OUTPUTS`", async () => {
  const root = join(import.meta.dir, "..");
  const raw = /isAgentServiceOn|agentService\??\.off\b/u;
  const hits: string[] = [];
  for await (const f of new Bun.Glob("**/*.ts").scan(root)) {
    if (
      !f.endsWith(".test.ts") &&
      raw.test(await Bun.file(join(root, f)).text())
    ) {
      hits.push(f);
    }
  }
  // Setup writes the preference itself; only `OUTPUTS` reads it.
  expect(hits.toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
    "core/outputs.ts",
    "core/settings.ts",
  ]);
});
