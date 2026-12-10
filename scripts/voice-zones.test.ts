import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";

// The voice server's src root holds only wiring and shared plumbing; every stage lives in its folder.
const ROOT = [
  "app.ts",
  "change-log.ts",
  "config.ts",
  "embedded.d.ts",
  "events.ts",
  "index.ts",
  "process-state.ts",
  "services.ts",
  "single-flight.ts",
  "switches.ts",
  "testing.ts",
  "worker-urls.ts",
];

const strayRootFiles = (names: string[]) =>
  names.filter(
    (n) => n.endsWith(".ts") && !n.endsWith(".test.ts") && !ROOT.includes(n)
  );

test("the voice server's src root holds only its allowed files", () => {
  const names = readdirSync("apps/voice/apps/server/src");
  expect(strayRootFiles(names)).toEqual([]);
  expect(names.filter((n) => ROOT.includes(n)).sort()).toEqual(ROOT);
});

test("a stage file left at the root is a stray", () => {
  expect(strayRootFiles([...ROOT, "cutter.ts", "cutter.test.ts"])).toEqual([
    "cutter.ts",
  ]);
});
