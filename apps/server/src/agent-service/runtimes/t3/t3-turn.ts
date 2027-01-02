import type { ModelSelection } from "../../../core/model-selection";
import { readPreferences, settings } from "../../../core/settings";
import type {
  Agent,
  Run,
  RunEnd,
  Update,
  Usage,
} from "../../contracts/contract";
import { PrePromptCancelled, SessionLive } from "../../contracts/contract";
import type { inTurnSpendingStop, runningUsdOf } from "../spending-in-turn";
import { createT3ApprovalBridge } from "./t3-approval-bridge";
import type { T3Client } from "./t3-client";
import { T3CallFailed } from "./t3-client";
import { delegatedTasksOf } from "./t3-delegated-tasks";
import { runFollowerOf } from "./t3-run-events";
import type { T3Server } from "./t3-server";
import {
  createSuggestionWaiter,
  dispatchT3TurnMessage,
  mergedTurnEndOf,
  prepareT3TurnHost,
  readQuietProjection,
  resolveT3ThreadId,
} from "./t3-turn-lifecycle";
import { createMainSessionStatusTracker } from "./t3-turn-status";
import type { T3Projection, T3StreamItem, T3Subagent } from "./t3-wire";
import { IS_RUN_END, T3Run, t3RowsOf } from "./t3-wire";

// One Life turn executed on an embedded T3 thread: run & delegated-task stream following, queued steer run
// replay, spending-stop steering, and finish/cleanup coordination. Host setup/teardown lives in
// `t3-turn-lifecycle.ts` and main-session live status persistence in `t3-turn-status.ts`.

const linkOf = (threadId: string) => `t3-thread:${threadId}`;

/** Subset of `T3RuntimeDeps` needed while executing a single turn. */
export interface T3TurnDeps {
  /** Names the instances thread `threadId`'s turn may delegate to (`Agent.recipients`, read by the send guard's hook), `null` that none limits it, so the hook tells a turn's thread from a child not yet linked; `undefined` forgets it once the turn ended. False when not written. */
  holdRecipients: (
    threadId: string,
    recipients: readonly string[] | null | undefined
  ) => boolean | undefined;
  /**
   * Puts agent `agentId`'s open turn on thread `threadId` before the prompt goes (`holdTurnSession`), so a launch whose
   * reply is lost still leaves the turn naming its thread. False when it has none open.
   */
  holdTurnSession: (agentId: string, threadId: string) => boolean;
  /** Counts thread `child`'s acts under root session `root` while its task is followed; none: no longer. */
  linkRootSession: (child: string, root: string | undefined) => void;
  newId: () => string;
  /** Max time to wait after a completed main-session turn for T3's prompt suggestion before detaching (default 5 s). */
  promptSuggestionWaitMs?: number;
  /** How long the read that decides whether a session stays warm may take before it is unloaded instead (default 5 s). */
  quietReadLimitMs?: number;
  /** The in-turn spending stop of a turn under `agentToolConnection`. */
  spendingStop: typeof inTurnSpendingStop;
  /** What a running turn cost so far at its model's list price (`<instance>:<model>`). */
  usdOf: (
    instanceId: string,
    model: string,
    usage: Parameters<typeof runningUsdOf>[2]
  ) => number;
}

/** A turn under way on a thread. */
export interface ActiveT3Turn {
  isAccessCurrent?: () => boolean;
  agentId: string;
  /** Ends the run now, with `end`, whatever T3 says next (its server lost). */
  cut: (end: RunEnd) => void;
  /** Whether the turn waits for a task's result, no run of it under way. */
  isWaiting: () => boolean;
  /** Marks `messageId` as a steer dispatched into an active run so any queued follow-up run T3 creates for it is followed.
   * When `pendingAdoptionMs` is set, the turn stays alive up to that window waiting for the run or `dropSteered`. */
  noteSteered: (messageId: string, pendingAdoptionMs?: number) => void;
  /** Drops `messageId` if T3 refused the steer dispatch. */
  dropSteered: (messageId: string) => void;
  /** T3's id of the turn's run under way, once T3 named it; none while the turn waits for a task's result. */
  runId: () => string | undefined;
  /** A run of the waiting turn is being started: its end waits for that run, until `settle(false)` says none came. */
  starting: () => (isTaken: boolean) => void;
  /** Life stops the turn: it ends with its run under way, or at once while it waits for a task's result. */
  stopping: () => void;
}

