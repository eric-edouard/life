import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

import { clock } from "../core/clock";
import type { ModelSelection } from "../core/model-selection";
import {
  AGENT_SERVICE_MAIN_SESSION_STATUS,
  CACHE_OBSERVATIONS,
} from "../core/paths";
import type { AgentChoices } from "./agent-choices";
import { accountLabelOf, readAgentChoices } from "./agent-choices";
import { selectionOf } from "./agent-service-read";
import type { StandingMainState } from "./standing-main-read";
import { readStandingMainState } from "./standing-main-read";

// Main session status for the phone's session pill (`read_life_conversation`):
// extracts real context window usage (`providerThread.contextUsage`), active compaction, and prompt cache warmth
// (matching T3's `snapshot` / `displaySnapshot` eligibility and provider-reported expiry without private observations).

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

export const MainSessionContextUsage = z.object({
  autoCompactThreshold: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional(),
  usedTokens: z.number().int().nonnegative(),
});
export type MainSessionContextUsage = z.infer<typeof MainSessionContextUsage>;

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

export const StoredMainSessionStatus = z.object({
  cache: MainSessionCacheStatus.nullable().optional(),
  compacting: z.boolean().default(false),
  context: MainSessionContextUsage.nullable().optional(),
  driver: z.string().optional(),
  model: z.string().optional(),
  providerInstanceId: z.string().optional(),
  providerThreadId: z.string().optional(),
  threadId: z.string(),
  updatedAt: z.string(),
});
export type StoredMainSessionStatus = z.infer<typeof StoredMainSessionStatus>;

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

const COMPACTING_STATUSES = new Set(["running", "pending", "in_progress"]);

