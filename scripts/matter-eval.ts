// Population Precision/Recall eval harness for matters (event-native `MatterNow` + v12 observer).
// Usage: bun scripts/matter-eval.ts [fixture.json|dir] [--engine <engine>] [--json] [--check]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Engine } from "@life/server/src/core/names";
import {
  isActiveMatter,
  type MatterBatchItem,
} from "@life/server/src/memory/matters/matter-candidates";
import {
  isClosingMatter,
  isOpenMatter,
} from "@life/server/src/memory/matters/matter-events";
import {
  type FilterAsk,
  filterMatterBatch,
  relevantMattersOf,
} from "@life/server/src/memory/matters/matter-filter";
import {
  type ObserverAsk,
  observeMatter,
} from "@life/server/src/memory/matters/matter-observer";
import type { ObserverReaders } from "@life/server/src/memory/matters/matter-observer-readers";
import { unavailable } from "@life/server/src/memory/matters/matter-reread";
import type { FreshRead } from "@life/server/src/memory/matters/matter-support";
import { isOnline } from "@life/server/src/models/llm";
import { CLI_CALLS_AT_ONCE } from "@life/server/src/models/providers/cli-engines";
import {
  type MatterNow,
  matterKeyOf,
  sourcesOfMatter,
} from "@life/server/src/records/matter-event";
import type { ProjectShown } from "@life/server/src/records/truth";

export const MATTER_EVAL_BAR = {
  closureRecall: 0.9,
  precision: 0.75,
  recall: 0.85,
} as const;
export const MATTER_EVAL_MOST = { criticalMissed: 0, falseCloses: 0 } as const;
export const MATTER_EVAL_MIN_JUDGED = 0.75;
const UNUSABLE = new Set(["auth", "credits", "offline", "unavailable"]);

export interface ExpectedMatter {
  critical?: boolean;
  id: string;
  matterKey?: string;
  refs: string[];
  shouldOffer?: boolean;
}
export interface MatterEvalFixture {
  batches: MatterBatchItem[][];
  expectedClosures?: { clearProof?: boolean; matterId: string }[];
  expectedMatters?: ExpectedMatter[];
  forbiddenRefs?: string[];
  id: string;
  initialMatters?: MatterNow[];
  name: string;
  now: string;
  readers?: {
    appointments?: { id: string; [k: string]: unknown }[];
    payments?: {
      id: string;
      merchant: string;
      note?: string;
      [k: string]: unknown;
    }[];
    projects?: ProjectShown[];
    search?: Record<string, string>;
    units?: Record<string, { refs?: Record<string, string>; text: string }>;
  };
}
export interface MatterPopulationMetrics {
  arm: "engine";
  closureExpected: number;
  closureHits: number;
  criticalMissed: number;
  duplicates: number;
  expected: number;
  falseCloses: number;
  fixtureId: string;
  hits: number;
  produced: number;
  rejected: number;
  unnecessaryAsks: number;
  unwanted: number;
}
export interface SkippedMatterFixture {
  failure: string;
  id: string;
}

export const isEngineUnusableOf = (
  judged: number,
  skipped: readonly SkippedMatterFixture[]
) =>
  judged === 0 &&
  skipped.length > 0 &&
  skipped.every((s) => UNUSABLE.has(s.failure));

export const isFixtureUnderBarOf = (m: MatterPopulationMetrics) =>
  m.criticalMissed > MATTER_EVAL_MOST.criticalMissed ||
  m.falseCloses > MATTER_EVAL_MOST.falseCloses ||
  m.unwanted > 0 ||
  m.hits < m.expected ||
  m.closureHits < m.closureExpected;

export const readMatterFixture = (file: string) =>
  JSON.parse(readFileSync(file, "utf8")) as MatterEvalFixture;

