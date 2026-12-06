import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The phone E2E's hand-made reads (`apps/voice/fixtures/e2e/`): every ask carries `isOpen`, agreeing with its `state`
// as the server works it out (`itemStateOf`, `apps/server/src/host/life-thread.ts`: open is `needs_you` or `later`).
const FIXTURES = join(import.meta.dir, "../apps/voice/fixtures");
const E2E = join(FIXTURES, "e2e");
const SCENARIOS = join(
  import.meta.dir,
  "../apps/voice/apps/ios/LifeE2E/scenarios"
);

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

test("every fixture a scenario or an E2E read names (a read, a `then`, a `base`) is there", () => {
  const missing: string[] = [];
  for (const dir of [SCENARIOS, E2E]) {
    for (const file of new Glob("**/*.json").scanSync(dir)) {
      JSON.parse(readFileSync(join(dir, file), "utf8"), (_, v: unknown) => {
        if (
          typeof v === "string" &&
          v.endsWith(".json") &&
          !existsSync(join(FIXTURES, v))
        ) {
          missing.push(`${file}: ${v}`);
        }
        return v;
      });
    }
  }
  expect(missing).toEqual([]);
});