function normalizeModelId(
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

function modelMatches(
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

function toContextUsage(
  usedTokens: number,
  maxTokens?: number | null,
  autoCompactThreshold?: number | null
): MainSessionContextUsage | null {
  if (!Number.isFinite(usedTokens) || usedTokens < 0) {
    return null;
  }
  return {
    ...(typeof autoCompactThreshold === "number" &&
    Number.isFinite(autoCompactThreshold) &&
    autoCompactThreshold > 0
      ? { autoCompactThreshold: Math.round(autoCompactThreshold) }
      : {}),
    ...(typeof maxTokens === "number" &&
    Number.isFinite(maxTokens) &&
    maxTokens > 0
      ? { maxTokens: Math.round(maxTokens) }
      : {}),
    usedTokens: Math.round(usedTokens),
  };
}

/**
 * Mirrors T3's `deriveLatestContextWindowSnapshot`: prefers newest live `providerTurn.tokenUsage` on the active
 * provider thread, respects completed native compactions (showing `afterTokenCount` or clearing stale pre-compaction
 * counts), and falls back to `providerThread.contextUsage`. Never invents context from cumulative `turnTokenUsage`.
 */
function deriveContextUsage(
  projection: MainSessionProjectionInput,
  provider: MainSessionProjectionInput["providerThreads"][number] | undefined
): {
  context: MainSessionContextUsage | null;
  invalidatedByCompaction: boolean;
} {
  const rolledBackAttempts = new Set(
    projection.runs
      .filter((r) => r.status === "rolled_back" && r.activeAttemptId !== null)
      .map((r) => r.activeAttemptId)
  );
  let liveUsage:
    | NonNullable<
        MainSessionProjectionInput["providerTurns"][number]["tokenUsage"]
      >
    | undefined;
  let liveUsageMs = -Infinity;
  for (const turn of projection.providerTurns) {
    if (turn.tokenUsage === undefined) continue;
    if (provider !== undefined && turn.providerThreadId !== provider.id) {
      continue;
    }
    if (
      turn.runAttemptId !== null &&
      rolledBackAttempts.has(turn.runAttemptId)
    ) {
      continue;
    }
    const rawTs = turn.tokenUsage.updatedAt ?? turn.completedAt ?? undefined;
    const ms = rawTs !== undefined ? Date.parse(rawTs) : 0;
    const sortableMs = Number.isFinite(ms) ? ms : 0;
    if (liveUsage === undefined || sortableMs >= liveUsageMs) {
      liveUsage = turn.tokenUsage;
      liveUsageMs = sortableMs;
    }
  }

  const isRetiredCompaction = (
    item: NonNullable<MainSessionProjectionInput["turnItems"]>[number]
  ) =>
    provider !== undefined &&
    item.providerThreadId !== undefined &&
    item.providerThreadId !== null &&
    item.providerThreadId !== provider.id;

  const latestCompletedCompaction = projection.turnItems?.findLast(
    (item) =>
      item.type === "compaction" &&
      item.status === "completed" &&
      !isRetiredCompaction(item)
  );

  const rawUsageAt =
    liveUsage?.updatedAt ??
    (provider?.contextUsage !== undefined && provider.contextUsage !== null
      ? provider.updatedAt
      : undefined);
  const usageAtMs =
    rawUsageAt !== undefined ? Date.parse(rawUsageAt) : Number.NaN;

  if (latestCompletedCompaction !== undefined) {
    const rawCompactedAt =
      latestCompletedCompaction.completedAt ??
      latestCompletedCompaction.updatedAt ??
      undefined;
    const compactedAtMs =
      rawCompactedAt !== undefined ? Date.parse(rawCompactedAt) : Number.NaN;
    // Usage reported before the compaction describes discarded context; usage at the same instant is post-compaction.
    if (
      !Number.isFinite(usageAtMs) ||
      (Number.isFinite(compactedAtMs) && compactedAtMs > usageAtMs)
    ) {
      const maxTokens =
        liveUsage?.maxTokens ?? provider?.contextUsage?.maxTokens;
      const after = latestCompletedCompaction.afterTokenCount;
      return {
        context:
          typeof after === "number" ? toContextUsage(after, maxTokens) : null,
        invalidatedByCompaction: true,
      };
    }
  }

  if (liveUsage !== undefined) {
    const context = toContextUsage(
      liveUsage.usedTokens,
      liveUsage.maxTokens ?? provider?.contextUsage?.maxTokens,
      liveUsage.autoCompactThreshold ??
        provider?.contextUsage?.autoCompactThreshold
    );
    if (context !== null) {
      return { context, invalidatedByCompaction: false };
    }
  }

  const providerUsage = provider?.contextUsage;
  if (providerUsage !== undefined && providerUsage !== null) {
    const context = toContextUsage(
      providerUsage.usedTokens,
      providerUsage.maxTokens,
      providerUsage.autoCompactThreshold
    );
    if (context !== null) {
      return { context, invalidatedByCompaction: false };
    }
  }

  if (projection.turnItems !== undefined) {
    for (let i = projection.turnItems.length - 1; i >= 0; --i) {
      const item = projection.turnItems[i];
      if (
        item?.type === "compaction" &&
        !isRetiredCompaction(item) &&
        typeof item.afterTokenCount === "number"
      ) {
        const context = toContextUsage(item.afterTokenCount);
        if (context !== null) {
          return { context, invalidatedByCompaction: false };
        }
      }
    }
  }

  return { context: null, invalidatedByCompaction: false };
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

/**
 * Computes the status to persist when a main-session turn starts: preserves trustworthy same-session context while
 * clearing prior-turn cache, or returns null when starting fresh, switching provider/model, or lacking context.
 */
export function sameSessionStatusForTurnStart(
  prev: StoredMainSessionStatus | null,
  opts: {
    isNew?: boolean;
    modelSelection: { instanceId: string; model?: string | null };
    now?: Date;
    threadId: string;
  }
): StoredMainSessionStatus | null {
  if (
    opts.isNew === true ||
    prev === null ||
    prev.context === undefined ||
    prev.context === null ||
    prev.threadId !== opts.threadId ||
    (prev.providerInstanceId !== undefined &&
      prev.providerInstanceId !== opts.modelSelection.instanceId) ||
    !modelMatches(
      normalizeModelId(prev.model),
      normalizeModelId(opts.modelSelection.model)
    )
  ) {
    return null;
  }
  return {
    ...prev,
    cache: { state: "unknown" },
    compacting: false,
    updatedAt: (opts.now ?? clock()).toISOString(),
  };
}

/** Extracts a `StoredMainSessionStatus` from a T3 thread projection, preserving trustworthy same-session context. */
export function extractMainSessionSnapshot(
  threadId: string,
  projection: MainSessionProjectionInput,
  selection: { instanceId: string; model?: string | null },
  opts: {
    completedRunIds?: ReadonlySet<string>;
    flags?: CacheDisplayFlags;
    localObservations?: LocalCacheObservations;
    now?: Date;
    previous?: StoredMainSessionStatus | null;
  } = {}
): StoredMainSessionStatus {
  const now = opts.now ?? clock();
  const sortedRuns = projection.runs.toSorted((a, b) => a.ordinal - b.ordinal);
  const latestRun = sortedRuns.at(-1);
  const provider =
    (latestRun?.providerThreadId !== undefined &&
    latestRun.providerThreadId !== null
      ? projection.providerThreads.find(
          (t) => t.id === latestRun.providerThreadId
        )
      : undefined) ??
    projection.providerThreads.findLast(
      (t) => t.providerInstanceId === selection.instanceId
    ) ??
    projection.providerThreads.at(-1);

  const concreteModel =
    normalizeModelId(selection.model) ??
    normalizeModelId(latestRun?.modelSelection?.model);

  const derived = deriveContextUsage(projection, provider);
  const prev = opts.previous;
  const canPreservePreviousContext =
    derived.context === null &&
    !derived.invalidatedByCompaction &&
    prev !== undefined &&
    prev !== null &&
    prev.context !== undefined &&
    prev.context !== null &&
    prev.threadId === threadId &&
    (prev.providerInstanceId === undefined ||
      prev.providerInstanceId === selection.instanceId) &&
    (provider === undefined ||
      prev.providerThreadId === undefined ||
      prev.providerThreadId === provider.id) &&
    modelMatches(normalizeModelId(prev.model), concreteModel);

  const context = canPreservePreviousContext ? prev.context : derived.context;

  const compacting =
    projection.turnItems?.some(
      (item) =>
        item.type === "compaction" && COMPACTING_STATUSES.has(item.status)
    ) ?? false;

  const cache = displayCacheStatus(
    projection,
    provider,
    latestRun,
    selection,
    now.getTime(),
    opts.flags ?? {},
    opts.localObservations,
    opts.completedRunIds
  );

  return {
    cache,
    compacting,
    context,
    ...(provider?.driver !== undefined ? { driver: provider.driver } : {}),
    ...(concreteModel !== undefined ? { model: concreteModel } : {}),
    providerInstanceId: selection.instanceId,
    ...(provider?.id !== undefined ? { providerThreadId: provider.id } : {}),
    threadId,
    updatedAt: now.toISOString(),
  };
}

/** Reads the latest ephemeral main-session T3 status from `file`, or null when absent or malformed. */
export function readMainSessionStatus(
  file: string = AGENT_SERVICE_MAIN_SESSION_STATUS
): StoredMainSessionStatus | null {
  if (!existsSync(file)) {
    return null;
  }
  try {
    const parsed = StoredMainSessionStatus.safeParse(
      JSON.parse(readFileSync(file, "utf-8"))
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface MainSessionWireStatus {
  cache?: MainSessionCacheStatus;
  compacting: boolean;
  context?: MainSessionContextUsage;
  effort?: string;
  model?: string;
  pendingSwitch?: {
    reason: string;
    status: "pending" | "failed";
    target: string;
  };
  provider?: string;
  providerName?: string;
  working: boolean;
}

function resolveModelAndEffort(
  selection:
    | Pick<ModelSelection, "instanceId" | "model" | "options">
    | { instanceId: string; model?: string | null }
    | undefined,
  catalog: AgentChoices | undefined
): {
  driver?: string;
  effort?: string;
  model?: string;
  providerName?: string;
} {
  if (!selection) {
    return {};
  }
  const instance = catalog?.instances.find(
    (i) => i.instanceId === selection.instanceId
  );
  const driver = instance?.driver;
  const providerName = accountLabelOf(catalog, selection.instanceId);
  const rawModelId = selection.model ?? undefined;
  const modelId =
    rawModelId !== undefined && rawModelId !== "" && rawModelId !== "default"
      ? rawModelId
      : undefined;
  const modelMeta =
    modelId !== undefined
      ? instance?.models.find((m) => m.id === modelId)
      : instance?.models.find((m) => m.isDefault === true);
  const rawName = modelMeta?.name ?? modelId;
  const model = rawName?.split(" · ")[0];

  let effort: string | undefined;
  const reasoningOpt = modelMeta?.options.find((o) => o.role === "reasoning");
  if (reasoningOpt?.values) {
    const selectedOpt =
      "options" in selection
        ? selection.options?.find((o) => o.id === reasoningOpt.id)
        : undefined;
    const matched =
      selectedOpt !== undefined
        ? reasoningOpt.values.find((v) => v.id === String(selectedOpt.value))
        : reasoningOpt.values.find((v) => v.isDefault === true);
    if (matched?.label !== undefined && matched.label !== "") {
      effort = matched.label;
    }
  }
  return {
    ...(driver !== undefined ? { driver } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(model !== undefined && model !== "" ? { model } : {}),
    ...(providerName !== "" ? { providerName } : {}),
  };
}

/**
 * Projects the current main-session status for `read_life_conversation`, suppressing stale context/cache when the
 * standing main session has no live thread, switched providers, or is actively running a turn.
 */
export function projectMainSessionForWire(opts: {
  catalog?: AgentChoices;
  desired?: ReturnType<typeof selectionOf>;
  isTurnRunning: boolean;
  now?: Date;
  sessionId?: string | null;
  standing?: StandingMainState;
  stored?: StoredMainSessionStatus | null;
}): MainSessionWireStatus | undefined {
  const now = opts.now ?? clock();
  const catalog = opts.catalog ?? readAgentChoices();
  const desired = opts.desired ?? selectionOf({ role: "main" });
  const standing = opts.standing ?? readStandingMainState(desired);
  const stored =
    opts.stored !== undefined ? opts.stored : readMainSessionStatus();

  const effectiveSelection = standing?.effectiveSelection ?? desired;
  if (!effectiveSelection && !stored) {
    return undefined;
  }

  const display = resolveModelAndEffort(effectiveSelection, catalog);
  const driver = display.driver ?? stored?.driver;
  const model = display.model ?? stored?.model;

  const isSwitching =
    standing?.isHandOver === true ||
    standing?.latestMove?.phase === "starting" ||
    (effectiveSelection !== undefined &&
      desired !== undefined &&
      effectiveSelection.instanceId !== desired.instanceId);

  const pendingSwitch =
    standing?.latestMove?.phase === "starting" &&
    standing.latestMove.toRuntime !== null
      ? {
          reason: "Applies on your next message.",
          status: "pending" as const,
          target: accountLabelOf(catalog, standing.latestMove.toRuntime),
        }
      : standing?.latestMove?.phase === "failed" &&
          standing.latestMove.toRuntime !== null
        ? {
            reason: standing.latestMove.reason ?? "Could not switch account.",
            status: "failed" as const,
            target: accountLabelOf(catalog, standing.latestMove.toRuntime),
          }
        : undefined;

  // Match the ephemeral T3 snapshot to the standing agent's current session so fresh/switched sessions never leak stale data.
  const hasLiveSession =
    opts.sessionId !== undefined &&
    opts.sessionId !== null &&
    opts.sessionId !== "";
  const matchesStored =
    stored !== null &&
    hasLiveSession &&
    stored.threadId === opts.sessionId &&
    !isSwitching &&
    modelMatches(
      normalizeModelId(stored.model),
      normalizeModelId(effectiveSelection?.model)
    ) &&
    (effectiveSelection === undefined ||
      stored.providerInstanceId === undefined ||
      stored.providerInstanceId === effectiveSelection.instanceId);

  const compacting = opts.isTurnRunning && matchesStored && stored.compacting;
  const context =
    matchesStored && stored.context !== undefined && stored.context !== null
      ? stored.context
      : undefined;

  let cache: MainSessionCacheStatus;
  if (opts.isTurnRunning) {
    cache = { state: "working" };
  } else if (isSwitching) {
    cache = { state: "switching" };
  } else if (opts.sessionId === null) {
    cache = { state: "new" };
  } else if (
    matchesStored &&
    stored.cache !== undefined &&
    stored.cache !== null
  ) {
    // Re-evaluate provider-reported expiry against current time so expired caches never report warm.
    if (stored.cache.expiresAt !== undefined) {
      const endMs = Date.parse(stored.cache.expiresAt);
      if (Number.isFinite(endMs)) {
        const leftMinutes = Math.floor((endMs - now.getTime()) / 60_000);
        const warning = stored.cache.ttlMs === 300_000 ? 1 : 5;
        const state: CacheWarmthState =
          endMs <= now.getTime()
            ? "expired"
            : leftMinutes <= warning
              ? "expiring"
              : "warm";
        cache = { ...stored.cache, state };
      } else {
        cache = { state: "unknown" };
      }
    } else {
      const completed = Date.parse(stored.cache.completedAt ?? "");
      const elapsed = Number.isFinite(completed)
        ? Math.max(0, (now.getTime() - completed) / 60_000)
        : Number.NaN;
      const estimate = stored.cache.forecast?.findLast(
        (step) => elapsed >= step.minute
      );
      cache = estimate
        ? { ...stored.cache, state: estimate.state }
        : stored.cache;
    }
  } else {
    cache = { state: "unknown" };
  }

  return {
    cache,
    compacting,
    ...(context !== undefined ? { context } : {}),
    ...(display.effort !== undefined ? { effort: display.effort } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(pendingSwitch !== undefined ? { pendingSwitch } : {}),
    ...(driver !== undefined ? { provider: driver } : {}),
    ...(display.providerName !== undefined
      ? { providerName: display.providerName }
      : {}),
    working: opts.isTurnRunning,
  };
}
