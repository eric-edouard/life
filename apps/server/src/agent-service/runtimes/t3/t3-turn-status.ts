import { rmSync } from "node:fs";

import type {
  MainSessionProjectionInput,
  StoredMainSessionStatus,
} from "../../../agent-service-reads/main-session-status";
import {
  extractMainSessionSnapshot,
  readCacheObservations,
  readMainSessionStatus,
  sameSessionStatusForTurnStart,
} from "../../../agent-service-reads/main-session-status";
import { clock } from "../../../core/clock";
import type { ModelSelection } from "../../../core/model-selection";
import { AGENT_SERVICE_MAIN_SESSION_STATUS } from "../../../core/paths";
import { writePrivate } from "../../../core/secret";
import type { T3Projection, T3StreamItem } from "./t3-wire";
import {
  T3ProviderThread,
  T3ProviderTurn,
  T3Run,
  T3TurnItem,
  t3RowsOf,
} from "./t3-wire";

// Live projection accumulator and persistence for the main-session status file (`AGENT_SERVICE_MAIN_SESSION_STATUS`).
// Keeps context/cache status fresh during compaction/usage updates and settles synchronously before a turn ends.

/** Monotonic main-session turn counter so a late post-turn refresh never overwrites a newer main-session turn's status. */
let mainSessionStatusSeq = 0;

const latestRunIdOf = (runs: Iterable<T3Run>) =>
  [...runs].toSorted((a, b) => a.ordinal - b.ordinal).at(-1)?.id;

export interface MainSessionStatusTracker {
  onStreamItem: (item: T3StreamItem) => void;
  persistQuietProjection: (
    projection: T3Projection,
    settledCompleted: ReadonlySet<string> | undefined,
    completedRunId: string | undefined
  ) => void;
  settle: (
    settledCompleted: ReadonlySet<string> | undefined,
    completedRunId: string | undefined
  ) => void;
}

/**
 * Initializes main-session status tracking for a turn: preserves trustworthy same-session context while clearing
 * prior-turn cache, drops stale state across resets/switches, and tracks live stream projections until turn end.
 */
