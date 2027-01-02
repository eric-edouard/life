import type { Database } from "bun:sqlite";

import { providerFamilyOf } from "../../../agent-service-reads/agent-choices";
import { isIsolatedThread } from "../../../agent-service-reads/t3-thread-class";
import { errorOf } from "../../../core/log-line";
import type { ModelSelection } from "../../../core/model-selection";
import type { Agent, Runtime } from "../../contracts/contract";
import { PrePromptCancelled, SessionLive } from "../../contracts/contract";
import { renewPiRoute } from "./pi-routes";
import { refreshAgentChoices } from "./t3-catalog";
import type { T3Client } from "./t3-client";
import { isPreparedSwap } from "./t3-compaction";
import type { T3RuntimeDeps } from "./t3-process-host";
import {
  createT3ProcessHost,
  observed,
  REAL_T3_RUNTIME_DEPS,
  syncLiveSettings,
  T3_OWNER_PAIRING_SCOPES,
  threadError,
} from "./t3-process-host";
import type { AccountActDone } from "./t3-provider-account-acts";
import {
  checkSelection,
  refusalOn,
  runT3ProviderSetup,
  selectionForTurn,
} from "./t3-provider-ops";
import type {
  ProviderRow,
  ProviderSetupAsk,
  SignInStep,
} from "./t3-provider-setup-view";
import { tidyThreadList } from "./t3-thread-list";
import {
  createT3ThreadPool,
  currentToolState,
  planKeeperOf,
  projectIdOf,
} from "./t3-thread-pool";
import type { ActiveT3Turn, NativeT3TurnHandle } from "./t3-turn";
import { attachNativeT3Turn, runT3Turn } from "./t3-turn";
import { readT3Usage } from "./t3-usage";
import { canChangeWorkerAccess } from "./t3-warm-session";
import type { T3Projection } from "./t3-wire";
import { T3Run, t3RowsOf } from "./t3-wire";

export type { T3RuntimeDeps } from "./t3-process-host";
export { REAL_T3_RUNTIME_DEPS, toolDoorsOf } from "./t3-process-host";
export { instructionsOf, lifeTitleOf, readsLimitOf } from "./t3-thread-pool";

// The one runtime for every instance T3 lists: agents on the embedded T3 server (`plan/2026-12-18-finish-t3.md`), Life's
// one executor of an agent's turn. T3 runs the agent on its own provider instances with `personalConfig: false`
// (fresh context with only what Life gives it; never his own settings, skills, hooks or plugins, T3 patch 0006); Life gives it its rules, its message and its
// tools, and holds what is Life's: the per-turn tool authority (host-armed MCP doors, T3 patch 0015), the send guard (T3's tool hooks
// for every driver, `send-guard-env.ts`) and the in-turn spending stop (`spending-in-turn.ts`). A turn runs only on the
// selection its agent names (`Agent.selection`), checked against T3's catalog of instances with every host hook
// (`requireT3Selection`); refused when T3 no longer offers it, never another in its place. One server for all, started on the first need as this
// process's child (`t3-server.ts`); a session is one T3 thread (its `ref`), each turn one T3 run started by the message
// Life dispatched (its id names the run). After a run ends, the thread's provider session is unloaded
// (`provider-session.detach`) unless a full-power thread can stay warm (`t3-warm-session.ts`), and the next turn
// waits for that. A worker's turn (`start`, `send`) runs the same path as the main session's (`talk`), on its own thread.

