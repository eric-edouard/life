import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// H6, 10 Dec 2026: `models/` is the only door to the providers: outside it, their helpers come through
// `models/runtime-auth.ts` or `llm.ts`.
const PROVIDER_IMPORT =
  /(?:from\s+|(?:import|require)\s*\(\s*)["'][^"']*models\/(?:providers\/[^"']+|routers(?:\.ts)?)["']/;
const PROVIDER_IMPORT_EXCEPTIONS: string[] = [];

test("nothing outside models/ imports a provider or the routers", () => {
  const leaks = repoFiles(
    LIFE_CODE_DIR,
    ["apps/server/src", "scripts"],
    [".ts"]
  )
    .filter(
      (f) =>
        !(f.startsWith("apps/server/src/models/") || f.endsWith(".test.ts")) &&
        PROVIDER_IMPORT.test(readFileSync(join(LIFE_CODE_DIR, f), "utf8"))
    )
    .toSorted();
  expect(leaks).toEqual(PROVIDER_IMPORT_EXCEPTIONS);
  for (const source of [
    "import { x } from '../models/providers/claude'",
    'await import("../models/providers/codex/codex.ts")',
    "require('../models/providers/api-routes')",
  ]) {
    expect(PROVIDER_IMPORT.test(source)).toBe(true);
  }
  expect(PROVIDER_IMPORT.test('import { x } from "../models/routers";')).toBe(
    true
  );
});
