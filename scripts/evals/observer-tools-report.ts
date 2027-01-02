// Pure result schemas, scoring summaries, and blind A/B disagreement reporting for `compare-observer-tools.ts`.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import {
  isClosingMatter,
  isEligibleForMatterReview,
  isOpenMatter,
} from "@life/server/src/memory/matters/matter-events";
import { add, NONE } from "@life/server/src/models/contract/model-call";
import type { MatterNow } from "@life/server/src/records/matter-event";
import {
  matterKeyOf,
  sourcesOfMatter,
} from "@life/server/src/records/matter-event";
import { z } from "zod";

import type {
  ExpectedMatter,
  MatterEvalFixture,
  MatterPopulationMetrics,
} from "./matter-eval";
import { summarizeMatterPopulation } from "./matter-eval";

export type ExperimentArm = "json" | "tools";

export const TokenSchema = z.strictObject({
  cached: z.number().default(0),
  input: z.number().default(0),
  output: z.number().default(0),
});

export const MatterSummary = z.strictObject({
  delivery: z.string(),
  followedFor: z.string().nullable(),
  id: z.string(),
  lifecycle: z.string(),
  matterKey: z.string(),
  title: z.string(),
});

export const EvalScore = z.strictObject({
  closureExpected: z.number(),
  closureHits: z.number(),
  criticalMissed: z.number(),
  duplicates: z.number(),
  expected: z.number(),
  falseCloses: z.number(),
  hits: z.number(),
  nudges: z.number(),
  produced: z.number(),
  unwanted: z.number(),
});

export const ArmResultSchema = z.strictObject({
  arm: z.enum(["json", "tools"]),
  bytesRead: z.number().default(0),
  calls: z.number(),
  closedIds: z.array(z.string()).default([]),
  digest: z.string(),
  error: z.string().optional(),
  id: z.string(),
  isFollowed: z.boolean(),
  kind: z.string(),
  matters: z.array(MatterSummary),
  opened: z.boolean(),
  reads: z.number(),
  refused: z.number(),
  rejections: z.array(z.string()).default([]),
  score: EvalScore,
  seconds: z.number(),
  tokens: TokenSchema,
});
export type ArmResult = z.infer<typeof ArmResultSchema>;

export const BlindEntrySchema = z.strictObject({
  A: z.enum(["json", "tools"]),
  B: z.enum(["json", "tools"]),
  id: z.string(),
});
export type BlindEntry = z.infer<typeof BlindEntrySchema>;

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

export const summarizeMatter = (
  m: MatterNow
): z.infer<typeof MatterSummary> => ({
  delivery: m.delivery ?? "offer",
  followedFor: m.followedFor ?? null,
  id: m.id,
  lifecycle: m.lifecycle,
  matterKey: matterKeyOf(m),
  title: m.title ?? m.goal,
});

export function scoreFixture(
  fixture: MatterEvalFixture,
  byId: ReadonlyMap<string, MatterNow>
): z.infer<typeof EvalScore> {
  const initialIds = new Set((fixture.initialMatters ?? []).map((m) => m.id));
  const finalAll = [...byId.values()];
  const active = finalAll.filter(isEligibleForMatterReview);
  const expected = fixture.expectedMatters ?? [];
  const closures = fixture.expectedClosures ?? [];
  const forbidden = new Set(fixture.forbiddenRefs);
  const expClosed = new Set(closures.map((c) => c.matterId));
  let [hits, criticalMissed, duplicates, nudges] = [0, 0, 0, 0];
  for (const exp of expected) {
    const matched = active.filter((m) => matchesExp(m, exp));
    if (matched.length > 0) {
      hits += 1;
      duplicates += matched.length - 1;
      if (
        exp.shouldOffer === false &&
        matched.some((m) => m.delivery === "offer")
      ) {
        nudges += 1;
      }
    } else if (exp.critical === true) {
      criticalMissed += 1;
    }
  }
  return {
    closureExpected: closures.length,
    closureHits: closures.filter((c) => {
      const m = byId.get(c.matterId);
      return (
        m !== undefined &&
        !isOpenMatter(m) &&
        !(c.clearProof === true && isClosingMatter(m))
      );
    }).length,
    criticalMissed,
    duplicates,
    expected: expected.length,
    falseCloses: (fixture.initialMatters ?? []).filter((i) => {
      const current = byId.get(i.id);
      return (
        isOpenMatter(i) &&
        !expClosed.has(i.id) &&
        current !== undefined &&
        !isOpenMatter(current)
      );
    }).length,
    hits,
    nudges,
    produced: active.filter(
      (m) => !initialIds.has(m.id) || expected.some((e) => matchesExp(m, e))
    ).length,
    unwanted: active.filter(
      (m) =>
        !initialIds.has(m.id) &&
        sourcesOfMatter(m).some((s) => forbidden.has(s.ref))
    ).length,
  };
}

