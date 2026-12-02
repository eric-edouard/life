// Population Precision/Recall eval harness & shadow-vs-legacy diff CLI for the Unified Attention vertical.
// Usage:
//   bun scripts/eval-attention.ts <fixture.json|dir> [--engine <engine>] [--json]
//   LIFE_OWNER_DATA_DIR=/path/to/copy bun scripts/eval-attention.ts --shadow-diff [shadow.jsonl]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Engine } from "@life/server/src/core/names";
import {
  AttentionEvalFixture,
  type AttentionPopulationMetrics,
  diffShadowMatters,
  runAttentionFixture,
  summarizeAttentionPopulation,
} from "@life/server/src/memory/attention-eval";
import { readAttentionMatters } from "@life/server/src/memory/attention-store";
import { mattersNow, readMatters } from "@life/server/src/memory/matters";
import { deletionsNow, MEMORY } from "@life/server/src/memory/memory-files";
import { readPeople } from "@life/server/src/memory/who";

function fixtureFilesOf(target: string): string[] {
  const st = statSync(target);
  if (st.isFile()) {
    return [target];
  }
  return readdirSync(target)
    .filter((f) => f.endsWith(".json"))
    .toSorted()
    .map((f) => join(target, f));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const diffIdx = args.indexOf("--shadow-diff");
  if (diffIdx >= 0) {
    const shadowFile =
      args[diffIdx + 1] ?? join(MEMORY, "attention-shadow.jsonl");
    const { refOf } = await readPeople();
    const shadow = readAttentionMatters(deletionsNow(), refOf, shadowFile);
    const legacy = mattersNow(readMatters()).matters;
    console.log(JSON.stringify(diffShadowMatters(shadow, legacy), null, 2));
    process.exit(0);
  }

  const engineIdx = args.indexOf("--engine");
  const engine =
    engineIdx >= 0 ? (args[engineIdx + 1] as Engine | undefined) : undefined;
  const target = args.find((a) => !a.startsWith("--") && a !== engine);
  if (!target) {
    console.error(
      "Usage: bun scripts/eval-attention.ts <fixture.json|dir> [--engine <engine>] [--json]"
    );
    process.exit(1);
  }

  const files = fixtureFilesOf(target);
  const rows: AttentionPopulationMetrics[] = [];
  for (const file of files) {
    const fixture = AttentionEvalFixture.parse(
      JSON.parse(readFileSync(file, "utf8"))
    );
    // biome-ignore lint/performance/noAwaitInLoops: run eval fixtures sequentially to keep quota/logs readable
    const { metrics } = await runAttentionFixture(fixture, { engine });
    rows.push(metrics);
  }
  const summary = summarizeAttentionPopulation(rows);
  console.log(JSON.stringify(summary, null, 2));
}
