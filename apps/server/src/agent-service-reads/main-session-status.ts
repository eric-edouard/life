import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

import { clock } from "../core/clock";
import type { ModelSelection } from "../core/model-selection";
import { AGENT_SERVICE_MAIN_SESSION_STATUS } from "../core/paths";
import type { AgentChoices } from "./agent-choices";
import { accountLabelOf, readAgentChoices } from "./agent-choices";
import { selectionOf } from "./agent-selection-read";
import type {
  CacheDisplayFlags,
  CacheWarmthState,
  LocalCacheObservations,
  MainSessionProjectionInput,
} from "./main-session-cache";
import {
  displayCacheStatus,
  MainSessionCacheStatus,
  modelMatches,
  normalizeModelId,
} from "./main-session-cache";
import type { StandingMainState } from "./standing-main-read";
import { readStandingMainState } from "./standing-main-read";

export type {
  LocalCacheObservations,
  MainSessionProjectionInput,
} from "./main-session-cache";
export {
  displayCacheStatus,
  evaluateCacheSnapshot,
  readCacheObservations,
} from "./main-session-cache";

// Main session status for the phone's session pill (`read_life_conversation`):
// extracts real context window usage (`providerThread.contextUsage`), active compaction, and prompt cache warmth
// (matching T3's `snapshot` / `displaySnapshot` eligibility and provider-reported expiry without private observations).

export const MainSessionContextUsage = z.object({
  autoCompactThreshold: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional(),
  usedTokens: z.number().int().nonnegative(),
});
export type MainSessionContextUsage = z.infer<typeof MainSessionContextUsage>;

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

const COMPACTING_STATUSES = new Set(["running", "pending", "in_progress"]);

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