const outcomeSignatureOf = (r: ArmResult) =>
  JSON.stringify({
    closedIds: r.closedIds,
    error: r.error ?? null,
    isFollowed: r.isFollowed,
    matters: r.matters
      .map((m) => ({
        delivery: m.delivery,
        followedFor: m.followedFor,
        lifecycle: m.lifecycle,
        matterKey: m.matterKey,
      }))
      .toSorted((a, b) => a.matterKey.localeCompare(b.matterKey)),
    opened: r.opened,
  });

/** Builds blind A/B pairs for every item where the two arms disagree, preserving any prior mapping. */
export function buildBlindDisagreements(
  results: readonly ArmResult[],
  priorMap: readonly BlindEntry[] = [],
  flip: () => boolean = () => (randomBytes(1)[0] ?? 0) % 2 === 1
) {
  const byId = new Map<string, Partial<Record<ExperimentArm, ArmResult>>>();
  for (const r of results) {
    const entry = byId.get(r.id) ?? {};
    entry[r.arm] = r;
    byId.set(r.id, entry);
  }
  const priorById = new Map(priorMap.map((m) => [m.id, m] as const));
  const mapping: BlindEntry[] = [];
  const disagreements: {
    A: Omit<ArmResult, "arm" | "digest">;
    B: Omit<ArmResult, "arm" | "digest">;
    id: string;
  }[] = [];

  const stripArm = ({ arm: _a, digest: _d, ...rest }: ArmResult) => rest;
  for (const [id, pair] of [...byId.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (!(pair.json && pair.tools)) {
      continue;
    }
    if (outcomeSignatureOf(pair.json) === outcomeSignatureOf(pair.tools)) {
      continue;
    }
    const existing = priorById.get(id);
    const entry: BlindEntry = existing ?? {
      A: flip() ? "tools" : "json",
      B: "json",
      id,
    };
    if (!existing) {
      entry.B = entry.A === "json" ? "tools" : "json";
    }
    mapping.push(entry);
    disagreements.push({
      A: stripArm(pair[entry.A]),
      B: stripArm(pair[entry.B]),
      id,
    });
  }
  return { disagreements, mapping };
}

/** Summarizes per-arm totals and eval scores (recall, precision, closures, nudges). */
export function summarizeArmResults(results: readonly ArmResult[]) {
  return (["json", "tools"] as const).map((arm) => {
    const rows = results.filter((r) => r.arm === arm);
    const judged = rows.filter((r) => r.error === undefined);
    const metrics: MatterPopulationMetrics[] = judged.map((r) => ({
      arm: "engine",
      closureExpected: r.score.closureExpected,
      closureHits: r.score.closureHits,
      criticalMissed: r.score.criticalMissed,
      duplicates: r.score.duplicates,
      expected: r.score.expected,
      falseCloses: r.score.falseCloses,
      fixtureId: r.id,
      hits: r.score.hits,
      produced: r.score.produced,
      rejected: r.refused,
      unnecessaryAsks: r.score.nudges,
      unwanted: r.score.unwanted,
    }));
    const [pop] = summarizeMatterPopulation(metrics).arms;
    return {
      arm,
      bytesRead: rows.reduce((n, r) => n + r.bytesRead, 0),
      calls: rows.reduce((n, r) => n + r.calls, 0),
      closureHits: judged.reduce((n, r) => n + r.score.closureHits, 0),
      closureRecall: pop?.closureRecall ?? null,
      criticalMissed: pop?.criticalMissed ?? 0,
      failed: rows.filter((r) => r.error !== undefined).map((r) => r.id),
      falseCloses: pop?.falseCloses ?? 0,
      items: rows.length,
      judged: judged.length,
      nudges: judged.reduce((n, r) => n + r.score.nudges, 0),
      precision: pop?.precision ?? null,
      reads: rows.reduce((n, r) => n + r.reads, 0),
      recall: pop?.recall ?? null,
      refused: rows.reduce((n, r) => n + r.refused, 0),
      seconds: Number(rows.reduce((n, r) => n + r.seconds, 0).toFixed(2)),
      tokens: rows.reduce((acc, r) => add(acc, r.tokens), NONE),
      unwanted: pop?.unwanted ?? 0,
    };
  });
}

/** Loads completed non-error results matching the current run's digests so a stopped run resumes. */
export const loadCompletedResults = (
  file: string,
  digests: ReadonlySet<string>
): ArmResult[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => ArmResultSchema.parse(JSON.parse(line)))
        .filter((r) => r.error === undefined && digests.has(r.digest))
    : [];
