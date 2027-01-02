// Pure interval, statistical confidence-bound, and verdict math for wake-word drift tracking.

import type { WakeModelBaseline } from "./wake-model-files";

const MERGE_GAP_MS = 0;
const WINDOW_HOURS = 40;
const MIN_POSITIVES = 12;
const MIN_COVERED_HOURS = 8;
const MIN_FN_FOR_DRIFT = 3;
const MIN_FP_FOR_DRIFT = 5;
const Z_90 = 1.645;

export interface CoverageInterval {
  endMs: number;
  startMs: number;
}

export type WakeDriftState = "collecting" | "drifted" | "healthy" | "no_model";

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

export function recentCoverageWindowOf(rawCoverage: CoverageInterval[]) {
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

export function driftVerdictOf(metrics: {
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
}): { reason: string; status: WakeDriftState } {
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
