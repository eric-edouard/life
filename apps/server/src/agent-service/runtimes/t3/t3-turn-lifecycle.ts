import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { agentToolUrlsOf } from "../../../core/agent-tool-wire";
import { clock } from "../../../core/clock";
import { DATA_GIT_FLAGS, dataGitEnvOf } from "../../../core/git";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import type { ModelSelection } from "../../../core/model-selection";
import { pathInside } from "../../../core/path-inside";
import {
  AGENT_SERVICE_AGENT_FOLDERS,
  PROJECT_WORK_FOLDERS,
} from "../../../core/paths";
import { exec } from "../../../core/proc";
import type {
  Agent,
  ChatAttachment,
  RunEnd,
  Usage,
} from "../../contracts/contract";
import { PrePromptCancelled, SessionLive } from "../../contracts/contract";
import { isReadingThisLife } from "../connector-reads";
import { TURN_CREDENTIAL_PREFIX } from "../session-tool-credentials";
import {
  MAIN_THREAD,
  READS_THREAD,
  NO_TOOLS_THREAD,
  PLUGIN_READS_THREAD,
} from "../tool-guard";
import type { T3Client } from "./t3-client";
import { runUsageOf } from "./t3-run-events";
import { LIFE_THREAD_GROUP } from "./t3-thread-list";
import { whyNotKeptWarm } from "./t3-warm-session";
import type { T3Projection } from "./t3-wire";

// Pre-turn setup and post-turn teardown helpers for an embedded T3 turn: thread-id resolution, host instructions
// and MCP door arming, message dispatch / thread launch, usage merging, prompt-suggestion waiting, and quiet
// post-turn projection reads.

/** Marker key held in `turn-recipients.json` once any scoped turn runs, until T3 restarts. No T3 thread id matches it. */
const SCOPED_TURN_RAN = "life:scoped-turn-ran";

const whyOf = (error: unknown) => errorOf(error).error;

/** The last instructions revision this process gave T3: each turn's is later than any before, across restarts too. */
let lastRevision = 0;
const nextRevision = () => {
  lastRevision = Math.max(lastRevision + 1, clock().getTime());
  return lastRevision;
};

export type HostMcpDoors = {
  isolated_provider?: { bearer: string; url: string };
  agent_service?: { bearer: string; url: string };
  life_connector?: { bearer: string; url: string };
};

