import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import {
  clearRootSessions,
  linkRootSession,
  setTurnRecipients,
} from "../../../core/agent-acts";
import { clock } from "../../../core/clock";
import { sha256Hex } from "../../../core/hash";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import {
  LIFE_CODE_DIR,
  ROOT_SESSIONS,
  TURN_RECIPIENTS,
} from "../../../core/paths";
import { WINDOWS, isMac } from "../../../core/platform";
import { readPreferences, settings } from "../../../core/settings";
import { AGENT_TOOL_PORT } from "../../../host/connector/connector-http";
import { holdTurnSessionInStore } from "../../store/agent-session-writes";
import { isReadingThisLife } from "../connector-reads";
import type { Agent, Run, RunEnd, Runtime, Update, Usage } from "../contract";
import { PrePromptCancelled, SessionLive } from "../contract";
import { READS_THREAD } from "../send-guard";
import { agentEnvOf, guardToolHooksOf } from "../send-guard-env";
import { TURN_CREDENTIAL_PREFIX } from "../session-tool-credentials";
import { inTurnSpendingStop, runningUsdOf } from "../spending-in-turn";
import {
  readT3Refusal,
  refreshAgentChoices,
  requireT3Selection,
} from "./t3-catalog";
import type { T3Client, T3Endpoint } from "./t3-client";
import { REAL_T3_CLIENT_DEPS, T3CallFailed, t3ClientOf } from "./t3-client";
import { delegatedTasksOf } from "./t3-delegated-tasks";
import type {
  ProviderRow,
  ProviderSetupAsk,
  SignInStep,
} from "./t3-provider-setup";
import { runProviderSetup } from "./t3-provider-setup";
import { runFollowerOf, runUsageOf } from "./t3-run-events";
import type { T3LifeSettings, T3Server } from "./t3-server";
import { MAIN_THREAD, REAL_T3_SERVER_DEPS, startT3Server } from "./t3-server";
import {
  armT3Tools,
  disarmT3Tools,
  readT3With,
  t3BridgeSecret,
  t3ThreadRecordOf,
} from "./t3-tool-claims";
import type { T3ToolDoor } from "./t3-tool-wire";
import { T3_CLAIM_PATH, T3_TOOL_ENV } from "./t3-tool-wire";
import type { T3Subagent } from "./t3-wire";
import { IS_RUN_END, T3ProviderThread, T3Run, t3RowsOf } from "./t3-wire";

// The one runtime for every instance T3 lists: agents on the embedded T3 server (`plan/2026-12-18-finish-t3.md`), Life's
// one executor of an agent's turn. T3 runs the agent on its own provider instances (native homes: his instruction
// files, skills and MCP servers, as his own sessions see them; never his own hooks or plugins, T3 patch 0006); Life gives it its rules, its message and its
// tools, and holds what is Life's: the per-turn tool authority (`t3-tool-claims.ts`), the send guard (T3's tool hooks
// for every driver, `send-guard-env.ts`) and the in-turn spending stop (`spending-in-turn.ts`). A turn runs only on the
// selection its agent names (`Agent.selection`), checked against T3's catalog of instances with every host hook
// (`requireT3Selection`); refused when T3 no longer offers it, never another in its place. One server for all, started on the first need as this
// process's child (`t3-server.ts`); a session is one T3 thread (its `ref`), each turn one T3 run started by the message
// Life dispatched (its id names the run). After each run ends, the thread's provider session is unloaded
// (`provider-session.detach`) and the next turn waits for that: its load starts a fresh tool bridge, which can claim
// only the next turn's credential. A worker's turn (`start`, `send`) runs the same path as the main session's (`talk`),
// on its own thread.

/** What the runtime touches outside itself; tests give fakes, so no unit test starts T3 or Codex. */
export interface T3RuntimeDeps {
  /** Forgets every child's root session and every turn's recipients: no task or turn is followed before T3 starts. */
  clearSessionFiles: () => void;
  clientOf: (endpoint: T3Endpoint) => T3Client;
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
  /** What the server runs for Life (its tool bridges and the guard's hooks), prepared once per server start. */
  prepare: () => Promise<T3LifeSettings>;
  /** Max time to wait after a completed main-session turn for T3's prompt suggestion before detaching (default 5 s). */
  promptSuggestionWaitMs?: number;
  /** Interval in ms to sync changed Life settings to a running idle T3 server (default 5 s). */
  settingsSyncIntervalMs?: number;
  /** The in-turn spending stop of a turn under `agentToolConnection`. */
  spendingStop: typeof inTurnSpendingStop;
  start: (
    settings: T3LifeSettings
  ) => Promise<Pick<T3Server, "bootstrapSecret" | "exited" | "stop" | "url">>;
  /** What a running turn cost so far at its model's list price (`<instance>:<model>`). */
  usdOf: (
    instanceId: string,
    model: string,
    usage: Parameters<typeof runningUsdOf>[2]
  ) => number;
}