/** The server this process runs, once started. */
export interface RunningT3 {
  client: T3Client;
  isSyncingSettings: boolean;
  projects: Set<string>;
  server: Pick<T3Server, "bootstrapSecret" | "exited" | "stop" | "url">;
  syncedSettings: {
    autoUpdateProviders: boolean;
    backgroundCompaction: boolean;
    hostMaxRuntimeMode?: "approval-required" | null;
    keepAwake: boolean;
    promptSuggestions: boolean;
  };
}

export interface T3TurnContext {
  unconfirmed: Map<string, string>;
  active: Map<string, ActiveT3Turn>;
  deps: T3TurnDeps;
  dirtyThreads: Set<string>;
  instructionsText: string;
  lastKnownRuns: Map<string, string>;
  observed: (what: string) => (error: unknown) => void;
  projectId: string;
  projectTitle: string;
  r: RunningT3;
  retitle: (client: T3Client, threadId: string, title: string) => void;
  steerInto: (threadId: string, text: string) => Promise<boolean>;
  stopLeftTasks: (client: T3Client, threadId: string) => Promise<boolean>;
  stopRun: (threadId: string) => Promise<void>;
  suggestionAborts: Map<string, () => void>;
  title: string;
  titles: Map<string, string>;
  unload: (client: T3Client, threadId: string) => Promise<boolean>;
  unloading: Map<string, Promise<void>>;
}

export interface T3TurnInput {
  agent: Agent;
  isNew: boolean | undefined;
  message: string;
  modelSelection: ModelSelection;
  onPromptSuggestion: ((suggestion: string) => void) | undefined;
  onUpdate: (u: Update) => void;
  ref: string | null;
  signal: AbortSignal | undefined;
}

export interface NativeT3TurnInput {
  agent: Agent;
  messageId: string;
  modelSelection: ModelSelection;
  onAdopted?: (runId: string) => void;
  onUpdate: (u: Update) => void;
  threadId: string;
}

export interface NativeT3TurnHandle extends Run {
  /** Feeds a fetched projection snapshot into the watcher (used by the adoption-timeout check). */
  feedSnapshot: (projection: T3Projection) => void;
  /** True once a run for `messageId` has been observed or begun. */
  hasAdopted: () => boolean;
  link: string;
  ref: string;
  /** Releases an unbegun claim: stops watching, disarms MCP doors, and leaves rollback to the caller. */
  release: (reason: string) => Promise<void>;
}

/**
 * What a delegated task's usage costs: at the T3 instance (else driver) that ran it and the model it ran; an unpriced
 * one at the dearest row (`runningUsdOf`, never free).
 */
const taskUsdOf = (
  deps: Pick<T3TurnDeps, "usdOf">,
  task: T3Subagent,
  usage: Usage
) =>
  deps.usdOf(
    task.providerInstanceId ?? task.driver ?? "unknown",
    task.executedModel ?? task.model ?? "default",
    usage
  );

/** Runs one turn on a T3 thread after pre-turn readiness, selection, and unload checks have passed. */
export async function runT3Turn(
  ctx: T3TurnContext,
  input: T3TurnInput
): Promise<Run & { link: string; ref: string }> {
  const { ref, isNew, agent } = input;
  const threadId = resolveT3ThreadId(agent, ref, isNew, ctx.deps.newId);
  const handle = await startT3TurnCore(ctx, {
    agent,
    isNew,
    message: input.message,
    messageId: agent.pluginChat?.messageId ?? ctx.deps.newId(),
    modelSelection: input.modelSelection,
    native: false,
    onPromptSuggestion: input.onPromptSuggestion,
    onUpdate: input.onUpdate,
    ref,
    signal: input.signal,
    threadId,
  });
  return {
    begun: handle.begun,
    ended: handle.ended,
    link: handle.link,
    ref: handle.ref,
  };
}

