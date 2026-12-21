// Ground-truth wake-word drift tracker (PR 1 of the self-improving Hey Life flywheel).
//
// Reads actual on-device detector coverage (`hey_life.shadow.health`, zero-drop windows) and
// candidate detections (`hey_life.shadow.candidate`) from `events`, joins them against settled
// completed Pendant jobs + turns + speaker assignments + quiet ranges, and compares a rolling
// observation/exposure window against the active model's frozen baseline. No calendar-day timers;
// no raw text or audio in the public status view.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import {
  assignmentsByJob,
  feedOwner,
  quietIn,
  settledCompletedJobs,
  speakerOf,
  turnsOfJobs,
  wakeShadowEvents,
} from "../store/index";
import { personOf, shownWords } from "../transcribe/index";
import {
  activeWakeModelSha,
  effectiveWakeThreshold,
  readWakeManifestBaseline,
} from "./wake-model-files";
import type { WakeModelBaseline, WakeModelConfig } from "./wake-model-files";

const SETTLE_MS = 2 * 60_000;
const MATCH_TOLERANCE_MS = 2000;
const MERGE_GAP_MS = 0;
const WINDOW_POSITIVES = 40;
const WINDOW_HOURS = 40;
const MIN_POSITIVES = 12;
const MIN_COVERED_HOURS = 8;
const MIN_FN_FOR_DRIFT = 3;
const MIN_FP_FOR_DRIFT = 5;
const THRESHOLD_TOLERANCE = 0.002;
const Z_90 = 1.645;

// Matches explicit "Hey Life" greetings (and common ASR spellings) at the start of an utterance.
const EXPLICIT_WAKE_RE =
  /^\s*(?:hey|hay|hi|ok(?:ay)?)\s+(?:life|live|lyfe|laif)\b/i;
// Matches broader near-match or clipped wake greetings for candidate confirmation & ambiguity exclusion.
const ANY_WAKE_RE =
  /^\s*(?:(?:hey|hay|hi|ok(?:ay)?)\s+)?(?:life|live|lyfe|laif)\b/i;

export interface CoverageInterval {
  endMs: number;
  startMs: number;
}

export interface CandidateEvidence {
  endMs: number;
  score: number;
  sha: string;
  startMs: number;
  threshold: number;
}

export interface ClassifiedExample {
  captureEndMs: number;
  captureStartMs: number;
  jobId: string | null;
  kind: "fn" | "fp" | "tp";
  objectKey: string | null;
  sourceId: string | null;
}

export interface WakeDriftStatus {
  activeModelSha: string | null;
  baseline: WakeModelBaseline;
  phoneModelSha: string | null;
  reason: string;
  status: "collecting" | "drifted" | "healthy" | "no_model";
  threshold: number;
  updatedAt: string;
  window: {
    ambiguous: number;
    coveredHours: number;
    faLowerBound: number | null;
    faPerHour: number | null;
    fn: number;
    fp: number;
    recall: number | null;
    recallUpperBound: number | null;
    tp: number;
    uncovered: number;
  };
}

export interface WakeDriftAssessment {
  examples: {
    fn: ClassifiedExample[];
    fp: ClassifiedExample[];
    tp: ClassifiedExample[];
  };
  status: WakeDriftStatus;
}

export function mergeIntervals(
  intervals: CoverageInterval[],
  gapMs = MERGE_GAP_MS
): CoverageInterval[] {
  const valid = intervals
    .filter((i) => Number.isFinite(i.startMs) && i.endMs > i.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const merged: CoverageInterval[] = [];
  for (const cur of valid) {
    const prev = merged.at(-1);
    if (prev && cur.startMs <= prev.endMs + gapMs) {
      prev.endMs = Math.max(prev.endMs, cur.endMs);
    } else {
      merged.push({ endMs: cur.endMs, startMs: cur.startMs });
    }
  }
  return merged;
}

export function isCovered(
  intervals: CoverageInterval[],
  atMs: number
): boolean {
  for (const i of intervals) {
    if (atMs >= i.startMs && atMs <= i.endMs) {
      return true;
    }
    if (i.startMs > atMs) {
      break;
    }
  }
  return false;
}

/** Wilson 90% upper confidence bound on proportion k / n. */
export function wilsonUpper90(k: number, n: number): number | null {
  if (n <= 0) {
    return null;
  }
  const p = k / n;
  const z2 = Z_90 * Z_90;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const half = Z_90 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.min(1, (center + half) / denom);
}

/** Conservative 90% lower bound on Poisson rate k / hours. */
export function poissonLower90(k: number, hours: number): number | null {
  if (hours <= 0) {
    return null;
  }
  if (k <= 0) {
    return 0;
  }
  return Math.max(0, (k - Z_90 * Math.sqrt(k)) / hours);
}

function stringFields(raw: unknown): Record<string, string> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
}

