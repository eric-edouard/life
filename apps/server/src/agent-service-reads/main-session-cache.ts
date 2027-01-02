import { readFileSync } from "node:fs";

import { z } from "zod";

import { CACHE_OBSERVATIONS } from "../core/paths";

export const CACHE_WARMTH_STATES = [
  "warm",
  "expiring",
  "expired",
  "likely_warm",
  "likely_cold",
  "uncertain",
  "working",
  "fresh",
  "switching",
  "new",
  "offline",
  "updating",
  "multiple",
  "unknown",
] as const;
export type CacheWarmthState = (typeof CACHE_WARMTH_STATES)[number];

export const MainSessionCacheStatus = z.object({
  forecast: z
    .array(
      z.object({
        minute: z.number().int().nonnegative(),
        state: z.enum(["likely_warm", "uncertain", "likely_cold"]),
      })
    )
    .optional(),
  cachedPercent: z.number().int().min(0).max(100).optional(),
  completedAt: z.string().optional(),
  expiresAt: z.string().optional(),
  state: z.enum(CACHE_WARMTH_STATES),
  ttlMs: z.number().int().positive().optional(),
});
export type MainSessionCacheStatus = z.infer<typeof MainSessionCacheStatus>;

/** Optional approved local observation table (pure data, never hardcoded with private counts in the repo). */
export interface LocalCacheObservations {
  gaps: readonly number[];
  /** Per-driver hit/total buckets matching `gaps`, with optional model prefix/exact allowlist. */
  observations: Record<
    string,
    {
      buckets: readonly (readonly [hits: number, total: number])[];
      models?: readonly string[];
      modelPrefix?: string;
    }
  >;
}

/** Local-only calibration. Neither the source counts nor the desktop widget travel to the phone. */
export function readCacheObservations(
  file = CACHE_OBSERVATIONS
): LocalCacheObservations | undefined {
  try {
    const table = z
      .object({
        gaps: z.array(z.number().int().positive()).min(1).max(64),
        observations: z.record(
          z.string(),
          z.object({
            buckets: z.array(
              z.tuple([
                z.number().int().nonnegative(),
                z.number().int().positive(),
              ])
            ),
            models: z.array(z.string()).optional(),
            modelPrefix: z.string().min(1).optional(),
          })
        ),
      })
      .parse(JSON.parse(readFileSync(file, "utf8")));
    if (
      table.gaps.some((gap, i) => gap <= (table.gaps[i - 1] ?? 0)) ||
      Object.values(table.observations).some(
        (entry) =>
          (!entry.models && (entry.modelPrefix ?? "") === "") ||
          entry.buckets.length !== table.gaps.length ||
          entry.buckets.some(([hits, total]) => hits > total)
      )
    )
      return undefined;
    return table;
  } catch {
    return undefined;
  }
}

/** Structural subset of T3's projection needed for cache and context extraction. */
export interface MainSessionProjectionInput {
  providerThreads: readonly {
    contextUsage?: {
      autoCompactThreshold?: number | null;
      compactsAutomatically?: boolean;
      maxTokens?: number | null;
      usedTokens: number;
    } | null;
    driver?: string;
    id: string;
    providerInstanceId?: string;
    status: string;
    updatedAt?: string;
  }[];
  providerTurns: readonly {
    completedAt?: string | null;
    id: string;
    model?: string;
    promptDropped?: true;
    providerThreadId: string;
    runAttemptId: string | null;
    status: string;
    tokenUsage?: {
      autoCompactThreshold?: number;
      cachedInputTokens?: number;
      inputTokens?: number;
      maxTokens?: number | null;
      outputTokens?: number;
      promptCacheExpiresAt?: string;
      promptCacheTtlMs?: number;
      updatedAt?: string;
      usedTokens: number;
    };
    turnTokenUsage?: {
      cachedInputTokens?: number;
      inputTokens?: number;
      outputTokens?: number;
      usageStatus?: "complete" | "partial" | "unavailable";
    };
  }[];
  runs: readonly {
    activeAttemptId: string | null;
    completedAt?: string | null;
    id: string;
    modelSelection?: { model?: string; provider?: string };
    ordinal: number;
    providerInstanceId?: string | null;
    providerThreadId?: string | null;
    status: string;
  }[];
  turnItems?: readonly {
    afterTokenCount?: number | null;
    completedAt?: string | null;
    id: string;
    providerThreadId?: string | null;
    runId: string | null;
    status: string;
    type: string;
    updatedAt?: string | null;
  }[];
}

export interface CacheDisplayFlags {
  changed?: boolean;
  fresh?: boolean;
  handoff?: boolean;
  loading?: boolean;
  multi?: boolean;
  offline?: boolean;
  reverting?: boolean;
  working?: boolean;
}

