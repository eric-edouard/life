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
import { agentToolUrlsOf } from "../../../core/agent-tool-wire";
import { clock } from "../../../core/clock";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import type { ModelSelection } from "../../../core/model-selection";
import { AGENT_SERVICE_MAIN_SESSION_STATUS } from "../../../core/paths";
import { writePrivate } from "../../../core/secret";
import { readPreferences, settings } from "../../../core/settings";
import type {
  Agent,
  Run,
  RunEnd,
  Update,
  Usage,
} from "../../contracts/contract";
import { PrePromptCancelled, SessionLive } from "../../contracts/contract";
import { isReadingThisLife } from "../connector-reads";
import { TURN_CREDENTIAL_PREFIX } from "../session-tool-credentials";
import type { inTurnSpendingStop, runningUsdOf } from "../spending-in-turn";
import { MAIN_THREAD, READS_THREAD } from "../tool-guard";
import type { T3Client } from "./t3-client";
import { T3CallFailed } from "./t3-client";
import { delegatedTasksOf } from "./t3-delegated-tasks";
import { runFollowerOf, runUsageOf } from "./t3-run-events";
import type { T3Server } from "./t3-server";
import { whyNotKeptWarm } from "./t3-warm-session";
import type { T3Projection, T3StreamItem, T3Subagent } from "./t3-wire";
import {
  IS_RUN_END,
  T3ProviderThread,
  T3ProviderTurn,
  T3Run,
  T3TurnItem,
  t3RowsOf,
} from "./t3-wire";

// One Life turn executed on an embedded T3 thread: thread selection, host instructions, tool/recipient arming,
// message dispatch or thread launch, run & delegated-task stream following, spending stop steering, post-turn
// prompt-suggestion waiting, and cleanup/unloading.

/** Marker key held in `turn-recipients.json` once any scoped turn runs, until T3 restarts. No T3 thread id matches it. */
const SCOPED_TURN_RAN = "life:scoped-turn-ran";

const whyOf = (error: unknown) => errorOf(error).error;
const linkOf = (threadId: string) => `t3-thread:${threadId}`;

/** The last instructions revision this process gave T3: each turn's is later than any before, across restarts too. */
let lastRevision = 0;
const nextRevision = () => {
  lastRevision = Math.max(lastRevision + 1, clock().getTime());
  return lastRevision;
};

/** Monotonic main-session turn counter so a late post-turn refresh never overwrites a newer main-session turn's status. */
let mainSessionStatusSeq = 0;

const latestRunIdOf = (runs: Iterable<T3Run>) =>
  [...runs].toSorted((a, b) => a.ordinal - b.ordinal).at(-1)?.id;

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
  agentId: string;
  /** Ends the run now, with `end`, whatever T3 says next (its server lost). */
  cut: (end: RunEnd) => void;
  /** Whether the turn waits for a task's result, no run of it under way. */
  isWaiting: () => boolean;
  /** Marks `messageId` as a steer dispatched into an active run so any queued follow-up run T3 creates for it is followed. */
  noteSteered: (messageId: string) => void;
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
    keepAwake: boolean;
    promptSuggestions: boolean;
  };
}

