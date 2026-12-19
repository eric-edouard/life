// G7, canonical folds (`memory.reuse.canonical-folds`): where an observation or episode stands is decided only in
// `memory/corrections/` (`status-folds.ts`, `deletions.ts`). A reader under memory/ or personal/ composes those folds; it
// never compares a correction's kind with a status or deletion kind, nor builds `ObservationStatusInputs` by hand.
import { expect, test as it } from "bun:test";
import { readFileSync } from "node:fs";

import { repoFiles } from "@life/server/src/core/git";

const SERVER = "apps/server/src/";
const NOT_PRODUCTION = /\.test\.tsx?$|\/test-support\/|\/test-data\//;

/** Files that read a status kind for something other than a fold: each with its reason. */
const NOT_A_FOLD: Record<string, string> = {
  // The deletion door's own check that an identical `deleted` line is already written (idempotency), not a read fold.
  "apps/server/src/memory/corrections/delete-from-memory.ts":
    "deletion door idempotency",
  // An ended move is settled by an `outdated` recorded after it: an order rule over his lines, not a status fold.
  "apps/server/src/memory/matters/move-ended.ts": "order after move-ended",
};

const KIND = "(?:wrong|not-important|deleted|outdated)";
const KIND_COMPARED = new RegExp(
  `\\bkind\\s*[!=]==?\\s*"${KIND}"|"${KIND}"\\s*[!=]==?\\s*[\\w.?]*\\bkind\\b`
);
const HAND_BUILT_INPUTS = [
  /ObservationStatusInputs\s*=\s*\{/,
  /:\s*ObservationStatusInputs\s*=>\s*\(\s*\{/,
  /\{[^{}]*\bretired\b[^{}]*\bstanding\b[^{}]*\}/,
  /\{[^{}]*\bstanding\b[^{}]*\bretired\b[^{}]*\}/,
];

/** The problems in one file's text: a status kind compared, or status inputs built by hand. Pure. */
const foldCopiesOf = (file: string, text: string) => [
  ...(KIND_COMPARED.test(text) ? [`${file} compares a status kind`] : []),
  ...(HAND_BUILT_INPUTS.some((r) => r.test(text))
    ? [`${file} builds ObservationStatusInputs by hand`]
    : []),
];

it("memory/ and personal/ compose the canonical folds: no status kind compared, no status inputs built by hand", () => {
  const files = repoFiles(
    ".",
    [`${SERVER}memory`, `${SERVER}personal`],
    [".ts"]
  ).filter(
    (f) =>
      !(
        NOT_PRODUCTION.test(f) ||
        f.startsWith(`${SERVER}memory/corrections/`) ||
        f in NOT_A_FOLD
      )
  );
  expect(files.length).toBeGreaterThan(100);
  expect(
    files.flatMap((f) => foldCopiesOf(f, readFileSync(f, "utf8")))
  ).toEqual([]);
});

it("the canonical-folds gate rejects a copied kind fold and a hand-built status inputs literal", () => {
  expect(
    foldCopiesOf(
      "made-up-reader.ts",
      'const hidden = corrections.filter((c) => c.kind === "wrong");'
    )
  ).toEqual(["made-up-reader.ts compares a status kind"]);
  expect(
    foldCopiesOf(
      "made-up-reader.ts",
      "const inputs = { corrections, live, retired, standing };"
    )
  ).toEqual(["made-up-reader.ts builds ObservationStatusInputs by hand"]);
  expect(
    foldCopiesOf("made-up-reader.ts", "const s = statusInputsOf(rows);")
  ).toEqual([]);
});
