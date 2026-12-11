// Shrinks stale gate baselines strictly downward (never raises a count or adds a key).
// Usage: bun scripts/gates/shrink-baselines.ts [biome|fallow|dupes|sg|swiftlint ...]

import { gitOut } from "@life/server/src/core/git";
import { parseScriptArgs } from "../shared/script-cli";
import { isSwiftFile } from "./check-scope";

const DEFAULT_TS: readonly string[] = ["biome", "fallow", "dupes"];
const SWIFT_GATES: readonly string[] = ["sg", "swiftlint"];

const { positionals: requested } = parseScriptArgs({
  allowPositionals: true,
  usage: "Usage: bun scripts/gates/shrink-baselines.ts [<gate> ...]",
});
const base: string = gitOut(".", ["merge-base", "origin/main", "HEAD"]);
const changed: string[] = gitOut(".", ["diff", "--name-only", base])
  .split("\n")
  .filter(Boolean);
const gates: readonly string[] =
  requested.length > 0
    ? requested
    : [
        ...DEFAULT_TS,
        ...(changed.some((file: string): boolean => isSwiftFile(file))
          ? SWIFT_GATES
          : []),
      ];

const env: Record<string, string | undefined> = Object.fromEntries([
  ...Object.entries(Bun.env),
  ["SHRINK_BASELINES", "1"],
]);

const codes: number[] = await Promise.all(
  gates.map((gate: string): Promise<number> => {
    const proc = Bun.spawn(["bun", "run", `check:${gate}`], {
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
