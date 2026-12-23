import { expect, test } from "bun:test";
import { join } from "node:path";

// `heard_turns` (`voice-store.ts`) is the one read door for what was said: it leaves out what the Pendant heard of a
// call the computer recorded. SQL on the voice tables stays in `voice-server/` (`voice-store-db.ts`); outside it, only the
// hearing of the Pendant's own press and marked wake reads a conversation's turns as stored.
const STORED = [
  "host/watcher/hear-press.ts",
  "host/watcher/marked-wake-ends.ts",
];

test("no reader outside voice-server/ reads stored turns past heard_turns", async () => {
  const src = join(import.meta.dir, "../../apps/server/src");
  const found: string[] = [];
  for await (const file of new Bun.Glob("**/*.ts").scan(src)) {
    const path = file.replaceAll("\\", "/");
    if (path.startsWith("voice-server/") || path.endsWith(".test.ts")) {
      continue;
    }
    const text = await Bun.file(join(src, file)).text();
    if (text.includes("storedTurnsBetween")) {
      found.push(path);
    }
  }
  expect(found.toSorted()).toEqual(STORED);
});