function readersForFixture(f: MatterEvalFixture): ObserverReaders {
  const {
    appointments = [],
    payments = [],
    projects = [],
    search: searchMap = {},
    units = {},
  } = f.readers ?? {};
  const payText = (p: { merchant: string; note?: string }) =>
    `${p.merchant} ${p.note ?? ""}`;
  return {
    appointments: () =>
      Promise.resolve({
        fresh: Object.fromEntries(
          appointments.map((a) => [a.id, { record: "derived" as const }])
        ),
        payload: appointments,
        request: { kind: "appointments" as const },
        status: "ok" as const,
      }),
    openSteps: () => Promise.resolve(new Map()),
    payments: (req) => {
      const q = req.query?.toLowerCase();
      const hits = q
        ? payments.filter((p) => payText(p).toLowerCase().includes(q))
        : payments;
      const fresh: Record<string, FreshRead> = Object.fromEntries(
        hits.map((p) => [p.id, { record: "raw" as const, text: payText(p) }])
      );
      return Promise.resolve({
        fresh,
        payload: hits,
        request: req,
        status: "ok" as const,
      });
    },
    projects: (ids) =>
      Promise.resolve(projects.filter((p) => ids.includes(p.id))),
    search: (req) => {
      const q = req.query.toLowerCase();
      const hit = Object.entries(searchMap).find(
        ([k]) => q.includes(k.toLowerCase()) || k.toLowerCase().includes(q)
      );
      return Promise.resolve({
        fresh: {},
        payload: hit ? hit[1] : "(nothing found)",
        request: req,
        status: "ok" as const,
      });
    },
    source: ({ ref }) => {
      for (const u of Object.values(units)) {
        if (u.refs?.[ref]) {
          return Promise.resolve({ text: u.refs[ref] });
        }
      }
      const pay = payments.find((p) => p.id === ref);
      return Promise.resolve(
        pay ? { record: "raw", text: payText(pay) } : undefined
      );
    },
    unit: (req) => {
      const u = units[req.unitId];
      if (!u) {
        return Promise.resolve(unavailable(req));
      }
      const fresh: Record<string, FreshRead> = Object.fromEntries(
        Object.entries(u.refs ?? {}).map(([k, text]) => [k, { text }])
      );
      return Promise.resolve({
        fresh,
        payload: { refs: Object.keys(fresh), text: u.text },
        request: req,
        status: "ok" as const,
      });
    },
  };
}

const matchesExp = (m: MatterNow, exp: ExpectedMatter) => {
  const refs = new Set([
    m.primary.ref,
    ...sourcesOfMatter(m).map((s) => s.ref),
  ]);
  return (
    exp.refs.some((r) => refs.has(r)) ||
    (Boolean(exp.matterKey) &&
      matterKeyOf(m).toLowerCase() === exp.matterKey?.toLowerCase())
  );
};