// A thread resumes only at its own kind: a read-only turn's (`READS_THREAD`), which the send guard holds to Life's
// tools alone (`readsRefusalOf`), or a main-session thread (`MAIN_THREAD`), which T3's patch 0010 allows prompt
// suggestions on; a new one of either kind is named so.
export function resolveT3ThreadId(
  agent: Pick<Agent, "isMainSession" | "power" | "pluginChat" | "isolated">,
  ref: string | null,
  isNew: boolean | undefined,
  newId: () => string
): string {
  if (agent.isolated) {
    if (agent.pluginChat || ref !== null)
      throw new PrePromptCancelled("Start a fresh isolated turn.", {
        reason: "isolated_unavailable",
      });
    const kind =
      agent.power === "reads"
        ? "reads"
        : agent.isMainSession === true
          ? "main"
          : "worker";
    return `life-isolated-${kind}-${newId()}`;
  }
  if (ref?.startsWith("life-isolated-") === true)
    throw new PrePromptCancelled("Start a fresh session.", {
      reason: "isolated_unavailable",
    });
  if (agent.pluginChat) {
    const { access, threadId } = agent.pluginChat;
    if (
      agent.power !== "reads" ||
      !threadId.startsWith(access ? PLUGIN_READS_THREAD : NO_TOOLS_THREAD) ||
      (ref !== null && ref !== threadId)
    )
      throw new PrePromptCancelled("Wrong chat thread.");
    return threadId;
  }
  if (
    ref !== null &&
    (ref.startsWith(NO_TOOLS_THREAD) || ref.startsWith(PLUGIN_READS_THREAD))
  )
    throw new PrePromptCancelled("Private chat thread.");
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
  deps: {
    holdRecipients: (
      threadId: string,
      recipients: readonly string[] | null | undefined
    ) => boolean | undefined;
    holdTurnSession: (agentId: string, threadId: string) => boolean;
  },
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

function hostDoorsOf(agent: Agent): HostMcpDoors | undefined {
  if (!agent.agentToolConnection.key.startsWith(TURN_CREDENTIAL_PREFIX)) {
    return undefined;
  }
  try {
    const urls = agentToolUrlsOf(
      new URL(agent.agentToolConnection.url).origin,
      agent.id
    );
    if (agent.pluginChat)
      return agent.pluginChat.access && isReadingThisLife()
        ? {
            life_connector: {
              bearer: agent.agentToolConnection.key,
              url: urls.reads,
            },
          }
        : undefined;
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
}

/**
 * Sets per-thread host instructions, binds the managed turn's session/recipients, and arms host MCP doors
 * (unloading and retrying once if T3 reports stray MCP traffic or requires an unload).
 */
export async function prepareT3TurnHost(
  ctx: {
    active: { has: (threadId: string) => boolean };
    client: T3Client;
    deps: {
      holdRecipients: (
        threadId: string,
        recipients: readonly string[] | null | undefined
      ) => boolean | undefined;
      holdTurnSession: (agentId: string, threadId: string) => boolean;
    };
    dirtyThreads: Set<string>;
    instructionsText: string;
    unload: (client: T3Client, threadId: string) => Promise<boolean>;
  },
  params: {
    agent: Agent;
    isolatedDoor?: HostMcpDoors["isolated_provider"];
    signal: AbortSignal | undefined;
    threadId: string;
  }
): Promise<HostMcpDoors | undefined> {
  const { active, client, deps, dirtyThreads, instructionsText, unload } = ctx;
  const { agent, signal, threadId } = params;

  // The agent's own instructions reach its thread alone, never a file another thread reads (§1 of
  // `plan/2026-12-18-finish-t3.md`): through T3's host channel, set before the prompt goes; a turn whose
  // instructions T3 did not take never starts.
  try {
    await client.setInstructions({
      revision: nextRevision(),
      subject: agent.id,
      text: instructionsText,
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

  if (
    agent.isolated &&
    (!params.isolatedDoor ||
      !client.armMcpDoors ||
      !client.disarmMcpDoors ||
      !client.unloadThread)
  )
    throw new PrePromptCancelled("Isolated worker support is unavailable.", {
      reason: "isolated_unavailable",
    });
  const hostDoors: HostMcpDoors | undefined = params.isolatedDoor
    ? { isolated_provider: params.isolatedDoor }
    : hostDoorsOf(agent);
  const checkNotCancelled = () => {
    if (active.has(threadId)) {
      throw new SessionLive(`session ${threadId} runs a turn`);
    }
    if (signal?.aborted === true) {
      throw new PrePromptCancelled("cancelled");
    }
  };

  const armMcpDoors = client.armMcpDoors;
  if (
    agent.pluginChat?.access === true &&
    (!hostDoors?.life_connector || !armMcpDoors)
  )
    throw new PrePromptCancelled("Life lookup is unavailable.");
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
      if (!agent.isolated && needsUnload && (await unload(client, threadId))) {
        checkNotCancelled();
        try {
          await client.setInstructions({
            revision: nextRevision(),
            subject: agent.id,
            text: instructionsText,
            threadId,
          });
        } catch (instError) {
          dirtyThreads.add(threadId);
          throw new PrePromptCancelled(
            `the embedded T3 server did not take the turn's instructions: ${whyOf(instError)}`
          );
        }
        checkNotCancelled();
        try {
          armManagedT3Turn(deps, agent, threadId);
          await armOnce();
        } catch (retryError) {
          dirtyThreads.add(threadId);
          throw new PrePromptCancelled(
            `the embedded T3 server did not arm the turn's MCP doors: ${whyOf(retryError)}`
          );
        }
      } else {
        dirtyThreads.add(threadId);
        throw new PrePromptCancelled(
          `the embedded T3 server did not arm the turn's MCP doors: ${reason}`
        );
      }
    }
  }
  return hostDoors;
}

/** A move or restore carries files, not empty folders: an agent's own folder is made again, or T3 refuses its every turn. */
function ensureAgentFolder(folder: string): void {
  if (dirname(folder) === AGENT_SERVICE_AGENT_FOLDERS) {
    mkdirSync(folder, { recursive: true });
  }
}

/** Restored one-off project folders lack `.git` (exports skip it, life#1607); give one a fresh repo on start. */
async function ensureProjectGitRepo(folder: string): Promise<void> {
  const rel = pathInside(PROJECT_WORK_FOLDERS, folder);
  if (
    rel === null ||
    rel === "" ||
    !existsSync(folder) ||
    existsSync(join(folder, ".git"))
  ) {
    return;
  }
  const init = await exec(
    ["git", "-C", folder, ...DATA_GIT_FLAGS, "init", "-q"],
    {
      env: dataGitEnvOf(),
      timeout: 10_000,
    }
  );
  if (init.code !== 0 || init.timedOut) {
    log("agent-service.project-git-init", {
      error: init.stderr.trim(),
      folder,
      timedOut: init.timedOut,
    });
  }
}

export async function dispatchT3TurnMessage(
  ctx: {
    client: T3Client;
    projectId: string;
    projectTitle: string;
    projects: Set<string>;
    retitle: (client: T3Client, threadId: string, title: string) => void;
    title: string;
    titles: Map<string, string>;
  },
  params: {
    stillAllowed?: () => boolean;
    agentFolder: string;
    attachments?: readonly ChatAttachment[];
    messageId: string;
    modelSelection: ModelSelection;
    ref: string | null;
    runtimeMode?: "approval-required" | "full-access";
    text: string;
    threadId: string;
  }
): Promise<void> {
  const { agentFolder, messageId, modelSelection, ref, text, threadId } =
    params;
  const runtimeMode = params.runtimeMode ?? "full-access";
  const attachments = params.attachments ?? [];
  ensureAgentFolder(agentFolder);
  if (threadId === ref) {
    if (params.stillAllowed && !params.stillAllowed())
      throw new PrePromptCancelled("Chat unavailable.");
    ctx.retitle(ctx.client, threadId, ctx.title);
    await ctx.client.setRuntimeMode?.(threadId, runtimeMode);
    await ctx.client.dispatch({
      attachments,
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
  if (!ctx.projects.has(ctx.projectId)) {
    await ensureProjectGitRepo(agentFolder);
    await ctx.client.createProject(
      ctx.projectId,
      ctx.projectTitle,
      agentFolder
    );
    ctx.projects.add(ctx.projectId);
  }
  if (params.stillAllowed && !params.stillAllowed())
    throw new PrePromptCancelled("Chat unavailable.");
  await ctx.client.launch({
    generateTitle: false,
    group: LIFE_THREAD_GROUP,
    initialMessage: { attachments, messageId, text },
    interactionMode: "default",
    modelSelection,
    projectId: ctx.projectId,
    runtimeMode,
    threadId,
    title: ctx.title,
    workspaceStrategy: { type: "root" },
  });
  ctx.titles.set(threadId, ctx.title);
}

export function mergedTurnEndOf(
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

export function createSuggestionWaiter(opts: {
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

/** Returns the quiet post-turn projection when nothing in the session can act by itself, else undefined. */
export async function readQuietProjection(opts: {
  client: T3Client;
  observed: (what: string) => (error: unknown) => void;
  quietReadLimitMs: number;
  threadId: string;
  turnRunIds: ReadonlySet<string>;
}): Promise<T3Projection | undefined> {
  const { client, observed, quietReadLimitMs, threadId, turnRunIds } = opts;
  const late = Promise.withResolvers<never>();
  // His next ask waits for this: never the client's own minute.
  const limit = setTimeout(
    () => late.reject(new Error("the thread's read took too long")),
    quietReadLimitMs
  );
  try {
    const projection = await Promise.race([
      client.projection(threadId),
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
}