/** The embedded T3 server's runtimes, sharing its one server, its threads and their unloads; and the one-use pairing credential for his own T3 app (`T3_OWNER_PAIRING_SCOPES`). */
export function t3RuntimesOf(deps: T3RuntimeDeps = REAL_T3_RUNTIME_DEPS): {
  activeTurn: (threadId: string) => ActiveT3Turn | undefined;
  admissionSecret: () => string | undefined;
  attachNativeTurn: (input: {
    agent: Agent;
    messageId: string;
    modelSelection?: ModelSelection;
    onAdopted?: (runId: string) => void;
    threadId: string;
  }) => Promise<NativeT3TurnHandle & { modelSelection: ModelSelection }>;
  chatClient: () => Promise<T3Client>;
  projectionOf: (threadId: string) => Promise<T3Projection>;
  /** One of his provider setup asks run on T3 (`runProviderSetup`), the server started if it isn't running. */
  providerSetup: (
    ask: ProviderSetupAsk
  ) => Promise<AccountActDone | ProviderRow[] | SignInStep>;
  /** Writes the owner's choices from T3's catalog now (`refreshAgentChoices`); once a poll. */
  refreshChoices: () => Promise<unknown>;
  /** Groups Life's threads in his T3 app and settles the finished ones (`tidyThreadList`); one pass at a time. */
  tidyThreads: (db: Database) => Promise<void>;
  /** The runtime of any instance id, one per id: its `block` and each turn's check read T3's live catalog. */
  runtime: (instanceId: string) => Runtime;
  ownerPairingCredential: () => Promise<{
    credential: string;
    expiresAt: string;
    url: string;
  }>;
} {
  let tidying: Promise<void> | undefined;
  let onServerExit: (code: unknown) => void = () => undefined;
  const host = createT3ProcessHost(deps, (code) => onServerExit(code));
  const pool = createT3ThreadPool(deps, host);
  onServerExit = pool.handleServerExit;
  const {
    active,
    dirtyThreads,
    lastKnownRuns,
    lastToolStates,
    sessionOf,
    steerInto,
    stopRun,
    suggestionAborts,
    turnContextOf,
    unconfirmed,
    unload,
    unloading,
  } = pool;

  const talk: Runtime["talk"] = async (
    agent,
    ref,
    message,
    onUpdate,
    signal,
    isNew,
    onPromptSuggestion
  ) => {
    if (ref !== null && active.has(ref)) {
      throw new SessionLive(`session ${ref} runs a turn`);
    }
    // Abort any trailing post-turn prompt-suggestion wait immediately so unload overlaps readiness and selection.
    if (ref !== null) {
      suggestionAborts.get(ref)?.();
    }
    const r = await host.up();
    const scope = agent.assignmentId;
    const pending = scope !== undefined ? unconfirmed.get(scope) : undefined;
    const uncertain = () =>
      new PrePromptCancelled(
        "Check the previous work on its original computer.",
        { reason: "previous_work_unconfirmed" }
      );
    if (scope !== undefined && pending !== undefined) {
      await unloading.get(pending);
      if (unconfirmed.has(scope)) {
        if (!r.client.unloadThread || !(await unload(r.client, pending)))
          throw uncertain();
        unconfirmed.delete(scope);
      }
    }
    const prior = agent.previousWorkerSession?.();
    if (prior === null && agent.isolated) throw uncertain();
    if (
      typeof prior === "string" &&
      isIsolatedThread(prior) !== !!agent.isolated
    ) {
      try {
        if (!canChangeWorkerAccess(await r.client.projection(prior)))
          throw uncertain();
      } catch {
        throw uncertain();
      }
    }
    if (!agent.isolated) await syncLiveSettings(r);
    const projectId = projectIdOf(agent.folder);
    const modelSelection = await selectionForTurn(r.client, agent, projectId);
    const toolStateNow = currentToolState();
    if (ref !== null) {
      await unloading.get(ref);
      if (
        isNew !== true &&
        lastToolStates.has(ref) &&
        lastToolStates.get(ref) !== toolStateNow
      ) {
        dirtyThreads.add(ref);
      }
      // Detect unexpected post-turn runs outside the suggestion window before reusing a warm thread.
      if (isNew !== true && lastKnownRuns.has(ref) && !dirtyThreads.has(ref)) {
        try {
          const latestRunId = t3RowsOf(
            T3Run,
            (await r.client.projection(ref)).runs
          )
            .toSorted((a, b) => a.ordinal - b.ordinal)
            .findLast((run) => !isPreparedSwap(run))?.id;
          if (latestRunId !== lastKnownRuns.get(ref)) {
            dirtyThreads.add(ref);
          }
        } catch {
          dirtyThreads.add(ref);
        }
      }
      if (dirtyThreads.has(ref)) {
        const cleaned = await unload(r.client, ref);
        if (!cleaned) {
          throw new PrePromptCancelled(
            `the thread ${ref} could not be unloaded cleanly before starting a new turn`
          );
        }
      }
    }
    if (signal?.aborted === true) {
      throw new PrePromptCancelled("cancelled");
    }
    const usedBackup = modelSelection.instanceId !== agent.selection.instanceId;
    if (usedBackup) {
      agent.recordBackup?.(modelSelection);
    }
    if (ref !== null) {
      lastToolStates.set(ref, toolStateNow);
    }
    if (agent.isAccessCurrent && !agent.isAccessCurrent())
      throw new PrePromptCancelled("Access changed.", {
        reason: "isolated_unavailable",
      });
    const stopRenewing = agent.isolated
      ? undefined
      : renewPiRoute(modelSelection.model);
    const run = await runT3Turn(turnContextOf(r, agent, projectId), {
      agent,
      isNew,
      message,
      modelSelection,
      onPromptSuggestion,
      onUpdate,
      ref,
      signal,
    }).catch((error: unknown) => {
      stopRenewing?.();
      throw error;
    });
    return {
      ...run,
      ended: run.ended.finally(stopRenewing).then(async (end) => {
        if (agent.isolated || end.ok || end.failure !== "provider") {
          return usedBackup ? { ...end, usedBackup } : end;
        }
        const provider = providerFamilyOf(modelSelection.instanceId);
        const usage =
          end.providerFailure === "usage_limit"
            ? await readT3Usage(r.client, {
                explicit: true,
                primary: modelSelection,
                projectId,
              })
            : undefined;
        return {
          ...end,
          usedBackup,
          providerUsage: {
            provider,
            ...(usage?.limit ? { limit: usage.limit } : {}),
          },
        };
      }),
    };
  };

  const byInstance = new Map<string, Runtime>();
  const runtimeOn = (instanceId: string): Runtime => {
    const checkRefusal = refusalOn(host, instanceId);
    return {
      block: async (mode) => {
        try {
          return (await checkRefusal(mode))?.detail;
        } catch (error) {
          return `the embedded T3 server couldn't check ${instanceId}: ${errorOf(error).error}`;
        }
      },
      refusal: checkRefusal,
      cancel: (ref) => stopRun(ref),
      // A worker's turn is a talk no one follows live but for its subject and task list: a new thread for its first, its own thread
      // after.
      send: (agent, ref, message) =>
        talk(agent, ref, message, planKeeperOf(deps, agent.id)),
      start: (agent, brief) =>
        talk(agent, null, brief, planKeeperOf(deps, agent.id), undefined, true),
      session: sessionOf,
      state: async (ref) => (await sessionOf(ref)).state,
      steer: (ref, text) => steerInto(ref, text),
      stop: async (ref) => {
        suggestionAborts.get(ref)?.();
        dirtyThreads.add(ref);
        await stopRun(ref).catch((error: unknown) =>
          observed("stop")(threadError(ref, error))
        );
        await unloading.get(ref);
        const currentRunning = host.running();
        if (dirtyThreads.has(ref) && currentRunning !== undefined) {
          const r = await currentRunning.catch((error: unknown) => {
            observed("stop unload")(threadError(ref, error));
            return undefined;
          });
          if (r) {
            await unload(r.client, ref);
          }
        }
      },
      talk,
    };
  };
  const runtime = (instanceId: string): Runtime => {
    const known = byInstance.get(instanceId);
    if (known) {
      return known;
    }
    const made = runtimeOn(instanceId);
    byInstance.set(instanceId, made);
    return made;
  };

  return {
    activeTurn: (threadId) => active.get(threadId),
    admissionSecret: host.admissionSecret,
    attachNativeTurn: async (input) => {
      const { agent, messageId, onAdopted, threadId } = input;
      if (active.has(threadId)) {
        throw new SessionLive(`session ${threadId} runs a turn`);
      }
      suggestionAborts.get(threadId)?.();
      const r = await host.up();
      await syncLiveSettings(r);
      await unloading.get(threadId);
      const effectiveAgent: Agent = input.modelSelection
        ? { ...agent, selection: input.modelSelection }
        : agent;
      const modelSelection = await checkSelection(r.client, effectiveAgent);
      const projectId = projectIdOf(agent.folder);
      const handle = await attachNativeT3Turn(
        turnContextOf(r, effectiveAgent, projectId),
        {
          agent: effectiveAgent,
          messageId,
          modelSelection,
          onAdopted,
          onUpdate: planKeeperOf(deps, agent.id),
          threadId,
        }
      );
      return { ...handle, modelSelection };
    },
    chatClient: async () => (await host.up()).client,
    projectionOf: async (threadId) =>
      (await host.up()).client.projection(threadId),
    providerSetup: (ask) => runT3ProviderSetup(host, ask),
    refreshChoices: async () =>
      await refreshAgentChoices((await host.up()).client),
    tidyThreads: (db) => {
      tidying ??= host
        .up()
        .then(({ client }) => tidyThreadList(db, client))
        .finally(() => {
          tidying = undefined;
        });
      return tidying;
    },
    runtime,
    ownerPairingCredential: async () => {
      const r = await host.up();
      const c = await r.client.pairingCredential(
        T3_OWNER_PAIRING_SCOPES,
        "Life (owner)"
      );
      return { ...c, url: r.server.url };
    },
  };
}

/** This process's embedded T3 runtimes (`AgentService.instances`), their server started on the first need. */
export const T3_RUNTIMES = t3RuntimesOf();
