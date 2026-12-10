import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { LIFE_CODE_DIR } from "../../apps/server/src/core/paths";

interface InlineCaseLedger {
  active: string[];
  retired: Record<string, string>;
}

/** Fails when any tracked inline regression-case id disappears from the test tree without a retired-list entry. */
test("inline-regression-cases: every active inline case id stays named in a test unless explicitly retired", () => {
  const ledger = JSON.parse(
    readFileSync(
      join(LIFE_CODE_DIR, "scripts/gates/inline-regression-cases.json"),
      "utf8"
    )
  ) as InlineCaseLedger;
  const testTexts = [
    ...new Glob("{apps,scripts}/**/*.test.ts").scanSync(LIFE_CODE_DIR),
    // Apple client and Mac Swift cases share the same retirement ledger.
    ...new Glob("apps/voice/apps/ios/{Kit,LifeWire}/Tests/**/*.swift").scanSync(
      LIFE_CODE_DIR
    ),
    ...new Glob("apps/mac/Tests/**/*.swift").scanSync(LIFE_CODE_DIR),
    ...new Glob("apps/voice/apps/mac-quiet/Tests/**/*.swift").scanSync(
      LIFE_CODE_DIR
    ),
  ]
    .filter((f) => !(f.includes("node_modules/") || f.includes("/dist/")))
    .map((f) => readFileSync(join(LIFE_CODE_DIR, f), "utf8"));

  const missing = ledger.active.filter(
    (id) => !(id in ledger.retired || testTexts.some((t) => t.includes(id)))
  );
  const badRetired = Object.entries(ledger.retired)
    .filter(([, why]) => why.trim().length < 10)
    .map(([id]) => id);
  expect(missing).toEqual([]);
  expect(badRetired).toEqual([]);
});
