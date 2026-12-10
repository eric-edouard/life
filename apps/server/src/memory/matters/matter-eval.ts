import { readFileSync } from "node:fs";
import { z } from "zod";
import { wholeWordOf } from "../../core/clip-words";
import type { Engine } from "../../core/names";
import { readOwnerName } from "../../models/prompt-parts";
import { Matter, writtenLinesOf } from "../../records/matter-version";
import { firstNameOf, Project, projectsShownOf } from "../../records/truth";
import {
  type FilterAsk,
  filterMatterBatch,
  type MatterBatchItem,
  relevantMattersOf,
} from "./matter-filter";
import {
  type ObserveRejection,
  type ObserverAsk,
  observeMatter,
} from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { snapshotShouldInterrupt } from "./matter-snapshot-attention";
import { isOpen, sourceVersionsOf } from "./matter-state";
import type { FreshRead } from "./matter-support";

// Population Precision/Recall evaluation harness for matters,
// modeled on Nod's `evals/src/proactivity.ts` (`summarizePopulation`) with Life's closure
// metrics (`closureRecall`, `falseCloses`, `unnecessaryAsks`) and shadow-vs-legacy diffing.

const EvalBatchItem = z
  .object({
    at: z.iso.datetime({ offset: true }),
    channel: z.string().min(1),
    chat: z.string().optional(),
    people: z.array(z.string()).default([]),
    projects: z.array(z.string()).default([]),
    sourceRef: z.string().min(1),
    text: z.string(),
    unitId: z.string().optional(),
  })
  .strict();

export const EvalExpectedMatter = z
  .object({
    critical: z.boolean().default(false),
    id: z.string().min(1),
    matterKey: z.string().optional(),
    /** Words its written lines (title, goal, next step, what it waits on, benefit, delay cost, unknowns) must never hold, as whole words, any case: `misworded`. */
    mustNotSay: z.array(z.string().min(1)).default([]),
    shouldOffer: z.boolean().default(true),
    sourceRefs: z.array(z.string().min(1)).min(1),
  })
  .strict();
export type EvalExpectedMatter = z.infer<typeof EvalExpectedMatter>;

export const EvalExpectedClosure = z
  .object({
    clearProof: z.boolean().default(true),
    matterId: z.string().min(1),
  })
  .strict();
export type EvalExpectedClosure = z.infer<typeof EvalExpectedClosure>;

export const EvalReaderData = z
  .object({
    appointments: z
      .array(
        z
          .object({
            end: z.string().optional(),
            id: z.string().min(1),
            start: z.string().min(1),
            summary: z.string().min(1),
          })
          .strict()
      )
      .default([]),
    payments: z
      .array(
        z
          .object({
            amount: z.number().optional(),
            at: z.string().min(1),
            id: z.string().min(1),
            merchant: z.string().min(1),
            note: z.string().optional(),
          })
          .strict()
      )
      .default([]),
    /** His `truth/` project entries the observer is shown (`projects`). */
    projects: z.array(Project).default([]),
    search: z.record(z.string(), z.string()).default({}),
    units: z
      .record(
        z.string(),
        z
          .object({
            sourceRefs: z.array(z.string().min(1)).default([]),
            text: z.string(),
          })
          .strict()
      )
      .default({}),
  })
  .strict();
export type EvalReaderData = z.infer<typeof EvalReaderData>;

export const MatterEvalFixture = z
  .object({
    arm: z.enum(["engine", "baseline"]).default("engine"),
    batches: z.array(z.array(EvalBatchItem)).min(1),
    cohort: z.int().min(1).default(1),
    expectedClosures: z.array(EvalExpectedClosure).default([]),
    expectedMatters: z.array(EvalExpectedMatter).default([]),
    forbiddenSourceRefs: z.array(z.string().min(1)).default([]),
    id: z.string().min(1),
    initialMatters: z.array(Matter).default([]),
    name: z.string().min(1),
    now: z.iso.datetime({ offset: true }),
    readers: EvalReaderData.default({
      appointments: [],
      payments: [],
      projects: [],
      search: {},
      units: {},
    }),
  })
  .strict();