/** Marker key held in `turn-recipients.json` once any scoped turn runs, until T3 restarts. No T3 thread id matches it. */
const SCOPED_TURN_RAN = "life:scoped-turn-ran";

/** The bridge script: bundled under the app's resources (`scripts/packaging/helper.ts`), the source in a checkout. */
const SHIM = ["js", "ts"]
  .map((e) =>
    join(
      LIFE_CODE_DIR,
      "apps",
      "server",
      "src",
      "agent-service",
      "runtimes",
      "t3",
      `t3-tool-shim.${e}`
    )
  )
  .find(existsSync);

/** The two tool servers every session gets, by the names its tools take (`mcp__<name>__<tool>`), as T3's stdio MCP servers. Pure but for the bridge secret. */
export function toolBridgesOf(
  shim: string,
  claimUrl: string
): Record<string, unknown> {
  const bridge = (door: T3ToolDoor) => ({
    enabled: true,
    transport: {
      args: [shim],
      command: process.execPath,
      env: [
        { name: "BUN_BE_BUN", value: "1" },
        { name: T3_TOOL_ENV.claimUrl, value: claimUrl },
        { name: T3_TOOL_ENV.door, value: door },
        // Sensitive: T3 keeps it from every client, the owner's own T3 app included.
        { name: T3_TOOL_ENV.secret, sensitive: true, value: t3BridgeSecret() },
      ],
      type: "stdio",
    },
  });
  return {
    agent_service: bridge("mcp"),
    // The connector's reads only where the agent tool server serves them (a demo's made-up Life has none).
    ...(isReadingThisLife() ? { life_connector: bridge("reads") } : {}),
  };
}

/** Why a side step failed, in a line. */
const whyOf = (error: unknown) => errorOf(error).error;

/** What every server start runs for Life: the tool bridges and the send guard as T3's tool hooks. */
export function prepareT3Settings(): Promise<T3LifeSettings> {
  if (SHIM === undefined) {
    throw new Error(
      "Life's T3 tool bridge is missing: no agent starts without its tools"
    );
  }
  const agentSettings = settings().agentService;
  return Promise.resolve({
    autoUpdateProviders: agentSettings?.autoUpdateProviders ?? false,
    backgroundCompaction: agentSettings?.backgroundCompaction ?? true,
    keepAwake: agentSettings?.keepAwake ?? true,
    mcpServers: toolBridgesOf(
      SHIM,
      `http://127.0.0.1:${AGENT_TOOL_PORT}${T3_CLAIM_PATH}`
    ),
    promptSuggestions: agentSettings?.promptSuggestions ?? true,
    toolHooks: guardToolHooksOf(),
  });
}

export const REAL_T3_RUNTIME_DEPS: T3RuntimeDeps = {
  clientOf: (endpoint) => t3ClientOf(endpoint, REAL_T3_CLIENT_DEPS),
  newId: randomUUID,
  holdTurnSession: holdTurnSessionInStore,
  clearSessionFiles: () => {
    clearRootSessions(ROOT_SESSIONS);
    rmSync(TURN_RECIPIENTS, { force: true });
  },
  linkRootSession: (child, root) => linkRootSession(ROOT_SESSIONS, child, root),
  holdRecipients: (threadId, recipients) =>
    setTurnRecipients(TURN_RECIPIENTS, threadId, recipients),
  prepare: prepareT3Settings,
  spendingStop: inTurnSpendingStop,
  start: (t3Settings) =>
    startT3Server(REAL_T3_SERVER_DEPS, {
      env: agentEnvOf(),
      settings: t3Settings,
    }),
  usdOf: (instanceId, model, usage) => runningUsdOf(instanceId, model, usage),
};

/** A turn under way on a thread. */
interface Active {
  agentId: string;
  /** Ends the run now, with `end`, whatever T3 says next (its server lost). */
  cut: (end: RunEnd) => void;
  /** Whether the turn waits for a task's result, no run of it under way. */
  isWaiting: () => boolean;
  /** T3's id of the turn's run under way, once T3 named it; none while the turn waits for a task's result. */
  runId: () => string | undefined;
  /** T3's ids of every run of the turn so far (the one its message started, then each a task's result woke). */
  runIds: () => string[];
  /** A run of the waiting turn is being started: its end waits for that run, until `settle(false)` says none came. */
  starting: () => (isTaken: boolean) => void;
  /** Life stops the turn: it ends with its run under way, or at once while it waits for a task's result. */
  stopping: () => void;
}