export function createMainSessionStatusTracker(opts: {
  isNew: boolean | undefined;
  modelSelection: ModelSelection;
  observed: (what: string) => (error: unknown) => void;
  threadId: string;
}): MainSessionStatusTracker {
  const { isNew, modelSelection, observed, threadId } = opts;
  const mainStatusSeq = ++mainSessionStatusSeq;
  let lastTrustedStatus: StoredMainSessionStatus | null = null;
  try {
    const preserved = sameSessionStatusForTurnStart(readMainSessionStatus(), {
      isNew,
      modelSelection,
      threadId,
    });
    if (preserved !== null) {
      lastTrustedStatus = preserved;
      writePrivate(
        AGENT_SERVICE_MAIN_SESSION_STATUS,
        JSON.stringify(preserved)
      );
    } else {
      rmSync(AGENT_SERVICE_MAIN_SESSION_STATUS, { force: true });
    }
  } catch (error) {
    observed("clear main session status")(error);
  }

  const liveProviderThreads = new Map<string, T3ProviderThread>();
  const liveProviderTurns = new Map<string, T3ProviderTurn>();
  const liveRuns = new Map<string, T3Run>();
  const liveTurnItems = new Map<string, T3TurnItem>();
  let lastLiveDigest: string | undefined;

  const liveProjectionOf = (): MainSessionProjectionInput => ({
    providerThreads: [...liveProviderThreads.values()],
    providerTurns: [...liveProviderTurns.values()],
    runs: [...liveRuns.values()],
    turnItems: [...liveTurnItems.values()],
  });

  const persistMainStatus = (
    projection: MainSessionProjectionInput,
    persistOpts: {
      allowCache?: boolean;
      completed?: ReadonlySet<string>;
      dedupe?: boolean;
      working?: boolean;
    } = {}
  ) => {
    if (mainStatusSeq !== mainSessionStatusSeq) {
      return;
    }
    try {
      const extracted = extractMainSessionSnapshot(
        threadId,
        projection,
        modelSelection,
        {
          ...(persistOpts.completed
            ? { completedRunIds: persistOpts.completed }
            : {}),
          ...(persistOpts.working === true ? { flags: { working: true } } : {}),
          localObservations: readCacheObservations(),
          previous: lastTrustedStatus,
        }
      );
      const snapshot: StoredMainSessionStatus =
        persistOpts.allowCache === false && persistOpts.working !== true
          ? { ...extracted, cache: { state: "unknown" }, compacting: false }
          : extracted;
      lastTrustedStatus = snapshot;
      const digest = JSON.stringify({ ...snapshot, updatedAt: "" });
      if (persistOpts.dedupe === true && digest === lastLiveDigest) {
        return;
      }
      lastLiveDigest = digest;
      writePrivate(AGENT_SERVICE_MAIN_SESSION_STATUS, JSON.stringify(snapshot));
    } catch (error) {
      observed("mainSessionStatus")(error);
    }
  };

  return {
    onStreamItem: (item) => {
      if (item.kind === "snapshot") {
        liveProviderThreads.clear();
        liveProviderTurns.clear();
        liveRuns.clear();
        liveTurnItems.clear();
        for (const t of t3RowsOf(
          T3ProviderThread,
          item.projection.providerThreads
        )) {
          liveProviderThreads.set(t.id, t);
        }
        for (const t of t3RowsOf(
          T3ProviderTurn,
          item.projection.providerTurns
        )) {
          liveProviderTurns.set(t.id, t);
        }
        for (const run of t3RowsOf(T3Run, item.projection.runs)) {
          liveRuns.set(run.id, run);
        }
        for (const ti of t3RowsOf(T3TurnItem, item.projection.turnItems)) {
          liveTurnItems.set(ti.id, ti);
        }
        persistMainStatus(liveProjectionOf(), { dedupe: true, working: true });
        return;
      }
      if (item.kind !== "event") {
        return;
      }
      const e = item.event;
      if (e.type === "run.updated") {
        liveRuns.set(e.payload.id, e.payload);
      } else if (e.type === "provider-thread.updated") {
        liveProviderThreads.set(e.payload.id, e.payload);
        persistMainStatus(liveProjectionOf(), { dedupe: true, working: true });
      } else if (e.type === "provider-turn.updated") {
        liveProviderTurns.set(e.payload.id, e.payload);
        if (e.payload.tokenUsage !== undefined) {
          persistMainStatus(liveProjectionOf(), {
            dedupe: true,
            working: true,
          });
        }
      } else if (e.type === "turn-item.updated") {
        liveTurnItems.set(e.payload.id, e.payload);
        if (e.payload.type === "compaction") {
          persistMainStatus(liveProjectionOf(), {
            dedupe: true,
            working: true,
          });
        }
      }
    },

    persistQuietProjection: (projection, settledCompleted, completedRunId) => {
      const runs = t3RowsOf(T3Run, projection.runs);
      const allowCache =
        settledCompleted !== undefined &&
        latestRunIdOf(runs) === completedRunId;
      persistMainStatus(
        {
          providerThreads: t3RowsOf(
            T3ProviderThread,
            projection.providerThreads
          ),
          providerTurns: t3RowsOf(T3ProviderTurn, projection.providerTurns),
          runs,
          turnItems: t3RowsOf(T3TurnItem, projection.turnItems),
        },
        { allowCache, completed: settledCompleted }
      );
    },

    settle: (settledCompleted, completedRunId) => {
      // Persist synchronously before `ended.resolve` so the very next read after a turn finishes sees fresh context and cache.
      // Never re-credit a prior turn's warm cache when this turn failed or ended without its own latest completed run.
      if (liveRuns.size > 0 || liveProviderThreads.size > 0) {
        const allowCache =
          settledCompleted !== undefined &&
          latestRunIdOf(liveRuns.values()) === completedRunId;
        persistMainStatus(liveProjectionOf(), {
          allowCache,
          completed: settledCompleted,
        });
      } else if (
        lastTrustedStatus !== null &&
        mainStatusSeq === mainSessionStatusSeq &&
        (lastTrustedStatus.cache?.state === "working" ||
          lastTrustedStatus.compacting)
      ) {
        try {
          const settled: StoredMainSessionStatus = {
            ...lastTrustedStatus,
            cache: { state: "unknown" },
            compacting: false,
            updatedAt: clock().toISOString(),
          };
          lastTrustedStatus = settled;
          writePrivate(
            AGENT_SERVICE_MAIN_SESSION_STATUS,
            JSON.stringify(settled)
          );
        } catch (error) {
          observed("mainSessionStatus")(error);
        }
      }
    },
  };
}