export interface T3TurnContext {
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

// A thread resumes only at its own kind: a read-only turn's (`READS_THREAD`), which the send guard holds to Life's
// tools alone (`readsRefusalOf`), or a main-session thread (`MAIN_THREAD`), which T3's patch 0010 allows prompt
// suggestions on; a new one of either kind is named so.
function resolveT3ThreadId(
  agent: Pick<Agent, "isMainSession" | "power">,
  ref: string | null,
  isNew: boolean | undefined,
  newId: () => string
): string {
  const isReads = agent.power === "reads";
  const isMain = agent.isMainSession === true;
  const prefix = isReads ? READS_THREAD : isMain ? MAIN_THREAD : "";
  const matchesKind = (id: string) =>
    isReads
      ? id.startsWith(READS_THREAD)
      : isMain
        ? id.startsWith(MAIN_THREAD)
        : !id.startsWith(READS_THREAD) && !id.startsWith(MAIN_THREAD);
  return ref !== null && isNew !== true && matchesKind(ref)
    ? ref
    : `${prefix}${newId()}`;
}

function armManagedT3Turn(
  deps: Pick<T3TurnDeps, "holdRecipients" | "holdTurnSession">,
  agent: Agent,
  threadId: string
): void {
  // A managed turn's revocable credential alone reaches Life's tools; a permanent key records nothing.
  if (!agent.agentToolConnection.key.startsWith(TURN_CREDENTIAL_PREFIX)) {
    return;
  }
  // The turn names its thread before T3 is handed the prompt: a launch whose reply is lost still leaves its acts a turn.
  let isHeld = false;
  try {
    isHeld = deps.holdTurnSession(agent.id, threadId);
  } catch (error) {
    throw new PrePromptCancelled(
      `the turn's thread was not recorded: ${whyOf(error)}`
    );
  }
  if (!isHeld) {
    throw new PrePromptCancelled("no open turn to name its thread");
  }
  // A limit the hook can't read would let a delegated task past it: no turn starts without it.
  // An unnamed thread reads as an unlinked child, refused every delegation while a limit holds.
  // A scoped turn also holds a sentinel key until T3 restarts: T3 stops its tasks after the Stop returns and only
  // logs a failed one, so a child may outlive it even if an unscoped turn later reuses this thread.
  if (
    deps.holdRecipients(threadId, agent.recipients ?? null) === false ||
    (agent.recipients !== undefined &&
      deps.holdRecipients(SCOPED_TURN_RAN, []) === false)
  ) {
    throw new PrePromptCancelled("the turn's recipients were not recorded");
  }
}

async function dispatchT3TurnMessage(
  ctx: Pick<
    T3TurnContext,
    "projectId" | "projectTitle" | "r" | "retitle" | "title" | "titles"
  >,
  params: {
    agentFolder: string;
    messageId: string;
    modelSelection: ModelSelection;
    ref: string | null;
    text: string;
    threadId: string;
  }
): Promise<void> {
  const { agentFolder, messageId, modelSelection, ref, text, threadId } =
    params;
  if (threadId === ref) {
    ctx.retitle(ctx.r.client, threadId, ctx.title);
    await ctx.r.client.dispatch({
      attachments: [],
      createdBy: "user",
      creationSource: "server",
      dispatchMode: { type: "start_immediately" },
      messageId,
      modelSelection,
      text,
      threadId,
      type: "message.dispatch",
    });
    return;
  }
  if (!ctx.r.projects.has(ctx.projectId)) {
    await ctx.r.client.createProject(
      ctx.projectId,
      ctx.projectTitle,
      agentFolder
    );
    ctx.r.projects.add(ctx.projectId);
  }
  await ctx.r.client.launch({
    generateTitle: false,
    initialMessage: { attachments: [], messageId, text },
    interactionMode: "default",
    modelSelection,
    projectId: ctx.projectId,
    runtimeMode: "full-access",
    threadId,
    title: ctx.title,
    workspaceStrategy: { type: "root" },
  });
  ctx.titles.set(threadId, ctx.title);
}

function mergedTurnEndOf(
  end: RunEnd,
  followersCount: number,
  doneUsages: Usage[],
  delegatedUsd: number
): RunEnd {
  // The turn's usage is every run's of its thread; what its delegated tasks cost goes with it, recorded once.
  const { usage: lastUsage, ...rest } = end;
  const usage = followersCount > 1 ? runUsageOf(doneUsages) : lastUsage;
  if (delegatedUsd <= 0) {
    return { ...rest, ...(usage ? { usage } : {}) };
  }
  return {
    ...rest,
    usage: {
      ...(usage ?? {
        contextFirst: null,
        contextLast: null,
        tokensCached: 0,
        tokensIn: 0,
        tokensOut: 0,
      }),
      delegatedUsd,
    },
  };
}

function createSuggestionWaiter(opts: {
  client: T3Client;
  completedRunId: string | undefined;
  observed: (what: string) => (error: unknown) => void;
  onPromptSuggestion: ((suggestion: string) => void) | undefined;
  setOnPostTurnRun: (cb: (() => void) | undefined) => void;
  suggestionAborts: Map<string, () => void>;
  threadId: string;
  unfollow: () => void;
  waitForSuggestion: boolean;
  waitMs: number;
}): () => Promise<void> {
  const {
    client,
    completedRunId,
    observed,
    onPromptSuggestion,
    setOnPostTurnRun,
    suggestionAborts,
    threadId,
    unfollow,
    waitForSuggestion,
    waitMs,
  } = opts;
  let suggestionAborted = false;
  let abortActiveWait: (() => void) | undefined;
  const abortSuggestion = () => {
    suggestionAborted = true;
    abortActiveWait?.();
  };
  if (waitForSuggestion) {
    // Register synchronously before `stopLeftTasks` so a stop, new turn, or unexpected run cannot race past it.
    suggestionAborts.set(threadId, abortSuggestion);
    setOnPostTurnRun(abortSuggestion);
  } else {
    unfollow();
  }
  return async () => {
    if (!waitForSuggestion || suggestionAborted) {
      setOnPostTurnRun(undefined);
      if (suggestionAborts.get(threadId) === abortSuggestion) {
        suggestionAborts.delete(threadId);
      }
      if (waitForSuggestion) {
        unfollow();
      }
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      let unwatch: (() => void) | undefined;
      const done = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        setOnPostTurnRun(undefined);
        abortActiveWait = undefined;
        if (suggestionAborts.get(threadId) === abortSuggestion) {
          suggestionAborts.delete(threadId);
        }
        unwatch?.();
        unfollow();
        resolve();
      };
      abortActiveWait = done;
      const timer = setTimeout(done, waitMs);
      unwatch = client.watchPromptSuggestion(threadId, (item) => {
        if (item.kind === "ended") {
          done();
          return;
        }
        const s = item.suggestion;
        if (s !== null && s.runId === completedRunId) {
          const trimmed = s.text.trim();
          if (trimmed.length > 0) {
            try {
              onPromptSuggestion?.(trimmed);
            } catch (error) {
              observed("promptSuggestion")(error);
            }
            done();
          }
        }
      });
    });
  };
}