/** The server this process runs, once started. */
interface Running {
  client: T3Client;
  isSyncingSettings: boolean;
  projects: Set<string>;
  server: Awaited<ReturnType<T3RuntimeDeps["start"]>>;
  syncedSettings: {
    autoUpdateProviders: boolean;
    backgroundCompaction: boolean;
    keepAwake: boolean;
    promptSuggestions: boolean;
  };
}

const linkOf = (threadId: string) => `t3-thread:${threadId}`;

/** What a read-only turn is told of its limit up front, by the tool servers it has; the guard enforces it. Pure. */
export const readsLimitOf = (servers: string[]) =>
  `On this turn you can call only the tools of ${servers.map((n) => `\`${n}\``).join(" and ")}; your provider's tool-schema lookup also runs; any other tool call is refused here.`;

/**
 * What a delegated task's usage costs: at the T3 instance (else driver) that ran it and the model it ran; an unpriced
 * one at the dearest row (`runningUsdOf`, never free).
 */
const taskUsdOf = (
  deps: Pick<T3RuntimeDeps, "usdOf">,
  task: T3Subagent,
  usage: Usage
) =>
  deps.usdOf(
    task.providerInstanceId ?? task.driver ?? "unknown",
    task.executedModel ?? task.model ?? "default",
    usage
  );

/** What holds for a task the agent delegates (`delegate_task`), the facts Life's code enforces. */
const DELEGATED_TASKS =
  "Tasks you delegate with `delegate_task` live within this turn: it stays open until each has delivered its result to you, and Stop stops them with it.";

/**
 * A turn's own instructions: the agent's standing rules, then what holds on every request (`Agent.inForce`: Life's
 * voice, his standing instructions), then a read-only turn's limit (`readsLimitOf` its
 * tool servers, `toolBridgesOf`'s) or, on a full turn, what holds for its delegated tasks, then which instances its
 * scope lets see its work (`Agent.recipients`). All go at instruction priority,
 * never into the message as quoted text. Pure.
 */
