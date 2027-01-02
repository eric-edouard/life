import type { ModelSelection } from "../../../core/model-selection";
import { settings } from "../../../core/settings";
import type { Agent, RunEnd, Usage } from "../../contracts/contract";
import type { T3ApprovalBridge } from "./t3-approval-bridge";
import type { T3Client } from "./t3-client";
import {
  createSuggestionWaiter,
  mergedTurnEndOf,
  readQuietProjection,
} from "./t3-turn-lifecycle";
import type { createMainSessionStatusTracker } from "./t3-turn-status";

export interface T3TurnFinishContext {
  deps: {
    holdRecipients: (
      threadId: string,
      recipients: readonly string[] | null | undefined
    ) => boolean | undefined;
    promptSuggestionWaitMs?: number;
    quietReadLimitMs?: number;
  };
  dirtyThreads: Set<string>;
  lastKnownRuns: Map<string, string>;
  observed: (what: string) => (error: unknown) => void;
  r: { client: T3Client };
  stopLeftTasks: (client: T3Client, threadId: string) => Promise<boolean>;
  suggestionAborts: Map<string, () => void>;
  unconfirmed: Map<string, string>;
  unload: (client: T3Client, threadId: string) => Promise<boolean>;
  unloading: Map<string, Promise<void>>;
}

export interface T3TurnFinishInput {
  access: unknown;
  agent: Agent;
  approvalBridge?: T3ApprovalBridge;
  cleanup: () => Promise<void>;
  completedRunId: string | undefined;
  ctx: T3TurnFinishContext;
  doneUsages: Usage[];
  end: RunEnd;
  ended: PromiseWithResolvers<RunEnd>;
  followersCount: number;
  isStopping: boolean;
  modelSelection: ModelSelection;
  onPromptSuggestion: ((suggestion: string) => void) | undefined;
  setOnPostTurnRun: (cb: (() => void) | undefined) => void;
  statusTracker: ReturnType<typeof createMainSessionStatusTracker> | undefined;
  tasks: { hasAny: () => boolean; unlink: () => void; usd: () => number };
  threadId: string;
  turnRunIds: Set<string>;
  unfollow: (() => void) | undefined;
}

/**
 * Coordinates post-turn teardown on a T3 thread: isolated cleanup or MCP door disarming, quiet-projection warm check,
 * optional main-session prompt-suggestion wait, and unload when the thread is not cleanly quiescent.
 */