/**
 * Prepares host instructions + pre-armed root MCP doors (`armedRuns: []`) and attaches the run watcher for a native
 * T3 owner turn using `input.messageId` *before* returning so T3 can safely dispatch the owner's turn natively.
 */
export async function attachNativeT3Turn(
  ctx: T3TurnContext,
  input: NativeT3TurnInput
): Promise<NativeT3TurnHandle> {
  return await startT3TurnCore(ctx, {
    agent: input.agent,
    isNew: false,
    message: "",
    messageId: input.messageId,
    modelSelection: input.modelSelection,
    native: true,
    onAdopted: input.onAdopted,
    onPromptSuggestion: undefined,
    onUpdate: input.onUpdate,
    ref: input.threadId,
    signal: undefined,
    threadId: input.threadId,
  });
}

async function startT3TurnCore(
  ctx: T3TurnContext,
  input: {
    agent: Agent;
    isNew: boolean | undefined;
    message: string;
    messageId: string;
    modelSelection: ModelSelection;
    native: boolean;
    onAdopted?: (runId: string) => void;
    onPromptSuggestion: ((suggestion: string) => void) | undefined;
    onUpdate: (u: Update) => void;
    ref: string | null;
    signal: AbortSignal | undefined;
    threadId: string;
  }
): Promise<NativeT3TurnHandle> {
  const { active, deps, observed, r, suggestionAborts, unload, unloading } =
    ctx;
  const {
    agent,
    isNew,
    message,
    messageId,
    modelSelection,
    native,
    onAdopted,
    onPromptSuggestion,
    onUpdate,
    ref,
    signal,
    threadId,
  } = input;

  if (active.has(threadId)) {
    throw new SessionLive(`session ${threadId} runs a turn`);
  }
  // The runtime has awaited the previous unload (including its delayed snapshot).
  const statusTracker =
    agent.isMainSession === true
      ? createMainSessionStatusTracker({
          isNew,
          modelSelection,
          observed,
          threadId,
        })
      : undefined;

  const access = agent.isolated?.arm(threadId, modelSelection.model, signal);
  const cleanup = async () => {
    if (agent.assignmentId !== undefined)
      ctx.unconfirmed.set(agent.assignmentId, threadId);
    access?.close();
    await r.client.disarmMcpDoors?.(threadId).catch(observed("disarm"));
    deps.holdRecipients(threadId, undefined);
    ctx.titles.delete(threadId);
    if (
      (await unload(r.client, threadId)) &&
      agent.assignmentId !== undefined &&
      ctx.unconfirmed.get(agent.assignmentId) === threadId
    )
      ctx.unconfirmed.delete(agent.assignmentId);
  };
  const hostDoors = await prepareT3TurnHost(
    {
      active,
      client: r.client,
      deps,
      dirtyThreads: ctx.dirtyThreads,
      instructionsText: ctx.instructionsText,
      unload,
    },
    { agent, signal, threadId, isolatedDoor: access?.door }
  ).catch(async (error: unknown) => {
    if (access) await cleanup();
    throw error;
  });

  const begun = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<RunEnd>();
  // A run that ends before its model answers rejects `begun`; its caller reads `ended` for why.
  begun.promise.catch(observed("begun"));
  const spending = deps.spendingStop(agent.agentToolConnection);
  let stopLineAt: number | undefined;
  let isSteeringLine = false;
  let toolsStarted = 0;
  let isEnded = false;
  let unfollow: (() => void) | undefined;
  /** Active only during the brief post-turn prompt-suggestion window: aborts if T3 starts any unexpected run. */
  let onPostTurnRun: (() => void) | undefined;
  /** What the turn's finished runs cost, and with its run under way so far (each task's apart, `tasks.usd()`). */
  let doneUsd = 0;
  let ownUsd = 0;
  /** What each finished run of the turn used. */
  const doneUsages: Usage[] = [];
  /** The last run's end, while a task still owes the turn its result: T3 delivers it in a run of this turn. */
  let waiting: RunEnd | undefined;
  let isStopping = false;
  /** The turn's runs on its thread: the one its message started, then each T3 started to deliver a task's result. */
  const followers: ReturnType<typeof runFollowerOf>[] = [];

  /** Hears the turn's whole cost (its tasks' with it): past the stop's line, the line goes in, once. */
  const spend = () => {
    if (agent.pluginChat) return;
    spending
      .heard(ownUsd + tasks.usd())
      // Reports heard together share one answer: the line goes in once.
      .then(async (line) => {
        if (
          line === undefined ||
          stopLineAt !== undefined ||
          isSteeringLine ||
          isEnded
        ) {
          return;
        }
        const at = toolsStarted;
        isSteeringLine = true;
        try {
          // The calls past the line count from the line the agent was given, never one it wasn't.
          const steered = await ctx.steerInto(threadId, line);
          if (steered) {
            stopLineAt = at;
          }
        } finally {
          isSteeringLine = false;
        }
      })
      .catch(observed("spending line"));
  };
  const toolStarted = () => {
    toolsStarted += 1;
    if (
      stopLineAt !== undefined &&
      toolsStarted - stopLineAt > readPreferences().callsPastSpendingStop
    ) {
      ctx.stopRun(threadId).catch(observed("spending stop"));
    }
  };

  /** The run under way, none while the turn waits for a task's result. */
  const runId = () => {
    const f = followers.at(-1);
    return f && !f.ended ? f.runId : undefined;
  };

  /** Message ids dispatched via `steer_active`, and any separate T3 runs created for them (`runId -> latest T3Run`). */
  const steeredMessages = new Set<string>();
  /** Steered admissions still awaiting a matching `T3Run` (`userMessageId === id`), `dropSteered`, or timer expiry. */
  const pendingSteeredAdoptions = new Map<string, Timer>();
  const queuedSteerRuns = new Map<string, T3Run>();
  const followedSteerRuns = new Set<string>();
  /** Stream events observed while an unfollowed queued steer run exists, replayed in order once its follower activates. */
  const pendingSteerItems: T3StreamItem[] = [];
  const nextQueuedSteerRun = () =>
    [...queuedSteerRuns.values()].find((run) => !followedSteerRuns.has(run.id));
  const clearPendingSteered = (id: string) => {
    const timer = pendingSteeredAdoptions.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      pendingSteeredAdoptions.delete(id);
    }
  };
  const clearAllPendingSteered = () => {
    for (const timer of pendingSteeredAdoptions.values()) {
      clearTimeout(timer);
    }
    pendingSteeredAdoptions.clear();
  };

  let startingFrom: number | undefined;
  /** Ends a waiting turn once no task owes it a result, no queued steer run or pending steered admission remains, and no run is due. */
  const endIfOwedNothing = () => {
    if (
      startingFrom !== undefined &&
      followers.slice(startingFrom).some((f) => f.runId !== undefined)
    ) {
      startingFrom = undefined;
    }
    if (
      waiting &&
      startingFrom === undefined &&
      followers.at(-1)?.runId === undefined &&
      !tasks.isOwed() &&
      nextQueuedSteerRun() === undefined &&
      pendingSteeredAdoptions.size === 0
    ) {
      finish(waiting);
    }
  };

  /** Whether the root stream's item is being heard: its end is judged once, after all of it. */
  let isHearingRoot = false;
  /** True while `onStreamItem` is replaying a full snapshot (new followers pushed mid-loop will hear it too). */
  let isHearingSnapshot = false;
  const approvalBridge = createT3ApprovalBridge({
    ...(agent.assignmentId !== undefined
      ? { assignmentId: agent.assignmentId }
      : {}),
    client: r.client,
    native,
    source: agent.isMainSession === true ? "ask_life" : "worker",
    ...(agent.turnId !== undefined ? { turnId: agent.turnId } : {}),
  });

  const tasks = delegatedTasksOf({
    ...(agent.turnId !== undefined ? { turnId: agent.turnId } : {}),
    changed: () => {
      if (!isHearingRoot) {
        endIfOwedNothing();
      }
    },
    client: r.client,
    heard: spend,
    linked: (child, isLinked) =>
      deps.linkRootSession(child, isLinked ? threadId : undefined),
    onChildStream: (childThreadId, item) =>
      approvalBridge.hear(childThreadId, item),
    toolStarted,
    usdOf: (task, usage) => taskUsdOf(deps, task, usage),
  });

  let sawUnexpectedPostTurnRun = false;

  const finish = (end: RunEnd) => {
    if (isEnded) {
      return;
    }
    isEnded = true;
    clearAllPendingSteered();
    tasks.close();
    active.delete(threadId);
    begun.reject(
      new Error(
        agent.pluginChat
          ? "Chat ended."
          : (end.why ?? "the run ended before its model answered")
      )
    );
    const turnRunIds = new Set(followers.flatMap((f) => f.runId ?? []));
    const completedRunId = followers.at(-1)?.runId;
    const settledCompleted =
      end.ok && completedRunId !== undefined
        ? new Set([completedRunId])
        : undefined;
    statusTracker?.settle(settledCompleted, completedRunId);

    if (access) {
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
            mergedTurnEndOf(end, followers.length, doneUsages, tasks.usd())
          );
        });
      unloading.set(threadId, done);
      return;
    }
    // Only completed non-continuation main-session turns on drivers that emit suggestions wait briefly;
    // Pi emits no prompt suggestions, continuation runs emit none, and non-main turns never sample (patch 0010).
    const waitForSuggestion =
      agent.isMainSession === true &&
      modelSelection.instanceId !== "pi" &&
      settings().agentService?.promptSuggestions !== false &&
      end.ok &&
      followers.length === 1 &&
      completedRunId !== undefined &&
      onPromptSuggestion !== undefined;
    const awaitSuggestion = createSuggestionWaiter({
      client: r.client,
      completedRunId,
      observed,
      onPromptSuggestion,
      setOnPostTurnRun: (cb) => {
        onPostTurnRun = cb
          ? () => {
              sawUnexpectedPostTurnRun = true;
              cb();
            }
          : undefined;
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
        await approvalBridge.close();
        const sessionApproved = approvalBridge.usedSessionApproval();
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
    ended.resolve(
      mergedTurnEndOf(end, followers.length, doneUsages, tasks.usd())
    );
  };

  /** A run of the turn ended: keep following if a delegated task owes a result or a steered message was queued as its own run. */
  const runEnded = (end: RunEnd) => {
    doneUsd = ownUsd;
    if (end.usage) {
      doneUsages.push(end.usage);
    }
    const queuedRun = nextQueuedSteerRun();
    if (
      isStopping ||
      (!tasks.isOwed() &&
        queuedRun === undefined &&
        pendingSteeredAdoptions.size === 0)
    ) {
      finish(end);
      return;
    }
    waiting = end;
    if (queuedRun !== undefined) {
      followedSteerRuns.add(queuedRun.id);
      const follower = followRun((run: T3Run) => run.id === queuedRun.id);
      // Outside a snapshot (which the live `followers` loop will feed to this follower next),
      // replay the observed run row and any buffered events so early words or terminal status are never dropped.
      if (!isHearingSnapshot) {
        const replay = pendingSteerItems.slice();
        if (nextQueuedSteerRun() === undefined) {
          pendingSteerItems.length = 0;
        }
        // Bind the run non-terminally first so buffered words/usage replay before any terminal status ends the follower.
        follower.hear({
          event: {
            payload: IS_RUN_END.has(queuedRun.status)
              ? { ...queuedRun, status: "running" }
              : queuedRun,
            type: "run.updated",
          },
          kind: "event",
          sequence: 0,
        });
        for (const buffered of replay) {
          if (follower.ended) break;
          follower.hear(buffered);
        }
        if (!follower.ended && IS_RUN_END.has(queuedRun.status)) {
          follower.hear({
            event: { payload: queuedRun, type: "run.updated" },
            kind: "event",
            sequence: 0,
          });
        }
      } else if (nextQueuedSteerRun() === undefined) {
        pendingSteerItems.length = 0;
      }
      return;
    }
    let next: string | undefined;
    followRun((run: T3Run) => {
      const isSteeredPending =
        steeredMessages.has(run.userMessageId) &&
        !followedSteerRuns.has(run.id);
      if (
        next === undefined &&
        (!IS_RUN_END.has(run.status) || isSteeredPending) &&
        !followers.some((f) => f.runId === run.id)
      ) {
        next = run.id;
        if (isSteeredPending) {
          followedSteerRuns.add(run.id);
        }
      }
      return run.id === next;
    });
  };

  /** The run whose words were published last: another run's start a new paragraph. */
  let lastWordsRun: number | undefined;
  const followRun = (of: string | ((run: T3Run) => boolean)) => {
    const n = followers.length;
    const follower = runFollowerOf(of, {
      begun: () => begun.resolve(),
      ended: runEnded,
      toolStarted,
      update: (u: Update) => {
        if (u.kind === "words") {
          const apart =
            lastWordsRun !== undefined && lastWordsRun !== n ? "\n\n" : "";
          lastWordsRun = n;
          onUpdate({ ...u, text: apart + u.text });
          return;
        }
        onUpdate(u);
      },
      used: (usage) => {
        ownUsd =
          doneUsd +
          deps.usdOf(modelSelection.instanceId, modelSelection.model, usage);
        spend();
      },
    });
    followers.push(follower);
    return follower;
  };

  followRun(messageId);
  active.set(threadId, {
    isAccessCurrent: agent.isAccessCurrent,
    agentId: agent.id,
    cut: finish,
    dropSteered: (id) => {
      steeredMessages.delete(id);
      clearPendingSteered(id);
      endIfOwedNothing();
    },
    isWaiting: () => waiting !== undefined && runId() === undefined,
    noteSteered: (id, pendingAdoptionMs) => {
      steeredMessages.add(id);
      if (pendingAdoptionMs !== undefined) {
        clearPendingSteered(id);
        const timer = setTimeout(() => {
          pendingSteeredAdoptions.delete(id);
          steeredMessages.delete(id);
          endIfOwedNothing();
        }, pendingAdoptionMs);
        timer.unref();
        pendingSteeredAdoptions.set(id, timer);
      }
    },
    runId,
    starting: () => {
      const from = followers.length - 1;
      startingFrom = from;
      return (isTaken) => {
        if (!isTaken && startingFrom === from) {
          startingFrom = undefined;
          endIfOwedNothing();
        }
      };
    },
    stopping: () => {
      isStopping = true;
      const current = runId();
      if (
        waiting &&
        (current === undefined ||
          queuedSteerRuns.get(current)?.status === "queued")
      ) {
        finish({ ...waiting, ok: false, why: "cancelled" });
      }
    },
  });

  let adopted = false;
  if (!native) {
    try {
      await dispatchT3TurnMessage(
        {
          client: r.client,
          projectId: ctx.projectId,
          projectTitle: ctx.projectTitle,
          projects: r.projects,
          retitle: ctx.retitle,
          title: ctx.title,
          titles: ctx.titles,
        },
        {
          stillAllowed: () =>
            agent.isAccessCurrent?.() !== false &&
            agent.pluginChat?.stillAllowed() !== false &&
            signal?.aborted !== true,
          agentFolder: agent.folder,
          attachments: agent.pluginChat?.attachments,
          messageId,
          modelSelection,
          ref,
          runtimeMode:
            settings().agentAccess === "ask"
              ? "approval-required"
              : "full-access",
          text: message,
          threadId,
        }
      );
    } catch (error) {
      active.delete(threadId);
      if (access) await cleanup();
      else void r.client.disarmMcpDoors?.(threadId).catch(observed("disarm"));
      ctx.dirtyThreads.add(threadId);
      isEnded = true;
      // Refused by T3: nothing was dispatched. Lost on the way: T3 may have taken it, so it is never sent again.
      if (error instanceof T3CallFailed && error.kind === "refused") {
        throw new PrePromptCancelled(
          `the embedded T3 server refused the turn: ${error.message}`
        );
      }
      if (!access) void unload(r.client, threadId);
      throw error;
    }
  }

  /** The runs of the turn's own message the item being heard names, before its followers hear it. */
  let messageRuns: string[] = [];
  const ownTasks = tasks.follow(
    threadId,
    (id) =>
      id !== null &&
      (messageRuns.includes(id) || followers.some((f) => f.runId === id))
  );
  const onStreamItem = (
    item: T3StreamItem | { kind: "ended"; why: string }
  ) => {
    if (isEnded) {
      // Post-turn suggestion wait: any unexpected new run or stream end aborts the wait and detaches immediately.
      if (item.kind === "ended") {
        onPostTurnRun?.();
      } else if (item.kind === "event" && item.event.type === "run.updated") {
        const incomingRunId = item.event.payload.id;
        if (!followers.some((f) => f.runId === incomingRunId)) {
          onPostTurnRun?.();
        }
      }
      return;
    }
    // A lost stream ends the turn once, whatever its runs or tasks owe (Life stops what is left).
    if (item.kind === "ended") {
      finish({
        failure: "stream",
        ok: false,
        why: `the embedded T3 server ended the thread's stream: ${item.why}`,
      });
      return;
    }
    isHearingRoot = true;
    isHearingSnapshot = item.kind === "snapshot";
    try {
      approvalBridge.hear(threadId, item);
      statusTracker?.onStreamItem(item);
      // Its tasks first, so a run's end in the same snapshot is judged on their latest rows.
      const itemRuns =
        item.kind === "snapshot"
          ? t3RowsOf(T3Run, item.projection.runs)
          : item.kind === "event" && item.event.type === "run.updated"
            ? [item.event.payload]
            : [];
      for (const run of itemRuns) {
        if (
          steeredMessages.has(run.userMessageId) ||
          queuedSteerRuns.has(run.id)
        ) {
          clearPendingSteered(run.userMessageId);
          queuedSteerRuns.set(run.id, run);
        }
      }
      if (item.kind !== "snapshot" && nextQueuedSteerRun() !== undefined) {
        pendingSteerItems.push(item);
      }
      messageRuns =
        item.kind === "snapshot"
          ? itemRuns
              .filter((run) => run.userMessageId === messageId)
              .map((run) => run.id)
          : [];
      ownTasks(item);
      // A run's end may follow the next run: each follower, one pushed while it is heard too, hears it.
      const beforeRuns = followers.flatMap((f) =>
        f.runId !== undefined ? [f.runId] : []
      );
      for (const f of followers) {
        f.hear(item);
      }
      const afterRuns = followers.flatMap((f) =>
        f.runId !== undefined ? [f.runId] : []
      );
      for (const id of afterRuns) {
        if (queuedSteerRuns.has(id)) {
          followedSteerRuns.add(id);
        }
      }
      if (afterRuns.length > 0 && !adopted) {
        adopted = true;
        const firstRun = afterRuns[0];
        if (firstRun !== undefined) onAdopted?.(firstRun);
      }
      if (
        !access &&
        hostDoors !== undefined &&
        r.client.armMcpDoors &&
        afterRuns.length > 0 &&
        (afterRuns.length !== beforeRuns.length ||
          afterRuns.some((id, idx) => id !== beforeRuns[idx]))
      ) {
        void r.client
          .armMcpDoors({
            armedRuns: afterRuns,
            doors: hostDoors,
            threadId,
            updateRunsOnly: true,
          })
          .catch(observed("sync armed runs"));
      }
      ownTasks(item);
    } finally {
      isHearingRoot = false;
      isHearingSnapshot = false;
    }
    endIfOwedNothing();
  };
  unfollow = r.client.follow(threadId, onStreamItem);

  if (signal) {
    const onAbort = () => {
      void ctx.stopRun(threadId).catch(observed("abort"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void ended.promise.finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  }
  const run: Run = { begun: begun.promise, ended: ended.promise };
  return {
    ...run,
    feedSnapshot: (projection) => {
      onStreamItem({ kind: "snapshot", projection, sequence: 0 });
    },
    hasAdopted: () => adopted,
    link: linkOf(threadId),
    ref: threadId,
    release: async (reason) => {
      if (isEnded || adopted) {
        return;
      }
      isEnded = true;
      clearAllPendingSteered();
      unfollow();
      tasks.close();
      tasks.unlink();
      active.delete(threadId);
      ctx.dirtyThreads.add(threadId);
      begun.reject(new Error(reason));
      await r.client.disarmMcpDoors?.(threadId).catch(observed("disarm"));
      deps.holdRecipients(threadId, undefined);
      void unload(r.client, threadId);
    },
  };
}