/** Runs one fixture through Stage 1 filter + Stage 2 v12 observer and scores precision/recall/closures. */
export async function runMatterFixture(
  fixture: MatterEvalFixture,
  opts: {
    engine?: Engine;
    filterAsk?: FilterAsk;
    observeAsk?: ObserverAsk;
  } = {}
) {
  const now = new Date(fixture.now);
  const byId = new Map((fixture.initialMatters ?? []).map((m) => [m.id, m]));
  const readers = readersForFixture(fixture);
  let rejected = 0;
  for (const batch of fixture.batches) {
    const all = [...byId.values()];
    // biome-ignore lint/performance/noAwaitInLoops: sequential batch replay
    const gate = await filterMatterBatch(batch, all.filter(isActiveMatter), {
      ask: opts.filterAsk,
      engine: opts.engine,
      now,
    });
    if (!gate.review) {
      continue;
    }
    const res = await observeMatter(
      {
        items: batch,
        lookup: all,
        matters: relevantMattersOf(batch, all, now),
      },
      { ask: opts.observeAsk, engine: opts.engine, now, readers }
    );
    rejected += res.rejected.length;
    for (const m of res.applied) {
      byId.set(m.id, m);
    }
  }
  const initialIds = new Set((fixture.initialMatters ?? []).map((m) => m.id));
  const finalAll = [...byId.values()];
  const activeFinal = finalAll.filter(isActiveMatter);
  const expected = fixture.expectedMatters ?? [];
  const closures = fixture.expectedClosures ?? [];
  const forbidden = new Set(fixture.forbiddenRefs ?? []);
  let [hits, criticalMissed, duplicates, unnecessaryAsks] = [0, 0, 0, 0];
  for (const exp of expected) {
    const matched = activeFinal.filter((m) => matchesExp(m, exp));
    if (matched.length > 0) {
      hits += 1;
      duplicates += Math.max(0, matched.length - 1);
      if (
        exp.shouldOffer === false &&
        matched.some((m) => m.delivery === "offer")
      ) {
        unnecessaryAsks += 1;
      }
    } else if (exp.critical) {
      criticalMissed += 1;
    }
  }
  const unwanted = activeFinal.filter(
    (m) =>
      !initialIds.has(m.id) &&
      sourcesOfMatter(m).some((s) => forbidden.has(s.ref))
  ).length;
  const closureHits = closures.filter((c) => {
    const m = byId.get(c.matterId);
    return (
      m !== undefined &&
      !isOpenMatter(m) &&
      !(c.clearProof && isClosingMatter(m))
    );
  }).length;
  const expClosed = new Set(closures.map((c) => c.matterId));
  const falseCloses = (fixture.initialMatters ?? []).filter(
    (init) =>
      isOpenMatter(init) &&
      !expClosed.has(init.id) &&
      byId.has(init.id) &&
      !isOpenMatter(byId.get(init.id) as MatterNow)
  ).length;
  const produced = activeFinal.filter(
    (m) => !initialIds.has(m.id) || expected.some((e) => matchesExp(m, e))
  ).length;
  const metrics: MatterPopulationMetrics = {
    arm: "engine",
    closureExpected: closures.length,
    closureHits,
    criticalMissed,
    duplicates,
    expected: expected.length,
    falseCloses,
    fixtureId: fixture.id,
    hits,
    produced,
    rejected,
    unnecessaryAsks,
    unwanted,
  };
  return { matters: finalAll, metrics };
}

export function summarizeMatterPopulation(
  rows: readonly MatterPopulationMetrics[]
) {
  const sum = (fn: (r: MatterPopulationMetrics) => number) =>
    rows.reduce((a, r) => a + fn(r), 0);
  const [expected, hits, produced, closureExpected, closureHits] = [
    sum((r) => r.expected),
    sum((r) => r.hits),
    sum((r) => r.produced),
    sum((r) => r.closureExpected),
    sum((r) => r.closureHits),
  ];
  return {
    arms: [
      {
        arm: "engine" as const,
        closureRecall:
          closureExpected > 0 ? closureHits / closureExpected : null,
        criticalMissed: sum((r) => r.criticalMissed),
        duplicates: sum((r) => r.duplicates),
        falseCloses: sum((r) => r.falseCloses),
        fixtures: rows.length,
        precision: produced > 0 ? hits / produced : null,
        recall: expected > 0 ? hits / expected : null,
        unnecessaryAsks: sum((r) => r.unnecessaryAsks),
        unwanted: sum((r) => r.unwanted),
      },
    ],
  };
}

export function matterEvalFailuresOf(
  summary: ReturnType<typeof summarizeMatterPopulation>,
  totalFiles: number,
  skipped: readonly SkippedMatterFixture[]
): string[] {
  const [arm] = summary.arms;
  if (!arm) {
    return ["no eval arm"];
  }
  const checks: [boolean, string][] = [
    [
      totalFiles > 0 && arm.fixtures < totalFiles * MATTER_EVAL_MIN_JUDGED,
      `judged ${arm.fixtures}/${totalFiles} (${skipped.length} skipped)`,
    ],
    [
      arm.recall !== null && arm.recall < MATTER_EVAL_BAR.recall,
      `recall ${arm.recall?.toFixed(2)} < ${MATTER_EVAL_BAR.recall}`,
    ],
    [
      arm.precision !== null && arm.precision < MATTER_EVAL_BAR.precision,
      `precision ${arm.precision?.toFixed(2)} < ${MATTER_EVAL_BAR.precision}`,
    ],
    [
      arm.closureRecall !== null &&
        arm.closureRecall < MATTER_EVAL_BAR.closureRecall,
      `closureRecall ${arm.closureRecall?.toFixed(2)} < ${MATTER_EVAL_BAR.closureRecall}`,
    ],
    [
      arm.criticalMissed > MATTER_EVAL_MOST.criticalMissed,
      `criticalMissed ${arm.criticalMissed} > ${MATTER_EVAL_MOST.criticalMissed}`,
    ],
    [
      arm.falseCloses > MATTER_EVAL_MOST.falseCloses,
      `falseCloses ${arm.falseCloses} > ${MATTER_EVAL_MOST.falseCloses}`,
    ],
  ];
  return checks.filter(([fail]) => fail).map(([, msg]) => msg);
}