export const instructionsOf = (
  agent: Pick<Agent, "inForce" | "power" | "recipients" | "rules">,
  servers: string[],
  host: string = WINDOWS ? "Windows" : isMac ? "macOS" : "unknown"
) =>
  [
    agent.rules?.trim(),
    agent.inForce?.trim(),
    agent.power === "reads"
      ? readsLimitOf(servers)
      : `${DELEGATED_TASKS}\nCurrent host: ${host}. Within the tools permitted for this session, verify availability and account access as needed.`,
    agent.recipients &&
      `This work's scope lets only these agent programs see it: ${agent.recipients.join(", ")}. A task you delegate names one of them as \`target.providerInstanceId\`; any other is refused.`,
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n\n");

/** The last instructions revision this process gave T3: each turn's is later than any before, across restarts too. */
let lastRevision = 0;
const nextRevision = () => {
  lastRevision = Math.max(lastRevision + 1, clock().getTime());
  return lastRevision;
};

/** A thread's or project's title in the owner's T3 app, tagged as Life's ("Life · …"); a title already tagged, or Life's own name, kept. */
export const lifeTitleOf = (title: string) => {
  const t = title.trim();
  return t === "Life" || t.startsWith("Life · ") ? t : `Life · ${t}`;
};
const projectIdOf = (folder: string) =>
  `life-${sha256Hex(folder).slice(0, 16)}`;

/**
 * The scopes of the owner's own T3 app on the embedded server: T3's full-access level (`mcpClientScopes("full-access")`
 * at the pin), so it reads, starts, steers, stops and renames every thread, Life's own full-access ones included (the
 * owner's rulings of 18 Dec 2026). Its `settings:write` can change a setting Life holds until Life next launches T3
 * (`writeT3Settings` writes `T3_SETTINGS_LIFE_HOLDS` again at each launch). Never `providers:manage` or `access:write`:
 * no provider instance changed and no more access minted; never a terminal or T3's file tools.
 */
export const T3_OWNER_PAIRING_SCOPES = [
  "orchestration:read",
  "orchestration:operate",
  "settings:write",
  "source-control:write",
];

/** Logs a side step's failure that the run carries on without (a stop, a steer, an unload). */
const observed = (what: string) => (error: unknown) => {
  log("agent-service.runtime", {
    runtime: "t3",
    step: what,
    what: "t3.side_step_failed",
    ...errorOf(error),
  });
};

/**
 * Why instance `id` can't run a turn now, in T3's words (`readT3Refusal`: absent, not ready, signed out, short of a host
 * hook, or T3 not on Life's settings); undefined when it may. A catalog T3 can't give refuses too.
 */
async function unlistedWhy(client: T3Client, id: string) {
  try {
    const why = await readT3Refusal(client, id);
    if (typeof why === "object") {
      return why.signIn;
    }
    return why === undefined
      ? undefined
      : `${id} isn't ready on the embedded T3: ${why}`;
  } catch (error) {
    return `the embedded T3 server gave no provider catalog: ${whyOf(error)}`;
  }
}

/**
 * Agent `agent`'s selection as T3 runs it (`requireT3Selection`), else a refusal before the prompt in words. A refused
 * selection is checked once more, its instance checked again by T3 first when still not listed (T3 lists none as ready
 * before its first check, and one may turn ready between two reads); nothing is picked in its place.
 */
async function checkSelection(client: T3Client, agent: Agent) {
  const check = () => requireT3Selection(client, agent.selection);
  try {
    return await check().catch(async () => {
      if (
        (await unlistedWhy(client, agent.selection.instanceId)) !== undefined
      ) {
        await client.refreshProvider(agent.selection.instanceId);
      }
      return await check();
    });
  } catch (error) {
    throw new PrePromptCancelled(whyOf(error));
  }
}

/** The embedded T3 server's runtimes, sharing its one server, its threads and their unloads; and the one-use pairing credential for his own T3 app (`T3_OWNER_PAIRING_SCOPES`). */
export function t3RuntimesOf(deps: T3RuntimeDeps = REAL_T3_RUNTIME_DEPS): {
  /** One of his provider setup asks run on T3 (`runProviderSetup`), the server started if it isn't running. */
  providerSetup: (ask: ProviderSetupAsk) => Promise<ProviderRow[] | SignInStep>;
  /** Writes the owner's choices from T3's catalog now (`refreshAgentChoices`); once a poll. */
  refreshChoices: () => Promise<unknown>;
  /** The runtime of any instance id, one per id: its `block` and each turn's check read T3's live catalog. */
  runtime: (instanceId: string) => Runtime;
  ownerPairingCredential: () => Promise<{
    credential: string;
    expiresAt: string;
    url: string;
  }>;
} {
  let running: Promise<Running> | undefined;
  const active = new Map<string, Active>();
  /** Each thread's unload after its last run: the next turn on it waits for it. */
  const unloading = new Map<string, Promise<void>>();
  /** Aborts a post-turn prompt-suggestion wait immediately when a new turn or stop begins. */
  const suggestionAborts = new Map<string, () => void>();
  /** The title Life last gave each thread in this process: a turn renames its thread only when its title differs. */
  const titles = new Map<string, string>();

  /**
   * Gives thread `threadId` `title` (T3's own rename, `thread.metadata.update`, as T3's app sends it), unless Life gave
   * it that title already. Never awaited by a turn and never throws: a failed rename is logged and tried again next turn.
   */
  const retitle = (client: T3Client, threadId: string, title: string) => {
    if (titles.get(threadId) === title) {
      return;
    }
    titles.set(threadId, title);
    client
      .dispatch({ threadId, title, type: "thread.metadata.update" })
      .catch((error: unknown) => {
        if (titles.get(threadId) === title) {
          titles.delete(threadId);
        }
        log("agent-service.runtime", {
          runtime: "t3",
          thread: threadId,
          what: "t3.rename_failed",
          ...errorOf(error),
        });
      });
  };

  const up = () => {
    running ??= (async () => {
      // Pairs a crash left name no task Life follows now.
      deps.clearSessionFiles();
      const prepared = await deps.prepare();
      const server = await deps.start(prepared);
      const client = deps.clientOf({
        bootstrapSecret: server.bootstrapSecret,
        url: server.url,
      });
      const r: Running = {
        client,
        isSyncingSettings: false,
        projects: new Set(),
        server,
        syncedSettings: {
          autoUpdateProviders: prepared.autoUpdateProviders ?? false,
          backgroundCompaction: prepared.backgroundCompaction ?? true,
          keepAwake: prepared.keepAwake ?? true,
          promptSuggestions: prepared.promptSuggestions ?? true,
        },
      };
      const syncTimer = setInterval(() => {
        void syncLiveSettings(r);
      }, deps.settingsSyncIntervalMs ?? 5000);
      syncTimer.unref();
      // A thread T3 delegated under a live turn claims through it (`t3-tool-claims.ts`): its lineage, read here.
      readT3With({
        armedRuns: (threadId) => active.get(threadId)?.runIds() ?? [],
        thread: async (threadId) =>
          t3ThreadRecordOf(await client.projection(threadId)),
      });
      void server.exited.then((code) => {
        clearInterval(syncTimer);
        log("agent-service.runtime", {
          runtime: "t3",
          what: "t3.exited",
          why: String(code),
        });
        client.close();
        readT3With(undefined);
        running = undefined;
        for (const abort of [...suggestionAborts.values()]) {
          abort();
        }
        for (const a of active.values()) {
          a.cut({
            failure: "host",
            ok: false,
            why: `the embedded T3 server ended (${code})`,
          });
        }
      });
      return r;
    })();
    running.catch(() => {
      running = undefined;
    });
    return running;
  };

  /**
   * Unloads thread `threadId`'s Codex (`provider-session.detach`, one per provider session it was loaded in): T3 runs the
   * unload before any later command's load of the thread, so the next turn's load starts a fresh tool bridge. Never
   * throws: a thread left loaded keeps its old bridge, whose credential is revoked (it fails closed).
   */
  const unload = async (client: T3Client, threadId: string) => {
    try {
      const threads = t3RowsOf(
        T3ProviderThread,
        (await client.projection(threadId)).providerThreads
      );
      const sessions = new Set(
        threads.flatMap((t) =>
          t.providerSessionId !== null ? [t.providerSessionId] : []
        )
      );
      await Promise.all(
        [...sessions].map((providerSessionId) =>
          client.dispatch({
            providerSessionId,
            reason: "Life's turn ended",
            threadId,
            type: "provider-session.detach",
          })
        )
      );
    } catch (error) {
      log("agent-service.runtime", {
        runtime: "t3",
        thread: threadId,
        what: "t3.unload_failed",
        ...errorOf(error),
      });
    }
  };

  /**
   * Stops whatever tasks thread `threadId` delegated once its turn ended (T3's Stop, which reaches them; a no-op when none
   * run): a turn ends on its own only once no task owes it a result, so this acts after his Stop, the spending stop or a
   * lost server; nothing works on, spends or wakes the thread without Life (the owner's ruling of 19 Dec 2026). Never
   * throws: a failure is logged; such a child holds no Life authority anyway.
   */
  const stopLeftTasks = async (client: T3Client, threadId: string) => {
    try {
      await client.dispatch({
        reason: "Life's turn ended",
        stopDelegatedTasks: true,
        threadId,
        type: "thread.stop",
      });
    } catch (error) {
      observed("stop left tasks")(error);
    }
  };

  const stopRun = async (threadId: string) => {
    const a = active.get(threadId);
    if (!a) {
      return;
    }
    a.stopping();
    const r = await up();
    await r.client.dispatch({
      reason: "Life stopped the turn",
      stopDelegatedTasks: true,
      threadId,
      type: "thread.stop",
    });
  };

  const syncLiveSettings = async (r: Running) => {
    if (r.isSyncingSettings) {
      return;
    }
    const agentSettings = settings().agentService;
    const autoUpdateProviders = agentSettings?.autoUpdateProviders ?? false;
    const backgroundCompaction = agentSettings?.backgroundCompaction ?? true;
    const keepAwake = agentSettings?.keepAwake ?? true;
    const promptSuggestions = agentSettings?.promptSuggestions ?? true;
    if (
      r.syncedSettings.autoUpdateProviders === autoUpdateProviders &&
      r.syncedSettings.backgroundCompaction === backgroundCompaction &&
      r.syncedSettings.keepAwake === keepAwake &&
      r.syncedSettings.promptSuggestions === promptSuggestions
    ) {
      return;
    }
    r.isSyncingSettings = true;
    try {
      await r.client.rpc("server.updateSettings", {
        patch: {
          autoUpdateProviders,
          backgroundCompactionEnabled: backgroundCompaction,
          keepAwakeWhileAgentsWork: keepAwake,
          promptSuggestionsEnabled: promptSuggestions,
        },
      });
      r.syncedSettings = {
        autoUpdateProviders,
        backgroundCompaction,
        keepAwake,
        promptSuggestions,
      };
    } catch (error) {
      observed("syncSettings")(error);
    } finally {
      r.isSyncingSettings = false;
    }
  };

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
    const r = await up();
    await syncLiveSettings(r);
    const modelSelection = await checkSelection(r.client, agent);
    if (ref !== null) {
      suggestionAborts.get(ref)?.();
      await unloading.get(ref);
    }
    if (signal?.aborted === true) {
      throw new PrePromptCancelled("cancelled");
    }
    // A thread resumes only at its own kind: a read-only turn's (`READS_THREAD`), which the send guard holds to Life's
    // tools alone (`readsRefusalOf`), or a main-session thread (`MAIN_THREAD`), which T3's patch 0010 allows prompt
    // suggestions on; a new one of either kind is named so.
    const isReads = agent.power === "reads";
    const isMain = agent.isMainSession === true;
    const prefix = isReads ? READS_THREAD : isMain ? MAIN_THREAD : "";
    const matchesKind = (id: string) =>
      isReads
        ? id.startsWith(READS_THREAD)
        : isMain
          ? id.startsWith(MAIN_THREAD)
          : !id.startsWith(READS_THREAD) && !id.startsWith(MAIN_THREAD);
    const threadId =
      ref !== null && isNew !== true && matchesKind(ref)
        ? ref
        : `${prefix}${deps.newId()}`;
    if (active.has(threadId)) {
      throw new SessionLive(`session ${threadId} runs a turn`);
    }
    // The agent's own instructions reach its thread alone, never a file another thread reads (§1 of
    // `plan/2026-12-18-finish-t3.md`): through T3's host channel, set before the prompt goes; a turn whose
    // instructions T3 did not take never starts.
    try {
      await r.client.setInstructions({
        revision: nextRevision(),
        subject: agent.id,
        text: instructionsOf(agent, Object.keys(toolBridgesOf("", ""))),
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
    // A managed turn's revocable credential alone reaches Life's tools; a permanent key arms nothing.
    const isManaged = agent.agentToolConnection.key.startsWith(
      TURN_CREDENTIAL_PREFIX
    );
    if (isManaged) {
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
      armT3Tools(threadId, agent.id, agent.agentToolConnection.key);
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
    const messageId = deps.newId();
    const text = message;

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
          const applySteeringLine = async () => {
            isSteeringLine = true;
            try {
              // The calls past the line count from the line the agent was given, never one it wasn't.
              const steered = await steerInto(threadId, line);
              if (steered && stopLineAt === undefined) {
                stopLineAt = at;
              }
            } finally {
              isSteeringLine = false;
            }
          };
          await applySteeringLine();
        })
        .catch(observed("spending line"));
    };
    const toolStarted = () => {
      toolsStarted += 1;
      if (
        stopLineAt !== undefined &&
        toolsStarted - stopLineAt > readPreferences().callsPastSpendingStop
      ) {
        stopRun(threadId).catch(observed("spending stop"));
      }
    };

    /** The run under way, none while the turn waits for a task's result. */
    const runId = () => {
      const f = followers.at(-1);
      return f && !f.ended ? f.runId : undefined;
    };

    /** The waiting follower when a run of the turn was started (his words, the spending line), until it adopts one. */
    let startingFrom: number | undefined;
    /** Ends a waiting turn once no task owes it a result, T3 started no run to deliver one and none Life started is due. */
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
        !tasks.isOwed()
      ) {
        finish(waiting);
      }
    };

    /** Whether the root stream's item is being heard: its end is judged once, after all of it. */
    let isHearingRoot = false;
    const tasks = delegatedTasksOf({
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

    const finish = (end: RunEnd) => {
      if (isEnded) {
        return;
      }
      isEnded = true;
      tasks.close();
      active.delete(threadId);
      disarmT3Tools(threadId);
      begun.reject(
        new Error(end.why ?? "the run ended before its model answered")
      );
      const completedRunId = followers.at(-1)?.runId;
      // Only completed non-continuation main-session turns wait briefly for T3's prompt suggestion before detaching;
      // continuation runs emit no Claude suggestion and non-main turns never sample (patch 0010).
      const waitForSuggestion =
        agent.isMainSession === true &&
        settings().agentService?.promptSuggestions !== false &&
        end.ok &&
        followers.length === 1 &&
        completedRunId !== undefined &&
        onPromptSuggestion !== undefined;
      let suggestionAborted = false;
      let abortActiveWait: (() => void) | undefined;
      const abortSuggestion = () => {
        suggestionAborted = true;
        abortActiveWait?.();
      };
      if (waitForSuggestion) {
        // Register synchronously before `stopLeftTasks` so a stop, new turn, or unexpected run cannot race past it.
        suggestionAborts.set(threadId, abortSuggestion);
        onPostTurnRun = abortSuggestion;
      } else {
        unfollow?.();
      }
      const awaitSuggestion = async () => {
        if (!waitForSuggestion || suggestionAborted) {
          onPostTurnRun = undefined;
          if (suggestionAborts.get(threadId) === abortSuggestion) {
            suggestionAborts.delete(threadId);
          }
          if (waitForSuggestion) {
            unfollow?.();
          }
          return;
        }
        const waitMs = deps.promptSuggestionWaitMs ?? 5000;
        await new Promise<void>((resolve) => {
          let settled = false;
          let unwatch: (() => void) | undefined;
          const done = () => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            onPostTurnRun = undefined;
            abortActiveWait = undefined;
            if (suggestionAborts.get(threadId) === abortSuggestion) {
              suggestionAborts.delete(threadId);
            }
            unwatch?.();
            unfollow?.();
            resolve();
          };
          abortActiveWait = done;
          const timer = setTimeout(done, waitMs);
          unwatch = r.client.watchPromptSuggestion(threadId, (item) => {
            if (item.kind === "ended") {
              done();
              return;
            }
            const s = item.suggestion;
            if (s !== null && s.runId === completedRunId) {
              const trimmed = s.text.trim();
              if (trimmed.length > 0) {
                try {
                  onPromptSuggestion(trimmed);
                } catch (error) {
                  observed("promptSuggestion")(error);
                }
                done();
              }
            }
          });
        });
      };
      // A child's act during the Stop, or after a failed one, still counts under this turn: unlinked once it settled.
      const done = stopLeftTasks(r.client, threadId)
        .then(() => {
          tasks.unlink();
          deps.holdRecipients(threadId, undefined);
          return awaitSuggestion();
        })
        .then(() => unload(r.client, threadId))
        .finally(() => {
          if (unloading.get(threadId) === done) {
            unloading.delete(threadId);
          }
        });
      unloading.set(threadId, done);
      // The turn's usage is every run's of its thread; what its delegated tasks cost goes with it, recorded once.
      const { usage: lastUsage, ...rest } = end;
      const usage = followers.length > 1 ? runUsageOf(doneUsages) : lastUsage;
      const delegatedUsd = tasks.usd();
      ended.resolve(
        delegatedUsd > 0
          ? {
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
            }
          : { ...rest, ...(usage ? { usage } : {}) }
      );
    };

    /** A run of the turn ended: the turn ends with it unless a task still owes a result (then T3's next run is the turn's). */
    const runEnded = (end: RunEnd) => {
      doneUsd = ownUsd;
      if (end.usage) {
        doneUsages.push(end.usage);
      }
      if (isStopping || !tasks.isOwed()) {
        finish(end);
        return;
      }
      waiting = end;
      let next: string | undefined;
      followRun((run: T3Run) => {
        next ??=
          IS_RUN_END.has(run.status) ||
          followers.some((f) => f.runId === run.id)
            ? undefined
            : run.id;
        return run.id === next;
      });
    };

    /** The run whose words were published last: another run's start a new paragraph. */
    let lastWordsRun: number | undefined;
    const followRun = (of: string | ((run: T3Run) => boolean)) => {
      const n = followers.length;
      followers.push(
        runFollowerOf(of, {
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
              deps.usdOf(
                modelSelection.instanceId,
                modelSelection.model,
                usage
              );
            spend();
          },
        })
      );
    };
    followRun(messageId);
    active.set(threadId, {
      agentId: agent.id,
      cut: finish,
      runId,
      isWaiting: () => waiting !== undefined && runId() === undefined,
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
      runIds: () =>
        followers.flatMap((f) => (f.runId !== undefined ? [f.runId] : [])),
      stopping: () => {
        isStopping = true;
        if (waiting && runId() === undefined) {
          finish({ ...waiting, ok: false, why: "cancelled" });
        }
      },
    });

    const title = lifeTitleOf(agent.title);
    try {
      if (threadId === ref) {
        retitle(r.client, threadId, title);
        await r.client.dispatch({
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
      } else {
        const projectId = projectIdOf(agent.folder);
        if (!r.projects.has(projectId)) {
          await r.client.createProject(
            projectId,
            lifeTitleOf(basename(agent.folder) || "Life"),
            agent.folder
          );
          r.projects.add(projectId);
        }
        await r.client.launch({
          generateTitle: false,
          initialMessage: { attachments: [], messageId, text },
          interactionMode: "default",
          modelSelection,
          projectId,
          runtimeMode: "full-access",
          threadId,
          title,
          workspaceStrategy: { type: "root" },
        });
        titles.set(threadId, title);
      }
    } catch (error) {
      active.delete(threadId);
      disarmT3Tools(threadId);
      isEnded = true;
      // Refused by T3: nothing was dispatched. Lost on the way: T3 may have taken it, so it is never sent again.
      if (error instanceof T3CallFailed && error.kind === "refused") {
        throw new PrePromptCancelled(
          `the embedded T3 server refused the turn: ${error.message}`
        );
      }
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
    unfollow = r.client.follow(threadId, (item) => {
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
      try {
        // Its tasks first, so a run's end in the same snapshot is judged on their latest rows.
        messageRuns =
          item.kind === "snapshot"
            ? t3RowsOf(T3Run, item.projection.runs)
                .filter((run) => run.userMessageId === messageId)
                .map((run) => run.id)
            : [];
        ownTasks(item);
        // A run's end may follow the next run: each follower, one pushed while it is heard too, hears it.
        for (const f of followers) {
          f.hear(item);
        }
        ownTasks(item);
      } finally {
        isHearingRoot = false;
      }
      endIfOwedNothing();
    });
    if (signal) {
      const onAbort = () => stopRun(threadId).catch(observed("abort"));
      signal.addEventListener("abort", onAbort, { once: true });
      void ended.promise.finally(() =>
        signal.removeEventListener("abort", onAbort)
      );
    }
    const run: Run = { begun: begun.promise, ended: ended.promise };
    return { ...run, link: linkOf(threadId), ref: threadId };
  };

  /**
   * Gives the turn on `threadId` `text` now: steered into its run under way, or, while it waits for a task's result, a
   * run of the turn started at once with it (the waiting turn follows T3's next run). True once T3 took it, false when no
   * turn runs there or T3 refused; throws when unsure.
   */
  const steerInto = async (threadId: string, text: string) => {
    const a = active.get(threadId);
    const runId = a?.runId();
    if (!a || (runId === undefined && !a.isWaiting())) {
      return false;
    }
    const settle = runId === undefined ? a.starting() : undefined;
    let isTaken = false;
    try {
      const r = await up();
      await r.client.dispatch({
        attachments: [],
        createdBy: "user",
        creationSource: "server",
        dispatchMode:
          runId === undefined
            ? { type: "start_immediately" }
            : { targetRunId: runId, type: "steer_active" },
        messageId: deps.newId(),
        text,
        threadId,
        type: "message.dispatch",
      });
      isTaken = true;
      return true;
    } catch (error) {
      if (error instanceof T3CallFailed && error.kind === "refused") {
        return false;
      }
      throw error;
    } finally {
      settle?.(isTaken);
    }
  };

  const byInstance = new Map<string, Runtime>();
  const runtime = (instanceId: string): Runtime => {
    const known = byInstance.get(instanceId);
    if (known) {
      return known;
    }
    const made = runtimeOn(instanceId);
    byInstance.set(instanceId, made);
    return made;
  };
  const runtimeOn = (instanceId: string): Runtime => ({
    block: async (mode) => {
      try {
        const { client } = await up();
        const why = await unlistedWhy(client, instanceId);
        // T3 may still be checking a cold provider. Only an interactive request can ask it to refresh.
        if (why !== undefined && mode === "interactive") {
          await client.refreshProvider(instanceId);
          return await unlistedWhy(client, instanceId);
        }
        return why;
      } catch (error) {
        return `the embedded T3 server couldn't check ${instanceId}: ${errorOf(error).error}`;
      }
    },
    cancel: (ref) => stopRun(ref),
    // A worker's turn is a talk no one follows live: a new thread for its first, its own thread after.
    send: (agent, ref, message) => talk(agent, ref, message, () => undefined),
    start: (agent, brief) =>
      talk(agent, null, brief, () => undefined, undefined, true),
    state: async (ref) => {
      if (active.has(ref)) {
        return "running";
      }
      const r = await up();
      try {
        // A deleted thread keeps a tombstone T3 still answers for: never resumed.
        return typeof (await r.client.projection(ref)).thread?.deletedAt ===
          "string"
          ? "gone"
          : "idle";
      } catch (error) {
        if (error instanceof T3CallFailed && error.kind === "refused") {
          return "gone";
        }
        throw error;
      }
    },
    steer: (ref, text) => steerInto(ref, text),
    stop: async (ref) => {
      suggestionAborts.get(ref)?.();
      await stopRun(ref).catch(observed("stop"));
      await unloading.get(ref);
    },
    talk,
  });

  return {
    providerSetup: async (ask) => {
      const { client } = await up();
      const answer = await runProviderSetup(client, ask);
      // His picker follows what he just changed, not the next poll; a read changes nothing.
      if (ask.op !== "list" && ask.op !== "sign-in-state") {
        await refreshAgentChoices(client).catch(observed("choices"));
      }
      return answer;
    },
    refreshChoices: async () => await refreshAgentChoices((await up()).client),
    runtime,
    ownerPairingCredential: async () => {
      const r = await up();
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
