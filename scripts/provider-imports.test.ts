import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// H6, 10 Dec 2026: `models/` is the only door to the providers: outside it, their helpers come through
// `models/runtime-auth.ts` or `llm.ts`. `scripts/eval-matters.ts` is the matters thread's (counted exception).
const PROVIDER_IMPORT = /from "[^"]*models\/(providers\/[\w-]+|routers)"/;
const PROVIDER_IMPORT_EXCEPTIONS = ["scripts/eval-matters.ts"];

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
  expect(PROVIDER_IMPORT.test('import { x } from "../models/routers";')).toBe(
    true
  );
});