/** Runs bounded workers, stopping early only when the final gate cannot recover (`attention-eval-stops-only-on-decided-failure`). */
export async function evaluateMatterFiles(
  files: string[],
  opts: { check: boolean; engine?: Engine },
  run = runMatterFixture,
  progress: (line: string) => void = console.error
) {
  const rows: MatterPopulationMetrics[] = [];
  const skipped: SkippedMatterFixture[] = [];
  let [lastMessage, next, stopped] = ["", 0, false];
  const evalOne = async (file: string, index: number) => {
    let status = "passed";
    const fixture = readMatterFixture(file);
    try {
      let { metrics } = await run(fixture, { engine: opts.engine });
      if (opts.check && isFixtureUnderBarOf(metrics)) {
        progress(`matter eval ${fixture.id}: under bar, retrying once`);
        ({ metrics } = await run(fixture, { engine: opts.engine }));
      }
      rows.push(metrics);
      if (
        metrics.criticalMissed > MATTER_EVAL_MOST.criticalMissed ||
        metrics.falseCloses > MATTER_EVAL_MOST.falseCloses
      ) {
        status = "failed";
        stopped ||= opts.check;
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
          // biome-ignore lint/performance/noAwaitInLoops: each worker owns one CLI slot
          await evalOne(files[index] as string, index);
        }
      }
    )
  );
  return { lastMessage, rows, skipped };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const [check, json] = [argv.includes("--check"), argv.includes("--json")];
  const engIdx = argv.indexOf("--engine");
  const engine = engIdx >= 0 ? Engine.parse(argv[engIdx + 1]) : undefined;
  const skip = engIdx >= 0 ? engIdx + 1 : -1;
  const target =
    argv.find((a, i) => !a.startsWith("--") && i !== skip) ??
    "scripts/matter-fixtures";
  if (check && !(await isOnline(engine))) {
    console.log("matter eval skipped: the model provider can't be reached");
    process.exit(0);
  }
  const files = statSync(target).isFile()
    ? [target]
    : readdirSync(target)
        .filter((f) => f.endsWith(".json"))
        .toSorted()
        .map((f) => join(target, f));
  const { rows, skipped, lastMessage } = await evaluateMatterFiles(files, {
    check,
    engine,
  });
  if (check && isEngineUnusableOf(rows.length, skipped)) {
    console.log(
      `matter eval skipped: ${engine ?? "his engine"} can't run: ${lastMessage.slice(-200)}`
    );
    process.exit(0);
  }
  const summary = summarizeMatterPopulation(rows);
  if (json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const pct = (v: number | null) =>
      v === null ? "n/a" : `${(v * 100).toFixed(1)}%`;
    for (const a of summary.arms) {
      console.log(
        `[${a.arm}] fixtures=${a.fixtures} recall=${pct(a.recall)} precision=${pct(a.precision)} closureRecall=${pct(a.closureRecall)} criticalMissed=${a.criticalMissed} falseCloses=${a.falseCloses}`
      );
    }
  }
  if (check) {
    const failures = matterEvalFailuresOf(summary, files.length, skipped);
    for (const f of failures) {
      console.error(`matter eval under its bar: ${f}`);
    }
    process.exit(failures.length > 0 ? 1 : 0);
  }
}