export function finishT3TurnTeardown(input: T3TurnFinishInput): void {
  const {
    access,
    agent,
    approvalBridge,
    cleanup,
    completedRunId,
    ctx,
    doneUsages,
    end,
    ended,
    followersCount,
    isStopping,
    modelSelection,
    onPromptSuggestion,
    setOnPostTurnRun,
    statusTracker,
    tasks,
    threadId,
    turnRunIds,
    unfollow,
  } = input;
  const { deps, observed, r, suggestionAborts, unload, unloading } = ctx;
  const settledCompleted =
    end.ok && completedRunId !== undefined
      ? new Set([completedRunId])
      : undefined;
  statusTracker?.settle(settledCompleted, completedRunId);

  if (access !== undefined && access !== null) {
    unfollow?.();
    tasks.unlink();
    const done = cleanup()
      .catch((error: unknown) => {
        if (agent.assignmentId !== undefined)
          ctx.unconfirmed.set(agent.assignmentId, threadId);
        observed("isolated cleanup")(error);
      })
      .finally(() => {
        unloading.delete(threadId);
        ended.resolve(
          mergedTurnEndOf(end, followersCount, doneUsages, tasks.usd())
        );
      });
    unloading.set(threadId, done);
    return;
  }

  let sawUnexpectedPostTurnRun = false;
  // Only completed non-continuation main-session turns on drivers that emit suggestions wait briefly;
  // Pi emits no prompt suggestions, continuation runs emit none, and non-main turns never sample (patch 0010).
  const waitForSuggestion =
    agent.isMainSession === true &&
    modelSelection.instanceId !== "pi" &&
    settings().agentService?.promptSuggestions !== false &&
    end.ok &&
    followersCount === 1 &&
    completedRunId !== undefined &&
    onPromptSuggestion !== undefined;
  const awaitSuggestion = createSuggestionWaiter({
    client: r.client,
    completedRunId,
    observed,
    onPromptSuggestion,
    setOnPostTurnRun: (cb) => {
      setOnPostTurnRun(
        cb
          ? () => {
              sawUnexpectedPostTurnRun = true;
              cb();
            }
          : undefined
      );
    },
    suggestionAborts,
    threadId,
    unfollow: () => unfollow?.(),
    waitForSuggestion,
    waitMs: deps.promptSuggestionWaitMs ?? 5000,
  });
  // Disarm host MCP doors immediately (aborting any open relay and reporting quiescence), then keep a healthy
  // full-power turn warm when nothing of it is left (workers keep T3's 2-minute idle timeout; main keeps 20 min).
  // Only a turn that left something, or may have, is stopped, then unloaded: a stop right after a run rewrites it
  // as interrupted, and T3 then drops the compacted copy it is making beside the session (28 Dec 2026).
  const done = (
    r.client.disarmMcpDoors
      ? r.client.disarmMcpDoors(threadId).catch((error: unknown) => {
          observed("disarm host mcp")(error);
          ctx.dirtyThreads.add(threadId);
          return { hadStrayWhileDisarmed: true, inFlightAtDisarm: 1 };
        })
      : Promise.resolve({ hadStrayWhileDisarmed: false, inFlightAtDisarm: 0 })
  )
    .then(async (quiescence) => {
      await approvalBridge?.close();
      const sessionApproved =
        approvalBridge?.usedSessionApproval() ?? new Set<string>();
      const isClean = () =>
        agent.power === "full" &&
        agent.pluginChat === undefined &&
        sessionApproved.size === 0 &&
        end.ok &&
        !isStopping &&
        quiescence.inFlightAtDisarm === 0 &&
        !quiescence.hadStrayWhileDisarmed &&
        !sawUnexpectedPostTurnRun &&
        !ctx.dirtyThreads.has(threadId);
      const stopLeft = async () => {
        if (!(await ctx.stopLeftTasks(r.client, threadId))) {
          // Not stopped: unloading ends it, with no wait for a suggestion.
          suggestionAborts.get(threadId)?.();
        }
        tasks.unlink();
        deps.holdRecipients(threadId, undefined);
      };
      const readQuiet = async () =>
        completedRunId !== undefined && isClean()
          ? await readQuietProjection({
              client: r.client,
              observed,
              quietReadLimitMs: deps.quietReadLimitMs ?? 5000,
              threadId,
              turnRunIds,
            })
          : undefined;
      // What it left is stopped now, before the suggestion's wait: a command still running could act meanwhile.
      const hasLeft = tasks.hasAny() || (await readQuiet()) === undefined;
      if (hasLeft) {
        await stopLeft();
      }
      await awaitSuggestion();
      // Read again last, once the suggestion's wait is over: T3's projection says what is still under way. A read
      // that fails keeps nothing.
      const quietProjection = hasLeft ? undefined : await readQuiet();
      if (
        completedRunId !== undefined &&
        quietProjection !== undefined &&
        isClean()
      ) {
        statusTracker?.persistQuietProjection(
          quietProjection,
          settledCompleted,
          completedRunId
        );
        ctx.lastKnownRuns.set(threadId, completedRunId);
        deps.holdRecipients(threadId, undefined);
        return;
      }
      if (!hasLeft) {
        await stopLeft();
      }
      await unload(r.client, threadId);
      for (const tid of sessionApproved) {
        if (tid !== threadId) {
          await unload(r.client, tid);
        }
      }
    })
    .finally(() => {
      if (unloading.get(threadId) === done) {
        unloading.delete(threadId);
      }
    });
  unloading.set(threadId, done);
  ended.resolve(mergedTurnEndOf(end, followersCount, doneUsages, tasks.usd()));
}
