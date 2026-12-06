import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The phone E2E's hand-made reads (`apps/voice/fixtures/e2e/`): every ask carries `isOpen`, agreeing with its `state`
// as the server works it out (`itemStateOf`, `apps/server/src/host/life-thread.ts`: open is `needs_you` or `later`).
const E2E = join(import.meta.dir, "../apps/voice/fixtures/e2e");

interface Ask {
  isOpen?: unknown;
  kind?: string;
  ref?: string;
  state?: string;
}

test("every ask of the E2E reads says whether it is open, as its state says", () => {
  const wrong: string[] = [];
  for (const file of new Glob("**/*.json").scanSync(E2E)) {
    JSON.parse(readFileSync(join(E2E, file), "utf8"), (_, a: Ask | null) => {
      const isOpen = a?.state === "needs_you" || a?.state === "later";
      if (a?.kind === "ask" && a.state && a.isOpen !== isOpen) {
        wrong.push(`${file} ${a.ref}: ${a.state}, isOpen ${a.isOpen}`);
      }
      return a;
    });
  }
  expect(wrong).toEqual([]);
});