export function normalizeModelId(
  model: string | null | undefined
): string | undefined {
  if (model === undefined || model === null) {
    return undefined;
  }
  const trimmed = model.trim();
  return trimmed === "" || trimmed === "default" ? undefined : trimmed;
}

const DATED_VARIANT_SUFFIX =
  /^-(?:(?<y1>20\d{2})(?<m1>\d{2})(?<d1>\d{2})|(?<y2>20\d{2})-(?<m2>\d{2})-(?<d2>\d{2}))$/u;

function isDatedVariantSuffix(suffix: string): boolean {
  const groups = DATED_VARIANT_SUFFIX.exec(suffix)?.groups;
  if (groups === undefined) {
    return false;
  }
  const year = Number(groups.y1 ?? groups.y2);
  const month = Number(groups.m1 ?? groups.m2);
  const day = Number(groups.d1 ?? groups.d2);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function modelMatches(
  actual: string | undefined,
  selected: string | undefined
): boolean {
  if (actual === undefined || selected === undefined) {
    return true;
  }
  return (
    actual === selected ||
    (actual.startsWith(`${selected}-`) &&
      isDatedVariantSuffix(actual.slice(selected.length)))
  );
}

function cachedPercentOf(
  turn: MainSessionProjectionInput["providerTurns"][number]
): number | undefined {
  const usage = turn.turnTokenUsage;
  if (
    usage?.usageStatus === "complete" &&
    typeof usage.inputTokens === "number" &&
    usage.inputTokens > 0 &&
    typeof usage.cachedInputTokens === "number" &&
    Number.isFinite(usage.cachedInputTokens) &&
    usage.cachedInputTokens >= 0 &&
    usage.cachedInputTokens <= usage.inputTokens
  ) {
    return Math.round((100 * usage.cachedInputTokens) / usage.inputTokens);
  }
  return undefined;
}

function estimateFromTurn(
  driver: string | undefined,
  model: string,
  turn: MainSessionProjectionInput["providerTurns"][number],
  completedMs: number,
  nowMs: number,
  localObservations?: LocalCacheObservations
): MainSessionCacheStatus | null {
  if (
    !Number.isFinite(completedMs) ||
    !Number.isFinite(nowMs) ||
    completedMs > nowMs + 60_000
  ) {
    return null;
  }
  const idleMinutes = Math.max(0, Math.floor((nowMs - completedMs) / 60_000));
  const completedAt = new Date(completedMs).toISOString();
  const cachedPercent = cachedPercentOf(turn);

  // Provider-reported cache expiry (e.g. Claude promptCacheExpiresAt).
  const expiresAt = turn.tokenUsage?.promptCacheExpiresAt;
  if (expiresAt !== undefined) {
    const endMs = Date.parse(expiresAt);
    if (!Number.isFinite(endMs)) {
      return null;
    }
    const leftMinutes = Math.floor((endMs - nowMs) / 60_000);
    const ttlMs = turn.tokenUsage?.promptCacheTtlMs;
    const warning = ttlMs === 300_000 ? 1 : 5;
    const state: CacheWarmthState =
      endMs <= nowMs ? "expired" : leftMinutes <= warning ? "expiring" : "warm";
    return {
      ...(cachedPercent !== undefined ? { cachedPercent } : {}),
      completedAt,
      expiresAt,
      state,
      ...(ttlMs !== undefined && ttlMs > 0 ? { ttlMs } : {}),
    };
  }
  if (driver === "claudeAgent") {
    return null;
  }

  // Optional approved local observation buckets (never hardcoded with private counts).
  if (driver !== undefined && localObservations !== undefined) {
    const entry = localObservations.observations[driver];
    if (entry !== undefined) {
      const modelOk =
        entry.models !== undefined
          ? entry.models.includes(model)
          : entry.modelPrefix !== undefined
            ? model === entry.modelPrefix ||
              model.startsWith(`${entry.modelPrefix}-`)
            : true;
      if (modelOk) {
        const index = localObservations.gaps.findIndex(
          (limit) => idleMinutes < limit
        );
        const bucket = index !== -1 ? entry.buckets[index] : undefined;
        if (bucket !== undefined && bucket[1] > 0) {
          const forecast = entry.buckets.map(([hits, total], i) => ({
            minute: localObservations.gaps[i - 1] ?? 0,
            state:
              hits / total >= 0.7
                ? ("likely_warm" as const)
                : hits / total < 0.1
                  ? ("likely_cold" as const)
                  : ("uncertain" as const),
          }));
          const state = forecast[index]?.state ?? "unknown";
          return {
            forecast: forecast.filter(
              (item, i) => item.state !== forecast[i - 1]?.state
            ),
            ...(cachedPercent !== undefined ? { cachedPercent } : {}),
            completedAt,
            state,
          };
        }
      }
    }
  }

  return null;
}

/**
 * Evaluates cache eligibility and warmth for a completed provider turn, matching `cache.mjs` `snapshot` rules.
 * Returns null when ineligible (failed/dropped turn, mismatched instance/model/thread, or no reliable estimate).
 */
export function evaluateCacheSnapshot(
  projection: MainSessionProjectionInput | undefined,
  provider: MainSessionProjectionInput["providerThreads"][number] | undefined,
  latestRun: MainSessionProjectionInput["runs"][number] | undefined,
  selection: { instanceId: string; model?: string | null } | undefined,
  nowMs: number,
  localObservations?: LocalCacheObservations,
  completedRunIds?: ReadonlySet<string>
): MainSessionCacheStatus | null {
  // Post-turn `thread.stop` cleanup can flip a just-completed run to `interrupted`; `completedRunIds` carries runs
  // whose stream genuinely settled `completed` before cleanup ran.
  const isRunCompleted = (
    r: MainSessionProjectionInput["runs"][number] | undefined
  ) =>
    r !== undefined &&
    (r.status === "completed" || completedRunIds?.has(r.id) === true);

  if (
    !projection ||
    !provider ||
    !selection ||
    !latestRun ||
    !isRunCompleted(latestRun) ||
    selection.instanceId !== provider.providerInstanceId
  ) {
    return null;
  }
  const run = projection.runs.findLast((r) => r.id === latestRun.id);
  if (
    !run ||
    (run.activeAttemptId ?? "") === "" ||
    !isRunCompleted(run) ||
    run.providerThreadId !== provider.id ||
    run.providerInstanceId !== selection.instanceId
  ) {
    return null;
  }
  const requestedModel = normalizeModelId(selection.model);
  const runModel = normalizeModelId(run.modelSelection?.model);
  const selectedModel = requestedModel ?? runModel;
  if (
    selectedModel === undefined ||
    (requestedModel !== undefined &&
      runModel !== undefined &&
      !modelMatches(runModel, requestedModel))
  ) {
    return null;
  }
  let turn: MainSessionProjectionInput["providerTurns"][number] | undefined;
  for (let i = projection.providerTurns.length - 1; i >= 0; --i) {
    const candidate = projection.providerTurns[i];
    if (
      candidate !== undefined &&
      candidate.providerThreadId === provider.id &&
      candidate.runAttemptId === run.activeAttemptId
    ) {
      turn = candidate;
      break;
    }
  }
  if (turn?.status !== "completed" || turn.promptDropped === true) {
    return null;
  }
  const completedAt = latestRun.completedAt ?? turn.completedAt;
  if (completedAt === undefined || completedAt === null || completedAt === "") {
    return null;
  }
  const model = normalizeModelId(turn.model) ?? selectedModel;
  if (!modelMatches(model, selectedModel)) {
    return null;
  }
  return estimateFromTurn(
    provider.driver,
    model,
    turn,
    Date.parse(completedAt),
    nowMs,
    localObservations
  );
}

/**
 * Evaluates display cache state with exact `displaySnapshot` precedence:
 * offline > loading/reverting > working > fresh > multi > handoff/changed > new > snapshot ?? unknown.
 */
export function displayCacheStatus(
  projection: MainSessionProjectionInput | undefined,
  provider: MainSessionProjectionInput["providerThreads"][number] | undefined,
  latestRun: MainSessionProjectionInput["runs"][number] | undefined,
  selection: { instanceId: string; model?: string | null } | undefined,
  nowMs: number,
  flags: CacheDisplayFlags,
  localObservations?: LocalCacheObservations,
  completedRunIds?: ReadonlySet<string>
): MainSessionCacheStatus {
  if (flags.offline === true) return { state: "offline" };
  if (flags.loading === true || flags.reverting === true) {
    return { state: "updating" };
  }
  if (flags.working === true) return { state: "working" };
  if (flags.fresh === true) return { state: "fresh" };
  if (flags.multi === true) return { state: "multiple" };
  if (
    flags.handoff === true ||
    (provider !== undefined &&
      selection !== undefined &&
      flags.changed === true)
  ) {
    return { state: "switching" };
  }
  if (!latestRun && !provider) return { state: "new" };
  return (
    evaluateCacheSnapshot(
      projection,
      provider,
      latestRun,
      selection,
      nowMs,
      localObservations,
      completedRunIds
    ) ?? { state: "unknown" }
  );
}
