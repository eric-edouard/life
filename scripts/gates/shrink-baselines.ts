// Shrinks stale gate baselines strictly downward (never raises a count or adds a key).
// Usage: bun scripts/gates/shrink-baselines.ts [--patch] [lint|fallow|dupes|sg|swiftlint ...]
// lint prunes `scripts/gates/lint-suppressions/*.json` in place; --patch covers fallow and dupes.

import { readFile } from "node:fs/promises";

import { gitOut } from "@life/server/src/core/git";
import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import { isSwiftFile } from "./check-scope";
import { findingCountsOf, shrinkBaselineOf } from "./findings-baseline";
import {
  readDupeFindings,
  readFallowFindings,
  TS_BASELINES,
} from "./ts-static";

const PATCHABLE: readonly string[] = ["fallow", "dupes"];
const DEFAULT_TS: readonly string[] = ["lint", ...PATCHABLE];
const SWIFT_GATES: readonly string[] = ["sg", "swiftlint"];
const BaselineSchema = z.record(z.string(), z.int().nonnegative());

const diffBaselinePatch = async (
  file: string,
  actual: Record<string, number>
): Promise<string> => {
  const inventory = BaselineSchema.parse(
    JSON.parse(await readFile(file, "utf8"))
  );
  const { next, shrunk } = shrinkBaselineOf(inventory, actual);
  if (shrunk === 0) {
    return "";
  }
  const patch = execSyncResult(
    ["diff", "-u", "-L", `a/${file}`, "-L", `b/${file}`, file, "-"],
    { stdin: `${JSON.stringify(next, undefined, 2)}\n` }
  );
  if (patch.code !== 1 || !patch.stdout) {
    throw new Error(patch.stderr || `Could not generate patch for ${file}`);
  }
  return patch.stdout;
};

const patchForGate = async (gate: string): Promise<string> => {
  if (gate === "fallow") {
    const findings = readFallowFindings();
    const isPolicy = (f: { key: string }): boolean =>
      f.key.includes(":policy_violations:");
    const [mainPatch, policyPatch] = await Promise.all([
      diffBaselinePatch(
        TS_BASELINES.fallow,
        findingCountsOf(findings.filter((f) => !isPolicy(f)))
      ),
      diffBaselinePatch(
        TS_BASELINES.fallowPolicy,
        findingCountsOf(findings.filter(isPolicy))
      ),
    ]);
    return `${mainPatch}${policyPatch}`;
  }
  if (gate === "dupes") {
    return await diffBaselinePatch(
      TS_BASELINES.dupes,
      findingCountsOf(readDupeFindings())
    );
  }
  throw new Error(`--patch supports fallow, dupes (got ${gate})`);
};

const { positionals: requested, values } = parseScriptArgs({
  allowPositionals: true,
  options: { patch: { type: "boolean" } },
  usage: "Usage: bun scripts/gates/shrink-baselines.ts [--patch] [gate ...]",
});
const isPatchMode = Boolean(values.patch);
const base: string = gitOut(".", ["merge-base", "origin/main", "HEAD"]);
const changed: string[] = gitOut(".", ["diff", "--name-only", base])
  .split("\n")
  .filter(Boolean);
let gates: readonly string[] = requested;
if (gates.length === 0) {
  gates =
    !isPatchMode && changed.some((file: string): boolean => isSwiftFile(file))
      ? [...DEFAULT_TS, ...SWIFT_GATES]
      : isPatchMode
        ? PATCHABLE
        : DEFAULT_TS;
}

if (isPatchMode) {
  for (const gate of gates) {
    // Deterministic patch ordering by gate.
    process.stdout.write(await patchForGate(gate));
  }
} else {
  const env: Record<string, string | undefined> = Object.fromEntries([
    ...Object.entries(Bun.env),
    ["SHRINK_BASELINES", "1"],
  ]);

  const codes: number[] = await Promise.all(
    gates.map((gate: string): Promise<number> => {
      const command =
        gate === "lint"
          ? [
              "bun",
              "scripts/gates/ts-static.ts",
              "lint",
              "--quiet",
              "--prune-suppressions",
            ]
          : ["bun", "run", `check:${gate}`];
      const proc = Bun.spawn(command, {
        env,
        stderr: "inherit",
        stdout: "inherit",
      });
      return proc.exited;
    })
  );
  if (codes.some((code: number): boolean => code !== 0)) {
    process.exitCode = 1;
  }
}
