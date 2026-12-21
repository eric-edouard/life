// Public fast subset of the semantic suite; the main check already runs these with all gate tests.
import { execSyncResult } from "../shared/script-cli";

const tests = [
  "baselines",
  "exemptions",
  "retiring",
  "instructions-paths",
  "what-leaves",
  "ts-static",
];
const result = execSyncResult([
  "bun",
  "test",
  "--isolate",
  ...tests.map((name) => `./scripts/gates/${name}.test.ts`),
]);
if (result.code !== 0) {
  for (const line of result.stderr.split("\n").filter((entry) => entry.trim()))
    console.error(`scripts/gates/structural-check.ts:1: ${line}`);
  process.exitCode = result.code;
} else console.log(`Semantic gate fixtures passed (${tests.length} files)`);