function parseFields(raw: unknown): Record<string, string> {
  if (typeof raw === "string") {
    try {
      return stringFields(JSON.parse(raw) as unknown);
    } catch {
      return {};
    }
  }
  return stringFields(raw);
}

function parseNum(v: string | undefined): number | null {
  if (v === undefined || v === "") {
    return null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

interface SettledTurn {
  endMs: number;
  isAnyWake: boolean;
  isExplicitWake: boolean;
  isOwner: boolean;
  isUnnamed: boolean;
  jobId: string;
  startMs: number;
}

type SettledJob = ReturnType<typeof settledCompletedJobs>[number];

function emptyAssessmentOf(
  activeSha: string | null,
  threshold: number,
  baseline: WakeModelBaseline,
  now: Date,
  status: WakeDriftStatus["status"],
  reason: string,
  phoneModelSha: string | null = null
): WakeDriftAssessment {
  return {
    examples: { fn: [], fp: [], tp: [] },
    status: {
      activeModelSha: activeSha,
      baseline,
      phoneModelSha,
      reason,
      status,
      threshold,
      updatedAt: now.toISOString(),
      window: {
        ambiguous: 0,
        coveredHours: 0,
        faLowerBound: null,
        faPerHour: null,
        fn: 0,
        fp: 0,
        recall: null,
        recallUpperBound: null,
        tp: 0,
        uncovered: 0,
      },
    },
  };
}

function isMatchingThreshold(thr: number | null, threshold: number): boolean {
  return thr === null || Math.abs(thr - threshold) <= THRESHOLD_TOLERANCE;
}

function collectTelemetryEvidence(
  telemetry: ReturnType<typeof wakeShadowEvents>,
  activeSha: string,
  threshold: number
) {
  let phoneModelSha: string | null = null;
  let telemetryMinMs = Number.POSITIVE_INFINITY;
  let telemetryMaxMs = Number.NEGATIVE_INFINITY;
  const rawCoverage: CoverageInterval[] = [];
  const rawCandidates: CandidateEvidence[] = [];

  for (const row of telemetry) {
    const f = parseFields(row.fields);
    const trimmedSha = f.sha?.trim();
    const sha =
      trimmedSha !== undefined && trimmedSha !== "" ? trimmedSha : null;
    if (phoneModelSha === null && sha !== null) {
      phoneModelSha = sha;
    }
    if (sha !== activeSha) {
      continue;
    }
    const startMs = parseNum(f.start_ms);
    const endMs = parseNum(f.end_ms);
    const thr = parseNum(f.threshold);
    if (!isMatchingThreshold(thr, threshold)) {
      continue;
    }
    if (
      row.name === "hey_life.shadow.health" &&
      startMs !== null &&
      endMs !== null &&
      endMs > startMs
    ) {
      telemetryMinMs = Math.min(telemetryMinMs, startMs);
      telemetryMaxMs = Math.max(telemetryMaxMs, endMs);
      if ((parseNum(f.dropped) ?? 0) === 0) {
        rawCoverage.push({ endMs, startMs });
      }
    } else if (
      row.name === "hey_life.shadow.candidate" &&
      startMs !== null &&
      endMs !== null &&
      endMs >= startMs
    ) {
      rawCandidates.push({
        endMs,
        score: parseNum(f.score) ?? 0,
        sha,
        startMs,
        threshold: thr ?? threshold,
      });
    }
  }

  return {
    phoneModelSha,
    rawCandidates,
    rawCoverage,
    telemetryMaxMs,
    telemetryMinMs,
  };
}

function recentCoverageWindowOf(rawCoverage: CoverageInterval[]) {
  const allCoverage = mergeIntervals(rawCoverage);
  const windowCoverage: CoverageInterval[] = [];
  let coveredMs = 0;
  const maxCoveredMs = WINDOW_HOURS * 3_600_000;
  for (
    let i = allCoverage.length - 1;
    i >= 0 && coveredMs < maxCoveredMs;
    i--
  ) {
    const seg = allCoverage[i];
    if (!seg) {
      continue;
    }
    const segMs = seg.endMs - seg.startMs;
    if (coveredMs + segMs <= maxCoveredMs) {
      windowCoverage.push(seg);
      coveredMs += segMs;
    } else {
      const keepMs = maxCoveredMs - coveredMs;
      windowCoverage.push({ endMs: seg.endMs, startMs: seg.endMs - keepMs });
      coveredMs = maxCoveredMs;
    }
  }
  windowCoverage.reverse();
  return { coveredMs, windowCoverage };
}

function readSettledTurns(
  db: Db,
  jobIds: string[],
  quiet: ReturnType<typeof quietIn>
): SettledTurn[] {
  const ownerPersonId = feedOwner(db)?.id ?? null;
  const jobTurns = jobIds.length > 0 ? turnsOfJobs(db, jobIds) : [];
  const byJob = assignmentsByJob(db, jobIds);

  const settledTurns: SettledTurn[] = [];
  for (const t of jobTurns) {
    const speaker = speakerOf(byJob.get(t.jobId), t.speakerLabel, t.turnIndex);
    const visible = shownWords(t, speaker?.status === "media", quiet);
    const text = visible.text.trim();
    if (!text) {
      continue;
    }
    const person = personOf(speaker);
    settledTurns.push({
      endMs: t.endAt.getTime(),
      isAnyWake: ANY_WAKE_RE.test(text),
      isExplicitWake: EXPLICIT_WAKE_RE.test(text),
      isOwner: ownerPersonId !== null && person?.id === ownerPersonId,
      isUnnamed: person === null,
      jobId: t.jobId,
      startMs: t.startAt.getTime(),
    });
  }
  return settledTurns;
}

function matchGreetingsAndCandidates(
  recentOwnerGreetings: SettledTurn[],
  candidates: CandidateEvidence[],
  jobById: Map<string, SettledJob>
) {
  const pairs: { cIdx: number; dist: number; g: SettledTurn; gIdx: number }[] =
    [];
  for (const [gIdx, g] of recentOwnerGreetings.entries()) {
    for (const [cIdx, c] of candidates.entries()) {
      const dist =
        g.startMs >= c.startMs && g.startMs <= c.endMs
          ? 0
          : Math.min(
              Math.abs(g.startMs - c.startMs),
              Math.abs(g.startMs - c.endMs)
            );
      if (dist <= MATCH_TOLERANCE_MS) {
        pairs.push({ cIdx, dist, g, gIdx });
      }
    }
  }
  pairs.sort((a, b) => a.dist - b.dist);

  const matchedGreeting = new Set<number>();
  const matchedCandidate = new Set<number>();
  const tpExamples: ClassifiedExample[] = [];
  for (const p of pairs) {
    if (matchedGreeting.has(p.gIdx) || matchedCandidate.has(p.cIdx)) {
      continue;
    }
    matchedGreeting.add(p.gIdx);
    matchedCandidate.add(p.cIdx);
    const { g } = p;
    const job = jobById.get(g.jobId);
    tpExamples.push({
      captureEndMs: g.endMs,
      captureStartMs: g.startMs,
      jobId: g.jobId,
      kind: "tp",
      objectKey: job?.objectKey ?? null,
      sourceId: job?.sourceId ?? null,
    });
  }

  const fnExamples: ClassifiedExample[] = [];
  let ambiguous = 0;
  // Unmatched covered owner greetings -> FN only when explicit "Hey Life".
  for (const [gIdx, g] of recentOwnerGreetings.entries()) {
    if (matchedGreeting.has(gIdx)) {
      continue;
    }
    if (!g.isExplicitWake) {
      ambiguous += 1;
      continue;
    }
    const job = jobById.get(g.jobId);
    fnExamples.push({
      captureEndMs: g.endMs,
      captureStartMs: g.startMs,
      jobId: g.jobId,
      kind: "fn",
      objectKey: job?.objectKey ?? null,
      sourceId: job?.sourceId ?? null,
    });
  }

  return { ambiguous, fnExamples, matchedCandidate, tpExamples };
}

function classifyFalseAlarms(
  candidates: CandidateEvidence[],
  matchedCandidate: Set<number>,
  settledJobs: SettledJob[],
  settledTurns: SettledTurn[],
  quiet: ReturnType<typeof quietIn>
) {
  const overlapsQuiet = (startMs: number, endMs: number) =>
    quiet.some(([qStart, qEnd]) => qStart < endMs && qEnd > startMs);
  const fpExamples: ClassifiedExample[] = [];
  let ambiguous = 0;

  // Unmatched candidates -> FP only when covered by a settled job, not quiet, and no unnamed/wake turn nearby.
  for (const [cIdx, c] of candidates.entries()) {
    if (matchedCandidate.has(cIdx)) {
      continue;
    }
    const coveringJob = settledJobs.find(
      (j) =>
        j.captureStart !== null &&
        j.captureEnd !== null &&
        j.captureStart.getTime() <= c.endMs &&
        j.captureEnd.getTime() >= c.startMs
    );
    const isQuiet = overlapsQuiet(
      c.startMs - MATCH_TOLERANCE_MS,
      c.endMs + MATCH_TOLERANCE_MS
    );
    const hasAmbiguity = settledTurns.some(
      (t) =>
        t.endMs >= c.startMs - MATCH_TOLERANCE_MS &&
        t.startMs <= c.endMs + MATCH_TOLERANCE_MS &&
        (t.isUnnamed || t.isAnyWake)
    );
    if (!coveringJob || isQuiet || hasAmbiguity) {
      ambiguous += 1;
      continue;
    }
    fpExamples.push({
      captureEndMs: c.endMs,
      captureStartMs: c.startMs,
      jobId: coveringJob.id,
      kind: "fp",
      objectKey: coveringJob.objectKey ?? null,
      sourceId: coveringJob.sourceId ?? null,
    });
  }

  return { ambiguous, fpExamples };
}

function driftVerdictOf(metrics: {
  baseline: WakeModelBaseline;
  coveredHours: number;
  faLowerBound: number | null;
  faPerHour: number | null;
  fn: number;
  fp: number;
  positives: number;
  recall: number | null;
  recallUpperBound: number | null;
  tp: number;
}): { reason: string; status: WakeDriftStatus["status"] } {
  const {
    baseline,
    coveredHours,
    faLowerBound,
    faPerHour,
    fn,
    fp,
    positives,
    recall,
    recallUpperBound,
    tp,
  } = metrics;
  const recallDrifted =
    positives >= MIN_POSITIVES &&
    fn >= MIN_FN_FOR_DRIFT &&
    recallUpperBound !== null &&
    recallUpperBound < baseline.recall - 0.05;
  const faDrifted =
    coveredHours >= MIN_COVERED_HOURS &&
    fp >= MIN_FP_FOR_DRIFT &&
    faLowerBound !== null &&
    faLowerBound > baseline.faPerHour * 1.5;

  if (recallDrifted && faDrifted) {
    return {
      reason: `Recall (${recall}) and false alarms (${faPerHour}/h) both drifted past baseline.`,
      status: "drifted",
    };
  }
  if (recallDrifted) {
    return {
      reason: `Recall (${tp}/${positives}, 90% UB ${recallUpperBound.toFixed(2)}) drifted below baseline (${baseline.recall}).`,
      status: "drifted",
    };
  }
  if (faDrifted) {
    return {
      reason: `False alarms (${fp} in ${coveredHours}h, 90% LB ${faLowerBound.toFixed(2)}/h) drifted above baseline (${baseline.faPerHour}/h).`,
      status: "drifted",
    };
  }
  if (positives < MIN_POSITIVES && coveredHours < MIN_COVERED_HOURS) {
    return {
      reason: `Collecting evidence (${positives}/${MIN_POSITIVES} covered greetings, ${coveredHours}/${MIN_COVERED_HOURS}h covered).`,
      status: "collecting",
    };
  }
  return {
    reason: `Within baseline (${tp}/${positives} recall, ${fp} FAs in ${coveredHours}h).`,
    status: "healthy",
  };
}

/**
 * Evaluates recent wake-word performance against the active model's frozen baseline using
 * confirmed on-device coverage windows and settled, speaker-resolved Pendant transcripts.
 */
export function assessWakeDrift(
  db: Db,
  config: WakeModelConfig
): WakeDriftAssessment {
  const now = clock();
  const activeSha = activeWakeModelSha(config);
  const threshold = effectiveWakeThreshold(config);
  const baseline = readWakeManifestBaseline(config);

  if (activeSha === null || activeSha === "") {
    return emptyAssessmentOf(
      activeSha,
      threshold,
      baseline,
      now,
      "no_model",
      "No active wake-word model is installed on this host."
    );
  }

  const {
    phoneModelSha,
    rawCandidates,
    rawCoverage,
    telemetryMaxMs,
    telemetryMinMs,
  } = collectTelemetryEvidence(
    wakeShadowEvents(db, 2000),
    activeSha,
    threshold
  );
  const { coveredMs, windowCoverage } = recentCoverageWindowOf(rawCoverage);

  const firstCoverage = windowCoverage[0];
  const lastCoverage = windowCoverage.at(-1);
  if (!(firstCoverage && lastCoverage)) {
    return emptyAssessmentOf(
      activeSha,
      threshold,
      baseline,
      now,
      "collecting",
      "Waiting for zero-drop coverage telemetry from the active model.",
      phoneModelSha
    );
  }

  const windowStartMs = firstCoverage.startMs;
  const windowEndMs = lastCoverage.endMs;
  const queryStartMs = Math.min(windowStartMs, telemetryMinMs);
  const queryEndMs = Math.max(windowEndMs, telemetryMaxMs);
  const settledCutoff = new Date(now.getTime() - SETTLE_MS);

  const settledJobs = settledCompletedJobs(
    db,
    settledCutoff,
    new Date(queryStartMs - MATCH_TOLERANCE_MS),
    new Date(queryEndMs + MATCH_TOLERANCE_MS)
  );
  const jobById = new Map(settledJobs.map((j) => [j.id, j]));
  const quiet = quietIn(db, [
    queryStartMs - MATCH_TOLERANCE_MS,
    queryEndMs + MATCH_TOLERANCE_MS,
  ]);
  const settledTurns = readSettledTurns(
    db,
    settledJobs.map((j) => j.id),
    quiet
  );

  const candidates = rawCandidates
    .filter(
      (c) =>
        c.endMs <= settledCutoff.getTime() &&
        c.startMs >= windowStartMs - MATCH_TOLERANCE_MS &&
        c.endMs <= windowEndMs + MATCH_TOLERANCE_MS &&
        (isCovered(windowCoverage, c.startMs) ||
          isCovered(windowCoverage, c.endMs))
    )
    .sort((a, b) => a.startMs - b.startMs);

  const ownerGreetings = settledTurns
    .filter((t) => t.isOwner && t.isAnyWake)
    .sort((a, b) => a.startMs - b.startMs);
  const coveredOwnerGreetings = ownerGreetings.filter((g) =>
    isCovered(windowCoverage, g.startMs)
  );
  const uncovered = ownerGreetings.filter(
    (g) => !isCovered(windowCoverage, g.startMs) && g.isExplicitWake
  ).length;
  const recentOwnerGreetings = coveredOwnerGreetings.slice(-WINDOW_POSITIVES);

  const matched = matchGreetingsAndCandidates(
    recentOwnerGreetings,
    candidates,
    jobById
  );
  const falseAlarms = classifyFalseAlarms(
    candidates,
    matched.matchedCandidate,
    settledJobs,
    settledTurns,
    quiet
  );

  const tp = matched.tpExamples.length;
  const fn = matched.fnExamples.length;
  const fp = falseAlarms.fpExamples.length;
  const positives = tp + fn;
  const coveredHours = Math.round((coveredMs / 3_600_000) * 100) / 100;
  const recall =
    positives > 0 ? Math.round((tp / positives) * 1000) / 1000 : null;
  const recallUpperBound = wilsonUpper90(tp, positives);
  const faPerHour =
    coveredHours > 0 ? Math.round((fp / coveredHours) * 100) / 100 : null;
  const faLowerBound = poissonLower90(fp, coveredHours);
  const { reason, status } = driftVerdictOf({
    baseline,
    coveredHours,
    faLowerBound,
    faPerHour,
    fn,
    fp,
    positives,
    recall,
    recallUpperBound,
    tp,
  });

  return {
    examples: {
      fn: matched.fnExamples,
      fp: falseAlarms.fpExamples,
      tp: matched.tpExamples,
    },
    status: {
      activeModelSha: activeSha,
      baseline,
      phoneModelSha,
      reason,
      status,
      threshold,
      updatedAt: now.toISOString(),
      window: {
        ambiguous: matched.ambiguous + falseAlarms.ambiguous,
        coveredHours,
        faLowerBound:
          faLowerBound === null ? null : Math.round(faLowerBound * 100) / 100,
        faPerHour,
        fn,
        fp,
        recall,
        recallUpperBound:
          recallUpperBound === null
            ? null
            : Math.round(recallUpperBound * 1000) / 1000,
        tp,
        uncovered,
      },
    },
  };
}

export interface WakeDriftCache {
  get: () => WakeDriftStatus | null;
  refresh: () => WakeDriftStatus;
}

export function createWakeDriftCache(
  db: Db,
  config: WakeModelConfig
): WakeDriftCache {
  let cached: WakeDriftStatus | null = null;
  return {
    get: () => cached,
    refresh: () => {
      cached = assessWakeDrift(db, config).status;
      return cached;
    },
  };
}
