// Population Precision/Recall eval harness for the Unified Attention vertical.
// Usage: bun scripts/eval-attention.ts <fixture.json|dir> [--engine <engine>] [--json]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Engine } from "@life/server/src/core/names";
import {
  AttentionEvalFixture,
  type AttentionPopulationMetrics,
  runAttentionFixture,
  summarizeAttentionPopulation,
} from "@life/server/src/memory/attention-eval";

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

function parseEngineArg(raw: string | undefined): Engine {
  const parsed = Engine.safeParse(raw);
  if (!parsed.success) {
    console.error(
      `Invalid --engine value: ${raw ?? "(missing)"}. Expected: ${Engine.options.join(", ")}`
    );
    process.exit(1);
  }
  return parsed.data;
}

function parseArgs(argv: readonly string[]) {
  let engine: Engine | undefined;
  let json = false;
  let target: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) {
      continue;
    }
    if (arg === "--json") {
      json = true;
    } else if (arg === "--engine") {
      engine = parseEngineArg(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--")) {
      console.error(`Unknown flag: ${arg}`);
      process.exit(1);
    } else {
      target ??= arg;
    }
  }
  return { engine, json, target };
}

const fmtPct = (v: number | null) =>
  v === null ? "n/a" : `${(v * 100).toFixed(1)}%`;

if (import.meta.main) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.target) {
    console.error(
      "Usage: bun scripts/eval-attention.ts <fixture.json|dir> [--engine <engine>] [--json]"
    );
    process.exit(1);
  }

  const files = fixtureFilesOf(opts.target);
  const rows: AttentionPopulationMetrics[] = [];
  for (const file of files) {
    const fixture = AttentionEvalFixture.parse(
      JSON.parse(readFileSync(file, "utf8"))
    );
    // biome-ignore lint/performance/noAwaitInLoops: run eval fixtures sequentially to keep quota/logs readable
    const { metrics } = await runAttentionFixture(fixture, {
      engine: opts.engine,
    });
    rows.push(metrics);
  }
  const summary = summarizeAttentionPopulation(rows);
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    for (const a of summary.arms) {
      console.log(
        `[${a.arm}] fixtures=${a.fixtures} recall=${fmtPct(a.recall)} precision=${fmtPct(a.precision)} closureRecall=${fmtPct(a.closureRecall)} criticalMissed=${a.criticalMissed} falseCloses=${a.falseCloses} unnecessaryAsks=${a.unnecessaryAsks} unwanted=${a.unwanted} dupNudges=${a.duplicates}`
      );
    }
  }
}
