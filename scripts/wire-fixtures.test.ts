import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

const WIRE = join(LIFE_CODE_DIR, "apps/voice/fixtures/wire/life");

// The gate runs each producer once to check contents; this check only finds fixtures with no producer (#2859, #2858).
test("wire-fixtures-have-producers: every wire/life fixture is named by a server test", () => {
  const named = new Set(
    repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".test.ts"]).flatMap(
      (file) =>
        [
          ...readFileSync(join(LIFE_CODE_DIR, file), "utf8").matchAll(
            /\bexpectWire\(\s*["']([^"']+)["']/g
          ),
        ].map((match) => `${match[1]}.json`)
    )
  );
  expect(readdirSync(WIRE).filter((file) => !named.has(file))).toEqual([]);
});
