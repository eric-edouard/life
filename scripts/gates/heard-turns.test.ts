import { expect, test } from "bun:test";
import { join } from "node:path";

// `heard_turns` (`voice-store.ts`) is the one read door for what was said: it leaves out what the Pendant heard of a
// call the computer recorded. Outside the voice source, only the hearing of the Pendant's own press and marked wake
// reads the stored rows.
const STORED = [
  "host/watcher/hear-press.ts",
  "host/watcher/marked-wake-ends.ts",
];

test("no reader outside the voice source reads stored turns past heard_turns", async () => {
  const src = join(import.meta.dir, "../../apps/server/src");
  const found: string[] = [];
  for await (const file of new Bun.Glob("**/*.ts").scan(src)) {
    const path = file.replaceAll("\\", "/");
    if (path.startsWith("sources/voice-server/") || path.endsWith(".test.ts")) {
      continue;
    }
    const text = await Bun.file(join(src, file)).text();
    if (/\b(?:from|join) turns\b|\bstoredTurnsBetween\b/.test(text)) {
      found.push(path);
    }
  }
  expect(found.toSorted()).toEqual(STORED);
});