/** Runs one turn on a T3 thread after pre-turn readiness, selection, and unload checks have passed. */
export async function runT3Turn(
  ctx: T3TurnContext,
  input: T3TurnInput
): Promise<Run & { link: string; ref: string }> {
  const { active, deps, observed, r, suggestionAborts, unload, unloading } =
    ctx;
  const {
    agent,
    isNew,
    message,
    modelSelection,
    onPromptSuggestion,
    onUpdate,
    ref,
    signal,
  } = input;

  const threadId = resolveT3ThreadId(agent, ref, isNew, deps.newId);
  if (active.has(threadId)) {
    throw new SessionLive(`session ${threadId} runs a turn`);
  }
  // The runtime has awaited the previous unload (including its delayed snapshot).
  // Preserve trustworthy same-session context while clearing prior-turn cache; drop stale state across resets/switches.
  let lastTrustedStatus: StoredMainSessionStatus | null = null;
  let mainStatusSeq = 0;
  if (agent.isMainSession === true) {
    mainStatusSeq = ++mainSessionStatusSeq;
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
  }
  // The agent's own instructions reach its thread alone, never a file another thread reads (§1 of
  // `plan/2026-12-18-finish-t3.md`): through T3's host channel, set before the prompt goes; a turn whose
  // instructions T3 did not take never starts.
  try {
    await r.client.setInstructions({
      revision: nextRevision(),
      subject: agent.id,
      text: ctx.instructionsText,
      threadId,
    });
  } catch (error) {
    throw new PrePromptCancelled(
      `the embedded T3 server did not take the turn's instructions: ${whyOf(error)}`
    );
  }
  // Another turn may have taken the thread while the instructions were set.
  if (active.has(threadId)) {
    throw new SessionLive(`session ${threadId} runs a turn`);
  }
  armManagedT3Turn(deps, agent, threadId);

  const hostDoors = (() => {
    if (!agent.agentToolConnection.key.startsWith(TURN_CREDENTIAL_PREFIX)) {
      return undefined;
    }
    try {
      const urls = agentToolUrlsOf(
        new URL(agent.agentToolConnection.url).origin,
        agent.id
      );
      return {
        agent_service: {
          bearer: agent.agentToolConnection.key,
          url: urls.mcp,
        },
        ...(isReadingThisLife()
          ? {
              life_connector: {
                bearer: agent.agentToolConnection.key,
                url: urls.reads,
              },
            }
          : {}),
      };
    } catch {
      return undefined;
    }
  })();

  const checkNotCancelled = () => {
    if (active.has(threadId)) {
      throw new SessionLive(`session ${threadId} runs a turn`);
    }
    if (signal?.aborted === true) {
      throw new PrePromptCancelled("cancelled");
    }
  };

  const armMcpDoors = r.client.armMcpDoors;
  if (hostDoors !== undefined && armMcpDoors) {
    const armOnce = () =>
      armMcpDoors({
        armedRuns: [],
        doors: hostDoors,
        threadId,
      });
    try {
      // Arm initially with empty armedRuns (fail closed for delegated children until this turn's runId is adopted).
      await armOnce();
    } catch (error) {
      const reason = whyOf(error);
      const needsUnload =
        reason.includes("unload required") ||
        reason.includes("stray MCP traffic while disarmed");
      if (needsUnload && (await unload(r.client, threadId))) {
        checkNotCancelled();
        try {
          await r.client.setInstructions({
            revision: nextRevision(),
            subject: agent.id,
            text: ctx.instructionsText,
            threadId,
          });
        } catch (instError) {
          ctx.dirtyThreads.add(threadId);
          throw new PrePromptCancelled(
            `the embedded T3 server did not take the turn's instructions: ${whyOf(instError)}`
          );
        }
        checkNotCancelled();
        try {
          armManagedT3Turn(deps, agent, threadId);
          await armOnce();
        } catch (retryError) {
          ctx.dirtyThreads.add(threadId);
          throw new PrePromptCancelled(
            `the embedded T3 server did not arm the turn's MCP doors: ${whyOf(retryError)}`
          );
        }
      } else {
        ctx.dirtyThreads.add(threadId);
        throw new PrePromptCancelled(
          `the embedded T3 server did not arm the turn's MCP doors: ${reason}`
        );
      }
    }
  }

  const messageId = deps.newId();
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

  /** The waiting follower when a run of the turn was started (his words, the spending line), until it adopts one. */
  /** Message ids dispatched via `steer_active`, and any separate T3 runs created for them (`runId -> latest T3Run`). */
  const steeredMessages = new Set<string>();
  const queuedSteerRuns = new Map<string, T3Run>();
  const followedSteerRuns = new Set<string>();
  /** Stream events observed while an unfollowed queued steer run exists, replayed in order once its follower activates. */
  const pendingSteerItems: T3StreamItem[] = [];
  const nextQueuedSteerRun = () =>
    [...queuedSteerRuns.values()].find((run) => !followedSteerRuns.has(run.id));

  let startingFrom: number | undefined;
  /** Ends a waiting turn once no task owes it a result, no queued steer run is pending, and no run is due. */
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
      nextQueuedSteerRun() === undefined
    ) {
      finish(waiting);
    }
  };

  /** Whether the root stream's item is being heard: its end is judged once, after all of it. */
  let isHearingRoot = false;
  /** True while `onStreamItem` is replaying a full snapshot (new followers pushed mid-loop will hear it too). */
  let isHearingSnapshot = false;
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
    toolStarted,
    usdOf: (task, usage) => taskUsdOf(deps, task, usage),
  });

  let sawUnexpectedPostTurnRun = false;
  // Live projection accumulator for the main session so status is fresh during compaction/usage updates and settled
  // synchronously before `ended.resolve` or post-turn `stopLeftTasks` (`thread.stop`) can mark the run interrupted.
  const liveProviderThreads = new Map<string, T3ProviderThread>();
  const liveProviderTurns = new Map<string, T3ProviderTurn>();
  const liveRuns = new Map<string, T3Run>();
  const liveTurnItems = new Map<string, T3TurnItem>();
  let lastLiveDigest: string | undefined;

  const persistMainStatus = (
    projection: MainSessionProjectionInput,
    opts: {
      allowCache?: boolean;
      completed?: ReadonlySet<string>;
      dedupe?: boolean;
      working?: boolean;
    } = {}
  ) => {
    if (
      agent.isMainSession !== true ||
      mainStatusSeq !== mainSessionStatusSeq
    ) {
      return;
    }
    try {
      const extracted = extractMainSessionSnapshot(
        threadId,
        projection,
        modelSelection,
        {
          ...(opts.completed ? { completedRunIds: opts.completed } : {}),
          ...(opts.working === true ? { flags: { working: true } } : {}),
          localObservations: readCacheObservations(),
          previous: lastTrustedStatus,
        }
      );
      const snapshot: StoredMainSessionStatus =
        opts.allowCache === false && opts.working !== true
          ? { ...extracted, cache: { state: "unknown" }, compacting: false }
          : extracted;
      lastTrustedStatus = snapshot;
      const digest = JSON.stringify({ ...snapshot, updatedAt: "" });
      if (opts.dedupe === true && digest === lastLiveDigest) {
        return;
      }
      lastLiveDigest = digest;
      writePrivate(AGENT_SERVICE_MAIN_SESSION_STATUS, JSON.stringify(snapshot));
    } catch (error) {
      observed("mainSessionStatus")(error);
    }
  };

  const liveProjectionOf = (): MainSessionProjectionInput => ({
    providerThreads: [...liveProviderThreads.values()],
    providerTurns: [...liveProviderTurns.values()],
    runs: [...liveRuns.values()],
    turnItems: [...liveTurnItems.values()],
  });

  const finish = (end: RunEnd) => {
    if (isEnded) {
      return;
    }
    isEnded = true;
    tasks.close();
    active.delete(threadId);
    begun.reject(
      new Error(end.why ?? "the run ended before its model answered")
    );
    const turnRunIds = new Set(followers.flatMap((f) => f.runId ?? []));
    const completedRunId = followers.at(-1)?.runId;
    const settledCompleted =
      end.ok && completedRunId !== undefined
        ? new Set([completedRunId])
        : undefined;
    // Persist synchronously before `ended.resolve` so the very next read after a turn finishes sees fresh context and cache.
    // Never re-credit a prior turn's warm cache when this turn failed or ended without its own latest completed run.
    if (agent.isMainSession === true) {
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
    }
    // Only completed non-continuation main-session turns wait briefly for T3's prompt suggestion;
    // continuation runs emit no Claude suggestion and non-main turns never sample (patch 0010).
    const waitForSuggestion =
      agent.isMainSession === true &&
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
    const persistProjection = (projection: T3Projection) => {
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
    };
    /** Returns the quiet post-turn projection when nothing in the session can act by itself, else undefined. */
    const readQuietProjection = async (): Promise<T3Projection | undefined> => {
      const late = Promise.withResolvers<never>();
      // His next ask waits for this: never the client's own minute.
      const limit = setTimeout(
        () => late.reject(new Error("the thread's read took too long")),
        deps.quietReadLimitMs ?? 5000
      );
      try {
        const projection = await Promise.race([
          r.client.projection(threadId),
          late.promise,
        ]);
        const why = whyNotKeptWarm(projection, turnRunIds);
        if (why !== undefined) {
          log("agent-service.runtime", {
            runtime: "t3",
            thread: threadId,
            what: "t3.not_kept_warm",
            why,
          });
          return undefined;
        }
        return projection;
      } catch (error) {
        observed("warm session read")(error);
        return undefined;
      } finally {
        clearTimeout(limit);
      }
    };
    // Disarm host MCP doors immediately (aborting any open relay and reporting quiescence), then stop left tasks
    // and keep healthy full-power main-session turns warm when quiescent.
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
        const stopOk = await ctx.stopLeftTasks(r.client, threadId);
        tasks.unlink();
        deps.holdRecipients(threadId, undefined);
        await awaitSuggestion();
        const isClean = () =>
          agent.isMainSession === true &&
          agent.power === "full" &&
          end.ok &&
          !isStopping &&
          stopOk &&
          quiescence.inFlightAtDisarm === 0 &&
          !quiescence.hadStrayWhileDisarmed &&
          !sawUnexpectedPostTurnRun &&
          !ctx.dirtyThreads.has(threadId);
        // Read last, once the stop and the suggestion's wait are over: T3 only accepted the stop, its projection says
        // what is still under way. A read that fails keeps nothing.
        const quietProjection =
          completedRunId !== undefined && isClean()
            ? await readQuietProjection()
            : undefined;
        if (
          completedRunId !== undefined &&
          quietProjection !== undefined &&
          isClean()
        ) {
          persistProjection(quietProjection);
          ctx.lastKnownRuns.set(threadId, completedRunId);
          return;
        }
        await unload(r.client, threadId);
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
    if (isStopping || (!tasks.isOwed() && queuedRun === undefined)) {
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
      next ??=
        IS_RUN_END.has(run.status) || followers.some((f) => f.runId === run.id)
          ? undefined
          : run.id;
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
    agentId: agent.id,
    cut: finish,
    dropSteered: (id) => {
      steeredMessages.delete(id);
    },
    isWaiting: () => waiting !== undefined && runId() === undefined,
    noteSteered: (id) => {
      steeredMessages.add(id);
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

  try {
    await dispatchT3TurnMessage(ctx, {
      agentFolder: agent.folder,
      messageId,
      modelSelection,
      ref,
      text: message,
      threadId,
    });
  } catch (error) {
    active.delete(threadId);
    void r.client.disarmMcpDoors?.(threadId).catch(observed("disarm"));
    ctx.dirtyThreads.add(threadId);
    isEnded = true;
    // Refused by T3: nothing was dispatched. Lost on the way: T3 may have taken it, so it is never sent again.
    if (error instanceof T3CallFailed && error.kind === "refused") {
      throw new PrePromptCancelled(
        `the embedded T3 server refused the turn: ${error.message}`
      );
    }
    void unload(r.client, threadId);
    throw error;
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
      if (agent.isMainSession === true) {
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
          persistMainStatus(liveProjectionOf(), {
            dedupe: true,
            working: true,
          });
        } else if (item.kind === "event") {
          const e = item.event;
          if (e.type === "run.updated") {
            liveRuns.set(e.payload.id, e.payload);
          } else if (e.type === "provider-thread.updated") {
            liveProviderThreads.set(e.payload.id, e.payload);
            persistMainStatus(liveProjectionOf(), {
              dedupe: true,
              working: true,
            });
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
        }
      }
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
      if (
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
  return { ...run, link: linkOf(threadId), ref: threadId };
}
