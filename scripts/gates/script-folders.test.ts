import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import type { Exemption } from "./exemptions";
import { isExempt, readExemptions } from "./exemptions";

// `tooling.structure.script-folders`: every script sits in a folder named for its kind, no two share a name, a test
// sits beside its script; a root file stays only as a dated `script-folders` row (`exemptions.json`). And every
// `scripts/…` path the tools, hooks, workflows and configs name exists, so a move can't strand one.

const TEST_SUFFIX = /\.test\.ts$/;
const KINDS = [
  "bench",
  "doors",
  "e2e",
  "evals",
  "gates",
  "gen",
  "packaging",
  "release",
  "shared",
  "voice",
];

/** Each layout problem in `files` (paths under `scripts/`). Pure. */
const layoutProblemsOf = (files: string[], rows: Exemption[]) => {
  const problems: string[] = [];
  for (const file of files) {
    const [, kind = ""] = file.split("/");
    if (!(KINDS.includes(kind) || isExempt("script-folders", file, rows))) {
      problems.push(`${file}: not in a kind folder (${KINDS.join(", ")})`);
    }
  }
  const byName = new Map<string, string[]>();
  for (const file of files.filter(
    (f) => !(f.includes("/fixtures/") || f.includes("-fixtures/"))
  )) {
    byName.set(basename(file), [...(byName.get(basename(file)) ?? []), file]);
  }
  for (const [name, all] of byName) {
    if (all.length > 1) {
      problems.push(`${name}: shared by ${all.join(", ")}`);
    }
  }
  for (const file of files.filter((f) => f.endsWith(".test.ts"))) {
    const script = basename(file).replace(TEST_SUFFIX, ".ts");
    const elsewhere = files.find(
      (f) => basename(f) === script && dirname(f) !== dirname(file)
    );
    if (elsewhere) {
      problems.push(`${file}: its script is ${elsewhere}`);
    }
  }
  return problems;
};

test("script-folders: a flat file, a shared name and a test away from its script fail", () => {
  // regression case: script-folders-flat-file-fails
  expect(layoutProblemsOf(["scripts/foo.ts"], [])).toEqual([
    "scripts/foo.ts: not in a kind folder (bench, doors, e2e, evals, gates, gen, packaging, release, shared, voice)",
  ]);
  expect(
    layoutProblemsOf(["scripts/gates/a.ts", "scripts/doors/a.ts"], [])
  ).toEqual(["a.ts: shared by scripts/gates/a.ts, scripts/doors/a.ts"]);
  expect(
    layoutProblemsOf(["scripts/gates/a.test.ts", "scripts/doors/a.ts"], [])
  ).toEqual(["scripts/gates/a.test.ts: its script is scripts/doors/a.ts"]);
  const row = {
    due: "2026-12-17",
    gate: "script-folders",
    issue: 3005,
    path: "scripts/foo.ts",
    reason: "r",
  };
  expect(layoutProblemsOf(["scripts/foo.ts"], [row])).toEqual([]);
});

test("script-folders: every script sits in its kind folder or a dated row", () => {
  const files = repoFiles(LIFE_CODE_DIR, ["scripts"], [""]).filter(
    (f) =>
      // The standalone transcription-bench workspace retains its own package layout.
      f.startsWith("scripts/") && !f.startsWith("scripts/bench/stt-bench/")
  );
  expect(layoutProblemsOf(files, readExemptions())).toEqual([]);
});

const NAMING = [
  ".github",
  "tools",
  ".githooks",
  "package.json",
  ".fallowrc.json",
  "biome.json",
];

/** The `scripts/…` paths `text` names (a shell variable's root prefix dropped; globs left out). Pure. */
const scriptPathsIn = (text: string) =>
  [
    ...text
      .replace(/\$\{?[A-Z_]+\}?\//g, " ")
      .matchAll(/(?<![\w./-])scripts\/[\w./-]*\w/g),
  ]
    .map((m) => m[0])
    .filter((p) => !p.includes("*"));

test("script-folders: every scripts/ path a tool, hook, workflow or config names exists", () => {
  expect(
    scriptPathsIn(
      'exec bun "$ROOT/scripts/merge-pr.ts" scripts/voice/x.ts apps/example/scripts/x.ts scripts/**/*.ts'
    )
  ).toEqual(["scripts/merge-pr.ts", "scripts/voice/x.ts"]);
  const files = repoFiles(LIFE_CODE_DIR, NAMING, [""]);
  // A name may be a prefix a pattern matches (`pgrep -f scripts/install-phone`): it holds when some file starts with it.
  const all = repoFiles(LIFE_CODE_DIR, ["scripts"], [""]);
  const missing = files.flatMap((file) =>
    scriptPathsIn(readFileSync(join(LIFE_CODE_DIR, file), "utf8"))
      .filter(
        (p) =>
          !(
            existsSync(join(LIFE_CODE_DIR, p)) ||
            all.some((f) => f.startsWith(p))
          )
      )
      .map((p) => `${file}: ${p}`)
  );
  expect(missing).toEqual([]);
});
