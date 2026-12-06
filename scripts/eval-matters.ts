// Population Precision/Recall eval harness for matters.
// Usage: bun scripts/eval-matters.ts [fixture.json|dir] [--engine <engine>] [--json] [--check]
// `--check` (the gate `bun run check` runs for a diff touching the observer, its filter or their prompts): exits 1 under
// `MATTER_EVAL_BAR` or past `MATTER_EVAL_MOST`, and skips, passing, when the model provider can't be reached. A
// fixture the provider refuses (its run throws) is skipped and named; too few judged fails the gate.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Engine } from "@life/server/src/core/names";
import {
  type MatterPopulationMetrics,
  matterEvalFailuresOf,
  readMatterFixture,
  runMatterFixture,
  summarizeMatterPopulation,
} from "@life/server/src/memory/matters/matter-eval";
import { isOnline } from "@life/server/src/models/llm";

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
  let check = false;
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
    } else if (arg === "--check") {
      check = true;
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
  return {
    check,
    engine,
    json,
    target: target ?? "scripts/matter-fixtures",
  };
}

const fmtPct = (v: number | null) =>
  v === null ? "n/a" : `${(v * 100).toFixed(1)}%`;

if (import.meta.main) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.check && !(await isOnline(opts.engine))) {
    console.log("matter eval skipped: the model provider can't be reached");
    process.exit(0);
  }

  const files = fixtureFilesOf(opts.target);
  const rows: MatterPopulationMetrics[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    const fixture = readMatterFixture(file);
    try {
      // biome-ignore lint/performance/noAwaitInLoops: run eval fixtures sequentially to keep quota/logs readable
      const { metrics } = await runMatterFixture(fixture, {
        engine: opts.engine,
      });
      rows.push(metrics);
      if (
        opts.check &&
        (metrics.criticalMissed || metrics.falseCloses || metrics.rejected)
      ) {
        console.error(
          `matter eval ${fixture.id}: ${metrics.criticalMissed} critical misses, ${metrics.falseCloses} false closures, ${metrics.rejected} rejected changes`
        );
      }
    } catch (e) {
      skipped.push(fixture.id);
      console.error(`matter eval skipped ${fixture.id}: ${(e as Error).name}`);
    }
  }
  const summary = summarizeMatterPopulation(rows);
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    for (const a of summary.arms) {
      console.log(
        `[${a.arm}] fixtures=${a.fixtures} recall=${fmtPct(a.recall)} precision=${fmtPct(a.precision)} closureRecall=${fmtPct(a.closureRecall)} criticalMissed=${a.criticalMissed} falseCloses=${a.falseCloses} unnecessaryAsks=${a.unnecessaryAsks} unwanted=${a.unwanted} dupNudges=${a.duplicates}`
      );
    }
  }
  if (opts.check) {
    const failures = matterEvalFailuresOf(summary, files.length, skipped);
    for (const f of failures) {
      console.error(`matter eval under its bar: ${f}`);
    }
    process.exit(failures.length > 0 ? 1 : 0);
  }
}