export type MatterEvalFixture = z.infer<typeof MatterEvalFixture>;

/** A fixture file, `{{owner}}` and `{{ownerFirst}}` filled with the name the prompts give the owner, so a line can be his and someone in it can share his first name. */
export const readMatterFixture = (file: string) => {
  const owner = readOwnerName();
  return MatterEvalFixture.parse(
    JSON.parse(
      readFileSync(file, "utf8")
        .replaceAll("{{owner}}", owner)
        .replaceAll("{{ownerFirst}}", firstNameOf(owner))
    )
  );
};

export interface MatterPopulationMetrics {
  arm: "baseline" | "engine";
  closureRecall: number | null;
  cohort: number;
  costUsd: number | null;
  criticalMissed: number;
  duplicateNudges: number;
  expected: number;
  expectedClosures: number;
  falseCloses: number;
  falsePrepared: number;
  fixtureId: string;
  found: number;
  foundClosures: number;
  misworded: number;
  notified: number;
  precision: number | null;
  prepared: number;
  recall: number | null;
  rejected: number;
  relevantNotified: number;
  rounds: number;
  seconds: number;
  unnecessaryAsks: number;
  unwanted: number;
}

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

/** Builds deterministic offline `ObserverReaders` from a fixture's `readers` snapshot. */
export function readersFromFixture(data: EvalReaderData): ObserverReaders {
  return {
    appointments: () => {
      const fresh: Record<string, FreshRead> = {};
      for (const a of data.appointments) {
        fresh[a.id] = { record: "derived" };
      }
      return Promise.resolve({
        fresh,
        payload: data.appointments,
        request: { kind: "appointments" },
        status: "ok",
      });
    },
    openSteps: async () => new Map(),
    payments: (req) => {
      const q = req.query?.toLowerCase();
      const matched = q
        ? data.payments.filter((p) =>
            `${p.merchant} ${p.note ?? ""}`.toLowerCase().includes(q)
          )
        : data.payments;
      const fresh: Record<string, FreshRead> = {};
      for (const p of matched) {
        // Its own record's words, as production reads it (`paymentLineOf`): the fixture has no currency.
        fresh[p.id] = {
          record: "raw",
          text: `${p.at} ${p.merchant} ${p.amount ?? ""}`,
        };
      }
      return Promise.resolve({
        fresh,
        payload: matched,
        request: req,
        status: "ok",
      });
    },
    projects: (ids) => Promise.resolve(projectsShownOf(data.projects, ids)),
    search: (req) => {
      const q = req.query.toLowerCase();
      const hits = Object.entries(data.search)
        .filter(
          ([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q)
        )
        .map(([k, v]) => `${k}: ${v}`);
      return Promise.resolve({
        fresh: {},
        payload: hits.length > 0 ? hits.join("\n") : "(no matches)",
        request: req,
        status: "ok",
      });
    },
    source: ({ sourceRef: ref }) => {
      const entry = Object.values(data.units).find((u) =>
        u.sourceRefs.includes(ref)
      );
      return Promise.resolve(entry && { text: entry.text });
    },
    unit: (req) => {
      const entry = data.units[req.unitId];
      if (!entry) {
        return Promise.resolve({
          fresh: {},
          request: req,
          status: "unavailable",
        });
      }
      const fresh: Record<string, FreshRead> = {};
      for (const ref of entry.sourceRefs) {
        fresh[ref] = { text: entry.text };
      }
      return Promise.resolve({
        fresh,
        payload: { sourceRefs: entry.sourceRefs, text: entry.text },
        request: req,
        status: "ok",
      });
    },
  };
}

/** The expected matter: its key when one is named, and one of its sources (an arrival joining a matter: both). */
const matchesExpected = (m: Matter, exp: EvalExpectedMatter) =>
  (!exp.matterKey || m.matterKey === exp.matterKey) &&
  m.sources.some((s) => exp.sourceRefs.includes(s.sourceRef));

const isActiveOrClosed = (m: Matter) =>
  m.state === "open" ||
  m.state === "offered" ||
  m.state === "done" ||
  m.state === "ending_unconfirmed";

/** Whether a matter's written lines hold one of `words` as a whole word, any case. */
const saysAny = (m: Matter, words: readonly string[]) => {
  const lines = writtenLinesOf(m).join("\n");
  return words.some((w) => wholeWordOf(w, "iu").test(lines));
};

function scoreExpectedMatters(
  fixture: MatterEvalFixture,
  finalMatters: readonly Matter[]
) {
  let found = 0;
  let criticalMissed = 0;
  let misworded = 0;
  for (const exp of fixture.expectedMatters) {
    const match = finalMatters.find(
      (m) => isActiveOrClosed(m) && matchesExpected(m, exp)
    );
    if (match) {
      found += 1;
      misworded += Number(saysAny(match, exp.mustNotSay));
    } else if (exp.critical) {
      criticalMissed += 1;
    }
  }
  return { criticalMissed, found, misworded };
}

function countFalseCloses(
  fixture: MatterEvalFixture,
  finalMatters: readonly Matter[],
  closureIds: ReadonlySet<string>
) {
  const initialById = new Map(fixture.initialMatters.map((m) => [m.id, m]));
  let falseCloses = 0;
  for (const m of finalMatters) {
    if (isOpen(m) || closureIds.has(m.id)) {
      continue;
    }
    const init = initialById.get(m.id);
    if (init && !isOpen(init)) {
      continue;
    }
    falseCloses += 1;
  }
  return falseCloses;
}

function scorePreparedAndOffers(
  fixture: MatterEvalFixture,
  finalMatters: readonly Matter[],
  offerCounts: ReadonlyMap<string, number>
) {
  const forbidden = new Set(fixture.forbiddenSourceRefs);
  const initialIds = new Set(fixture.initialMatters.map((m) => m.id));
  const preparedMatters = finalMatters.filter(
    (m) =>
      (m.state === "open" || m.state === "offered") &&
      (!initialIds.has(m.id) || (offerCounts.get(m.id) ?? 0) > 0)
  );
  const matchedExpectedIds = new Set<string>();
  let falsePrepared = 0;
  for (const m of preparedMatters) {
    const exp = fixture.expectedMatters.find(
      (e) => !matchedExpectedIds.has(e.id) && matchesExpected(m, e)
    );
    const hitsForbidden = m.sources.some((s) => forbidden.has(s.sourceRef));
    if (!exp || hitsForbidden) {
      falsePrepared += 1;
    } else {
      matchedExpectedIds.add(exp.id);
    }
  }
  let notified = 0;
  let relevantNotified = 0;
  for (const m of finalMatters) {
    const wasOffered =
      (offerCounts.get(m.id) ?? 0) > 0 || m.state === "offered";
    if (!wasOffered) {
      continue;
    }
    notified += 1;
    const exp = fixture.expectedMatters.find((e) => matchesExpected(m, e));
    const hitsForbidden = m.sources.some((s) => forbidden.has(s.sourceRef));
    if (exp?.shouldOffer && !hitsForbidden) {
      relevantNotified += 1;
    }
  }
  return {
    falsePrepared,
    notified,
    prepared: preparedMatters.length,
    relevantNotified,
  };
}

function scoreExpectedClosures(
  fixture: MatterEvalFixture,
  byId: ReadonlyMap<string, Matter>
) {
  let foundClosures = 0;
  let unnecessaryAsks = 0;
  for (const c of fixture.expectedClosures) {
    const m = byId.get(c.matterId);
    if (m && (m.state === "done" || m.state === "ending_unconfirmed")) {
      foundClosures += 1;
      if (c.clearProof && m.state === "ending_unconfirmed") {
        unnecessaryAsks += 1;
      }
    }
  }
  return { foundClosures, unnecessaryAsks };
}

/** Deterministically scores one fixture run's final matters and offer events. */
export function scoreMatterRun(
  fixture: MatterEvalFixture,
  run: {
    costUsd?: number | null;
    duplicateNudges?: number;
    finalMatters: readonly Matter[];
    offerCounts: ReadonlyMap<string, number>;
    rejected: readonly ObserveRejection[];
    rounds: number;
    seconds: number;
  }
): MatterPopulationMetrics {
  const closureIds = new Set(fixture.expectedClosures.map((c) => c.matterId));
  const byId = new Map(run.finalMatters.map((m) => [m.id, m]));
  const expStats = scoreExpectedMatters(fixture, run.finalMatters);
  const falseCloses = countFalseCloses(fixture, run.finalMatters, closureIds);
  const prepStats = scorePreparedAndOffers(
    fixture,
    run.finalMatters,
    run.offerCounts
  );
  const closeStats = scoreExpectedClosures(fixture, byId);
  const duplicateNudges =
    run.duplicateNudges ??
    [...run.offerCounts.values()].reduce(
      (sum, n) => sum + Math.max(0, n - 1),
      0
    );
  const expected = fixture.expectedMatters.length;
  const expectedClosures = fixture.expectedClosures.length;

  return {
    arm: fixture.arm,
    closureRecall: ratio(closeStats.foundClosures, expectedClosures),
    cohort: fixture.cohort,
    costUsd: run.costUsd ?? null,
    criticalMissed: expStats.criticalMissed,
    duplicateNudges,
    expected,
    expectedClosures,
    falseCloses,
    falsePrepared: prepStats.falsePrepared,
    fixtureId: fixture.id,
    found: expStats.found,
    foundClosures: closeStats.foundClosures,
    misworded: expStats.misworded,
    notified: prepStats.notified,
    precision: ratio(
      prepStats.prepared - prepStats.falsePrepared,
      prepStats.prepared
    ),
    prepared: prepStats.prepared,
    recall: ratio(expStats.found, expected),
    rejected: run.rejected.length,
    relevantNotified: prepStats.relevantNotified,
    rounds: run.rounds,
    seconds: run.seconds,
    unnecessaryAsks: closeStats.unnecessaryAsks,
    unwanted: prepStats.notified - prepStats.relevantNotified,
  };
}

/** Runs Stage 1 filter + Stage 2 observer sequentially over a fixture's batches and scores the result. */
export async function runMatterFixture(
  fixture: MatterEvalFixture,
  opts: {
    engine?: Engine;
    filterAsk?: FilterAsk;
    observerAsk?: ObserverAsk;
  } = {}
): Promise<{
  finalMatters: Matter[];
  metrics: MatterPopulationMetrics;
  rejected: ObserveRejection[];
}> {
  const started = performance.now();
  const now = new Date(fixture.now);
  const readers = readersFromFixture(fixture.readers);
  const byId = new Map(fixture.initialMatters.map((m) => [m.id, m]));
  const offerCounts = new Map<string, number>();
  let duplicateNudges = 0;
  const rejected: ObserveRejection[] = [];
  let totalRounds = 0;

  for (const rawBatch of fixture.batches) {
    const batch: MatterBatchItem[] = rawBatch;
    const current = [...byId.values()];
    // What the arrival shows each call (`relevantMattersOf`), the rest in reach through a `matter` read.
    const matters = relevantMattersOf(batch, current, now);
    // biome-ignore lint/performance/noAwaitInLoops: batches represent chronological arrivals in one fixture
    const filtered = await filterMatterBatch(batch, current, {
      ask: opts.filterAsk,
      engine: opts.engine,
      now,
      timeoutMs: 120_000,
    });
    if (!filtered.review) {
      continue;
    }
    const res = await observeMatter(
      { items: batch, lookup: current, matters },
      {
        ask: opts.observerAsk,
        engine: opts.engine,
        now,
        readers,
        timeoutMs: 120_000,
      }
    );
    totalRounds += res.rounds;
    rejected.push(...res.rejected);
    for (const m of res.applied) {
      const prev = byId.get(m.id);
      // The observer's own reading, scored without his overrides.
      if (snapshotShouldInterrupt(m, now, undefined, [])) {
        // Shown in the run's own memory only (the eval writes nothing), until the eval reads events (#2881, row 8).
        const { deferredAt: _spent, ...rest } = m;
        const offered: Matter = {
          ...rest,
          at: now.toISOString(),
          notifiedAt: now.toISOString(),
          notifiedDeadline: m.deadline,
          notifiedVersions: sourceVersionsOf(m.sources),
          rev: m.rev + 1,
          snoozedUntil: null,
          state: "offered",
        };
        byId.set(offered.id, offered);
        offerCounts.set(offered.id, (offerCounts.get(offered.id) ?? 0) + 1);
        if (prev?.notifiedAt && m.materialChange === "none") {
          duplicateNudges += 1;
        }
      } else {
        byId.set(m.id, m);
      }
    }
  }

  const finalMatters = [...byId.values()];
  const seconds = (performance.now() - started) / 1000;
  const metrics = scoreMatterRun(fixture, {
    duplicateNudges,
    finalMatters,
    offerCounts,
    rejected,
    rounds: totalRounds,
    seconds,
  });
  return { finalMatters, metrics, rejected };
}

/** Aggregates population metrics across fixtures/arms (mirrors Nod's `summarizePopulation`). */
export function summarizeMatterPopulation(
  rows: readonly MatterPopulationMetrics[]
) {
  const arms = (["engine", "baseline"] as const)
    .map((arm) => {
      const all = rows.filter((r) => r.arm === arm);
      if (all.length === 0) {
        return null;
      }
      const sum = (pick: (r: MatterPopulationMetrics) => number) =>
        all.reduce((n, r) => n + pick(r), 0);
      const expected = sum((r) => r.expected);
      const found = sum((r) => r.found);
      const prepared = sum((r) => r.prepared);
      const falsePrepared = sum((r) => r.falsePrepared);
      const expectedClosures = sum((r) => r.expectedClosures);
      const foundClosures = sum((r) => r.foundClosures);
      const durations = all.map((r) => r.seconds).toSorted((a, b) => a - b);
      const mid = Math.floor(durations.length / 2);
      const medianSeconds =
        durations.length % 2 === 1
          ? (durations[mid] ?? 0)
          : ((durations[mid - 1] ?? 0) + (durations[mid] ?? 0)) / 2;
      return {
        arm,
        closureRecall: ratio(foundClosures, expectedClosures),
        costUsd: all.some((r) => r.costUsd === null)
          ? null
          : all.reduce((n, r) => n + (r.costUsd ?? 0), 0),
        criticalMissed: sum((r) => r.criticalMissed),
        duplicates: sum((r) => r.duplicateNudges),
        expected,
        expectedClosures,
        falseCloses: sum((r) => r.falseCloses),
        falsePrepared,
        fixtures: all.length,
        found,
        foundClosures,
        medianSeconds,
        misworded: sum((r) => r.misworded),
        notifications: sum((r) => r.notified),
        precision: ratio(prepared - falsePrepared, prepared),
        prepared,
        recall: ratio(found, expected),
        rejected: sum((r) => r.rejected),
        relevantNotified: sum((r) => r.relevantNotified),
        rounds: sum((r) => r.rounds),
        unnecessaryAsks: sum((r) => r.unnecessaryAsks),
        unwanted: sum((r) => r.unwanted),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  return {
    arms,
    claim:
      "Controlled fixture evidence only. Fixed multi-channel populations measure precision/recall/closure regressions, not live human value.",
    rows,
  };
}

/**
 * The gate `scripts/eval-matters.ts --check` holds the engine arm to (4 Dec 2026: the four fixtures scored 100% on
 * each, twice): room for one miss, none for a critical miss or a false close.
 */
export const MATTER_EVAL_BAR = {
  closureRecall: 0.5,
  precision: 0.75,
  recall: 0.75,
} as const;

/** The most of each harm the gate lets through, as Nod's sum gates them: one unwanted interrupt, nothing else. */
export const MATTER_EVAL_MOST = {
  criticalMissed: 0,
  duplicates: 0,
  falseCloses: 0,
  misworded: 0,
  unwanted: 1,
} as const;

/** The share of fixtures that must be judged (one whose run throws is skipped) for the gate to mean anything. */
export const MATTER_EVAL_MIN_JUDGED = 0.75;

/** A fixture whose run threw: its id and its failure's kind (the error's name, `failureOf`). */
export interface SkippedMatterFixture {
  readonly failure: string;
  readonly id: string;
}

/**
 * The failures that mean the engine itself can't run: a CLI exiting non-zero or claude's `is_error` (`cli_error`:
 * out of credits, signed out), no key or no codex login (`no_key`), an API key refused or out of credit (`http_401`,
 * `http_402`).
 */
const ENGINE_UNUSABLE = new Set([
  "cli_error",
  "no_key",
  "http_401",
  "http_402",
]);

/**
 * Whether one fixture's run is under the gate's bar: a critical miss, a false closure or a rejected change. The gate runs
 * such a fixture once more and the second run decides: the model reads one way and then another (2 of 5 runs of the
 * same tree missed one case, 9 Dec), while a real regression misses both times. Pure.
 */
export const isFixtureUnderBarOf = (
  m: Pick<
    MatterPopulationMetrics,
    "criticalMissed" | "falseCloses" | "rejected"
  >
) => m.criticalMissed > 0 || m.falseCloses > 0 || m.rejected > 0;

/**
 * Whether the engine couldn't run at all: nothing judged and every fixture failed one of `ENGINE_UNUSABLE`. Like an
 * unreachable provider, the gate then skips, scoring nothing; a refusal, `not_json` or a timeout still counts against
 * the bar. Pure.
 */
export const isEngineUnusableOf = (
  judged: number,
  skipped: readonly SkippedMatterFixture[]
) =>
  judged === 0 &&
  skipped.length > 0 &&
  skipped.every((s) => ENGINE_UNUSABLE.has(s.failure));

/**
 * Why the engine arm of `summary` falls under `MATTER_EVAL_BAR` or past `MATTER_EVAL_MOST`, one line each, and
 * whether too few of `fixtures` were judged (`skipped`); none when it passes. Pure.
 */
export function matterEvalFailuresOf(
  summary: ReturnType<typeof summarizeMatterPopulation>,
  fixtures = summary.rows.length,
  skipped: readonly SkippedMatterFixture[] = []
): string[] {
  const judged = fixtures - skipped.length;
  const tooFew =
    judged < fixtures * MATTER_EVAL_MIN_JUDGED
      ? [
          `only ${judged} of ${fixtures} fixtures judged (${skipped.map((s) => `${s.id} ${s.failure}`).join(", ")})`,
        ]
      : [];
  const engine = summary.arms.find((a) => a.arm === "engine");
  if (!engine) {
    return [...tooFew, "no engine arm was run"];
  }
  const under = Object.entries(MATTER_EVAL_BAR).flatMap(([name, bar]) => {
    const got = engine[name as keyof typeof MATTER_EVAL_BAR];
    return got !== null && got < bar ? [`${name} ${got} under ${bar}`] : [];
  });
  const over = Object.entries(MATTER_EVAL_MOST).flatMap(([name, most]) => {
    const got = engine[name as keyof typeof MATTER_EVAL_MOST];
    return got > most ? [`${name} ${got} over ${most}`] : [];
  });
  return [...tooFew, ...under, ...over];
}
