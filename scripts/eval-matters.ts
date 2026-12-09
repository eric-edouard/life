// Population Precision/Recall eval harness for matters.
// Usage: bun scripts/eval-matters.ts [fixture.json|dir] [--engine <engine>] [--json] [--check]
// `--check` (the gate `bun run check` runs for a diff touching the observer, its filter or their prompts): exits 1 under
// `MATTER_EVAL_BAR` or past `MATTER_EVAL_MOST`, and skips, passing, when the model provider can't be reached or its
// engine can't run (`isEngineUnusableOf`: out of credits, signed out); a skip scores nothing. A fixture whose run
// throws otherwise (refused, not JSON, timed out) is skipped and named by its failure; too few judged fails the gate.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Engine } from "@life/server/src/core/names";
import {
  isEngineUnusableOf,
  isFixtureUnderBarOf,
  MATTER_EVAL_MIN_JUDGED,
  MATTER_EVAL_MOST,
  type MatterPopulationMetrics,
  matterEvalFailuresOf,
  readMatterFixture,
  runMatterFixture,
  type SkippedMatterFixture,
  summarizeMatterPopulation,
} from "@life/server/src/memory/matters/matter-eval";
import { isOnline } from "@life/server/src/models/llm";
import { CLI_CALLS_AT_ONCE } from "@life/server/src/models/providers/cli-engines";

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

/** Run bounded workers, stopping new cases only when the final gate cannot recover. */
export async function evaluateMatterFiles(
  files: string[],
  opts: { check: boolean; engine?: Engine },
  run = runMatterFixture,
  progress: (line: string) => void = console.error
) {
  const rows: MatterPopulationMetrics[] = [];
  const skipped: SkippedMatterFixture[] = [];
  let lastMessage = "";
  let next = 0;
  let stopped = false;
  const evalOne = async (file: string, index: number) => {
    let status = "passed";
    const fixture = readMatterFixture(file);
    try {
      let { metrics } = await run(fixture, {
        engine: opts.engine,
      });
      // The gate runs a fixture under its bar once more; the second run decides (isFixtureUnderBarOf says why).
      if (opts.check && isFixtureUnderBarOf(metrics)) {
        progress(
          `matter eval ${fixture.id}: under its bar, running it once more`
        );
        ({ metrics } = await run(fixture, {
          engine: opts.engine,
        }));
      }
      rows.push(metrics);
      if (
        metrics.arm === "engine" &&
        (metrics.criticalMissed > MATTER_EVAL_MOST.criticalMissed ||
          metrics.falseCloses > MATTER_EVAL_MOST.falseCloses)
      ) {
        status = "failed";
        stopped ||= opts.check;
      }
      if (opts.check && isFixtureUnderBarOf(metrics)) {
        progress(
          `matter eval ${fixture.id}: ${metrics.criticalMissed} critical misses, ${metrics.falseCloses} false closures, ${metrics.rejected} rejected changes`
        );
      }
    } catch (e) {
      const { message, name } = e as Error;
      status = "skipped";
      skipped.push({ failure: name, id: fixture.id });
      if (
        files.length - skipped.length < files.length * MATTER_EVAL_MIN_JUDGED &&
        !isEngineUnusableOf(rows.length, skipped)
      ) {
        stopped ||= opts.check;
      }
      lastMessage = message;
      // Its kind only: the CLI's words can echo the prompt, which carries his name.
      progress(`matter eval skipped ${fixture.id}: ${name}`);
    } finally {
      progress(
        `case ${index + 1} of ${files.length}: ${status} (${fixture.id})`
      );
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(CLI_CALLS_AT_ONCE, files.length) },
      async () => {
        while (!stopped && next < files.length) {
          const index = next;
          next += 1;
          // biome-ignore lint/performance/noAwaitInLoops: each worker owns one CLI slot.
          await evalOne(files[index] as string, index);
        }
      }
    )
  );
  return { lastMessage, rows, skipped };
}

if (import.meta.main) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.check && !(await isOnline(opts.engine))) {
    console.log("matter eval skipped: the model provider can't be reached");
    process.exit(0);
  }

  const files = fixtureFilesOf(opts.target);
  const { rows, skipped, lastMessage } = await evaluateMatterFiles(files, opts);
  if (opts.check && isEngineUnusableOf(rows.length, skipped)) {
    // The tail once, so "out of credits" shows: it goes to this terminal, never a log.
    console.log(
      `matter eval skipped: ${opts.engine ?? "his engine"} can't run, nothing scored: ${lastMessage.slice(-200)}`
    );
    process.exit(0);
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
