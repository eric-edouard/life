// Population Precision/Recall eval harness & shadow-vs-legacy diff CLI for the Unified Attention vertical.
// Usage:
//   bun scripts/eval-attention.ts <fixture.json|dir> [--engine <engine>] [--json]
//   LIFE_OWNER_DATA_DIR=/path/to/copy bun scripts/eval-attention.ts --shadow-diff [shadow.jsonl] [--json]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Engine } from "@life/server/src/core/names";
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
  let shadowDiff = false;
  let shadowFile: string | undefined;
  let target: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) {
      continue;
    }
    if (arg === "--json") {
      json = true;
    } else if (arg === "--shadow-diff") {
      shadowDiff = true;
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        shadowFile = next;
        i += 1;
      }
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
  return { engine, json, shadowDiff, shadowFile, target };
}

const fmtPct = (v: number | null) =>
  v === null ? "n/a" : `${(v * 100).toFixed(1)}%`;

if (import.meta.main) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.shadowDiff) {
    const file = opts.shadowFile ?? join(MEMORY, "attention-shadow.jsonl");
    const { refOf } = await readPeople();
    const shadow = readAttentionMatters(deletionsNow(), refOf, file);
    const legacy = mattersNow(readMatters()).matters;
    const diff = diffShadowMatters(shadow, legacy);
    console.log(
      opts.json
        ? JSON.stringify(diff, null, 2)
        : `shadow open=${diff.shadowOpen} (offer=${diff.shadowOffered}, private=${diff.shadowPrivate}) closed=${diff.shadowClosed} | legacy=${diff.legacyCount} matched=${diff.matched} shadowOnly=${diff.shadowOnlyOpen.length} legacyOnly=${diff.legacyOnly.length}`
    );
    process.exit(0);
  }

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
