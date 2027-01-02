import type { Database } from "bun:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { basename, join } from "node:path";

import { providerFamilyOf } from "../../../agent-service-reads/agent-choices";
import {
  clearRootSessions,
  linkRootSession,
  setTurnRecipients,
} from "../../../core/agent-acts";
import { isAgentDriverId } from "../../../core/agent-providers";
import { readJsonIfThere } from "../../../core/files";
import { sha256Hex } from "../../../core/hash";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import {
  selectionKeyOf,
  type ModelSelection,
} from "../../../core/model-selection";
import {
  LIFE_SKILLS,
  LIFE_STATE_DIR,
  lifeSkillFileOf,
  ROOT_SESSIONS,
  TURN_RECIPIENTS,
} from "../../../core/paths";
import { WINDOWS, isMac, isOwnLife } from "../../../core/platform";
import { settings } from "../../../core/settings";
import {
  AGENT_TOOL_PORT,
  T3_CLAIM_AND_ARM_PATH,
  T3_RELEASE_CLAIM_PATH,
} from "../../../host/connector/connector-http";
import { briefText } from "../../../models/prompt-parts";
import { payments } from "../../../payments/backend";
import type { PrePromptRefusal } from "../../../wire/main-session-wire";
import type {
  Agent,
  PlanStep,
  Runtime,
  Update,
} from "../../contracts/contract";
import { PrePromptCancelled, SessionLive } from "../../contracts/contract";
import { holdTurnSessionInStore } from "../../store/agent-session-writes";
import { recordTurnPlanInStore } from "../../store/turn-writes";
import { isReadingThisLife } from "../connector-reads";
import { agentEnvOf, guardToolHooksOf } from "../send-guard-env";
import { inTurnSpendingStop, runningUsdOf } from "../spending-in-turn";
import { NO_TOOLS_THREAD, PLUGIN_READS_THREAD } from "../tool-guard";
import { renewPiRoute } from "./pi-routes";
import {
  readClassifiedT3Refusal,
  refreshAgentChoices,
  requireT3Selection,
  SelectionRefused,
} from "./t3-catalog";
import type { T3Client, T3Endpoint } from "./t3-client";
import { REAL_T3_CLIENT_DEPS, T3CallFailed, t3ClientOf } from "./t3-client";
import { isPreparedSwap, newestCompactionOf } from "./t3-compaction";
import type { AccountActDone } from "./t3-provider-account-acts";
import { runAccountAct } from "./t3-provider-account-acts";
import { runProviderSetup } from "./t3-provider-setup";
import type {
  ProviderRow,
  ProviderSetupAsk,
  SignInStep,
} from "./t3-provider-setup-view";
import { isAccountAct } from "./t3-provider-setup-view";
import type { T3LifeSettings, T3Server } from "./t3-server";
import {
  REAL_T3_SERVER_DEPS,
  startT3Server,
  T3ServerRefused,
} from "./t3-server";
import { tidyThreadList } from "./t3-thread-list";
import type {
  ActiveT3Turn,
  NativeT3TurnHandle,
  RunningT3,
  T3TurnDeps,
} from "./t3-turn";
import { attachNativeT3Turn, runT3Turn } from "./t3-turn";
import { readT3Usage } from "./t3-usage";
import { canChangeWorkerAccess } from "./t3-warm-session";
import type { T3Projection } from "./t3-wire";
import { T3ProviderThread, T3Run, t3RowsOf } from "./t3-wire";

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

/** What the runtime touches outside itself; tests give fakes, so no unit test starts T3 or Codex. */
export interface T3RuntimeDeps extends T3TurnDeps {
  /** Forgets every child's root session and every turn's recipients: no task or turn is followed before T3 starts. */
  clearSessionFiles: () => void;
  clientOf: (endpoint: T3Endpoint) => T3Client;
  /** Keeps agent `agentId`'s open turn's task list as its run last wrote it (`recordTurnPlan`), for the phone's overview. */
  keepTurnPlan: (agentId: string, steps: PlanStep[] | string) => void;
  /** What the server runs for Life (its tool doors and the guard's hooks), prepared once per server start. */
  prepare: () => Promise<T3LifeSettings>;
  /** Interval in ms to sync changed Life settings to a running idle T3 server (default 5 s). */
  settingsSyncIntervalMs?: number;
  start: (
    settings: T3LifeSettings
  ) => Promise<Pick<T3Server, "bootstrapSecret" | "exited" | "stop" | "url">>;
}

/** The two tool servers every session gets, by the names its tools take (`mcp__<name>__<tool>`), routed through T3's gateway under host-armed per-turn credentials (patch 0015). Pure. */
export function toolDoorsOf(
  url = `http://127.0.0.1:${AGENT_TOOL_PORT}`
): Record<string, unknown> {
  const { origin } = new URL(url);
  const httpDoor = (door: "mcp" | "reads") => ({
    enabled: true,
    transport: {
      type: "http",
      url: `${origin}/${door}/host-armed`,
    },
  });
  return {
    agent_service: httpDoor("mcp"),
    // The connector's reads only where the agent tool server serves them (a demo's made-up Life has none).
    ...(isReadingThisLife() ? { life_connector: httpDoor("reads") } : {}),
  };
}

/** Why a side step failed, in a line. */
const threadError = (id: string, error: unknown) =>
  id.startsWith(NO_TOOLS_THREAD) || id.startsWith(PLUGIN_READS_THREAD)
    ? new Error("Plugin chat")
    : error;
const whyOf = (error: unknown) => errorOf(error).error;

/** What every server start runs for Life: the tool doors and the send guard as T3's tool hooks. */
export function prepareT3Settings(): Promise<T3LifeSettings> {
  const current = settings();
  const agentSettings = current.agentService;
  return Promise.resolve({
    autoUpdateProviders: agentSettings?.autoUpdateProviders ?? false,
    backgroundCompaction: agentSettings?.backgroundCompaction ?? true,
    hostMaxRuntimeMode:
      current.agentAccess === "ask" ? "approval-required" : null,
    keepAwake: agentSettings?.keepAwake ?? true,
    mcpServers: toolDoorsOf(),
    promptSuggestions: agentSettings?.promptSuggestions ?? true,
    toolHooks: guardToolHooksOf(),
  });
}

export const REAL_T3_RUNTIME_DEPS: T3RuntimeDeps = {
  clientOf: (endpoint) => t3ClientOf(endpoint, REAL_T3_CLIENT_DEPS),
  newId: randomUUID,
  holdTurnSession: holdTurnSessionInStore,
  keepTurnPlan: recordTurnPlanInStore,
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

/** What a read-only turn is told of its limit up front, by the tool servers it has; the guard enforces it. Pure. */
export const readsLimitOf = (servers: string[]) =>
  `On this turn you can call only the tools of ${servers.map((n) => `\`${n}\``).join(" and ")}; your provider's tool-schema lookup also runs; any other tool call is refused here.`;

/** What holds for a task the agent delegates (`delegate_task`), the facts Life's code enforces. */
const DELEGATED_TASKS =
  "Tasks you delegate with `delegate_task` live within this turn: it stays open until each has delivered its result to you, and Stop stops them with it.";

/** Life's own skills, named by file: no provider lists them, and none of the owner's own reaches an agent on Claude. */
const SKILL_GUIDE = [
  "Life's built-in skills. Read the relevant file before that work.",
  ...LIFE_SKILLS.map(([name, task]) => `${task}: \`${lifeSkillFileOf(name)}\``),
].join("\n");

/** How a file reaches the owner: said up front, as an agent that found no way put one on a provider's page (23 Dec 2026) or gave a path his phone can't open. */
const MADE_FILES =
  "A file you made or found for the owner (a document, a spreadsheet, an image) opens in Life's thread itself: `keep_file`, then the block it returns, in your final answer or work result. A path on this computer opens nothing on the owner's phone. `life:visual` is for what you draw in code.";

/**
 * Where a page or anything shared through a link goes, on every provider (the owner's rulings of 23 Dec 2026). The
 * guard knows provider tools by name alone (`providerPublishRefusalOf`); this holds for one that appears later.
 */
const LIFE_WEB_PAGES =
  "Anything made to open or share through a link (a page, site, report, game or \"artifact\") is a Life web page, on the owner's own address: `create_web_page_draft`, then `publish_web_page` when the owner asked for it. Never an AI provider's own artifacts, sites or hosting.";

/**
 * A turn's own instructions: the agent's standing rules, then what holds on every request (`Agent.inForce`: Life's
 * voice, his standing instructions), then a read-only turn's limit (`readsLimitOf` its
 * tool servers, `toolDoorsOf`'s) or, on a full turn, what holds for its delegated tasks (a worker's), where Life's skills are, where a page to share goes and, on the
 * owner's own Life, how a picture shows and the computer it runs on (`host-access`), then which instances its scope lets see its work (`Agent.recipients`). All go at instruction priority,
 * never into the message as quoted text. Pure.
 */
export const instructionsOf = (
  agent: Pick<
    Agent,
    "inForce" | "isMainSession" | "power" | "recipients" | "rules"
  >,
  servers: string[],
  host: string = WINDOWS ? "Windows" : isMac ? "macOS" : "unknown",
  isOwn = isOwnLife()
) =>
  [
    agent.rules?.trim(),
    agent.inForce?.trim(),
    agent.power === "reads"
      ? readsLimitOf(servers)
      : // The main session delegates none (`mainHelperRefusalOf`): its long work is a worker's.
        [
          agent.isMainSession === true ? undefined : DELEGATED_TASKS,
          SKILL_GUIDE,
          LIFE_WEB_PAGES,
          isOwn ? MADE_FILES : undefined,
        ]
          .filter(Boolean)
          .join("\n"),
    // A second Life's owner is not whose computer this is.
    agent.power !== "reads" && isOwn
      ? briefText("host-access.v4", [], { host })
      : undefined,
    agent.recipients &&
      `This work's scope lets only these agent programs see it: ${agent.recipients.join(", ")}. A task you delegate names one of them as \`target.providerInstanceId\`; any other is refused.`,
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n\n");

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
 * Why instance `id` can't run a turn now, classified (`readClassifiedT3Refusal`: absent, not ready, signed out, short
 * of a host hook, or T3 not on Life's settings); undefined when it may. A catalog T3 can't give refuses as
 * `check_unavailable`.
 */
async function unlistedRefusal(
  client: T3Client,
  id: string
): Promise<{ detail: string; refusal: PrePromptRefusal } | undefined> {
  try {
    const classified = await readClassifiedT3Refusal(client, id);
    if (classified === undefined) {
      return undefined;
    }
    return {
      detail:
        classified.isSignIn === true
          ? classified.detail
          : `${id} isn't ready on the embedded T3: ${classified.detail}`,
      refusal: classified.refusal,
    };
  } catch (error) {
    if (error instanceof T3CallFailed) {
      return {
        detail: `the embedded T3 server gave no provider catalog: ${whyOf(error)}`,
        refusal: { reason: "check_unavailable" },
      };
    }
    throw error;
  }
}

/**
 * Agent `agent`'s selection as T3 runs it (`requireT3Selection`), else a refusal before the prompt with a fixed
 * classification. A refused selection is checked once more, its instance checked again by T3 first when still not
 * listed (T3 lists none as ready before its first check, and one may turn ready between two reads); nothing is picked
 * in its place. Only known T3 transport/catalog errors (`T3CallFailed`) map to resumable `check_unavailable`;
 * unexpected exceptions stay generic (`PrePromptCancelled` without a refusal).
 */
async function checkSelection(client: T3Client, agent: Agent) {
  const check = () =>
    requireT3Selection(
      client,
      agent.selection,
      !!agent.pluginChat,
      !!agent.isolated
    );
  try {
    return await check().catch(async (firstError: unknown) => {
      if (!(firstError instanceof SelectionRefused)) {
        throw firstError;
      }
      if (
        (await unlistedRefusal(client, agent.selection.instanceId)) !==
        undefined
      ) {
        await client.refreshProvider(agent.selection.instanceId);
      }
      return await check();
    });
  } catch (error) {
    if (agent.isolated)
      throw new PrePromptCancelled(whyOf(error), {
        reason: "isolated_unavailable",
      });
    if (error instanceof SelectionRefused) {
      throw new PrePromptCancelled(whyOf(error), error.refusal);
    }
    if (error instanceof T3CallFailed) {
      throw new PrePromptCancelled(whyOf(error), {
        reason: "check_unavailable",
      });
    }
    throw new PrePromptCancelled(whyOf(error));
  }
}

/** Validate T3's suggested destination against Life's own subscription and tool restrictions. */
async function selectionForTurn(
  client: T3Client,
  agent: Agent,
  projectId: string
): Promise<ModelSelection> {
  const primary = await checkSelection(client, agent);
  if (agent.isolated || !agent.recordBackup) return primary;
  const decision = await readT3Usage(client, { primary, projectId });
  const selected = decision?.selection;
  if (
    !selected ||
    !decision.limit ||
    !decision.backup ||
    selected.instanceId === primary.instanceId ||
    selectionKeyOf(selected) !== selectionKeyOf(decision.backup) ||
    (agent.recipients && !agent.recipients.includes(selected.instanceId))
  )
    return primary;
  const id = selected.instanceId;
  const setupProvider = isAgentDriverId(id) ? id : undefined;
  if (agent.selection.setupProvider && !setupProvider) return primary;
  try {
    return await requireT3Selection(client, {
      ...selected,
      ...(agent.selection.setupProvider && setupProvider
        ? { setupProvider }
        : {}),
    });
  } catch {
    return primary;
  }
}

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
  let running: Promise<RunningT3> | undefined;
  let currentAdmissionSecret: string | undefined;
  let tidying: Promise<void> | undefined;
  const active = new Map<string, ActiveT3Turn>();
  /** Each thread's unload after its last run: the next turn on it waits for it. */
  const unloading = new Map<string, Promise<void>>();
  const unconfirmed = new Map<string, string>();
  /** Aborts a post-turn prompt-suggestion wait immediately when a new turn or stop begins. */
  const suggestionAborts = new Map<string, () => void>();
  /** The title Life last gave each thread in this process: a turn renames its thread only when its title differs. */
  /** Threads whose last unload/cleanup failed or saw unexpected activity: must cleanly unload before arming again. */
  const dirtyThreads = new Set<string>();
  /** Latest known T3 run id of a warm thread, to detect unexpected post-turn runs before rearming. */
  const lastKnownRuns = new Map<string, string>();
  /** Offered dynamic tool state last seen by a warm thread (`tools.listChanged` is false, so changes require unload). */
  const lastToolStates = new Map<string, string>();
  const currentToolState = (): string =>
    `${JSON.stringify(readJsonIfThere(join(LIFE_STATE_DIR, "plugins", "state.json")) ?? null)}|${payments() ? "1" : "0"}|${settings().agentAccess ?? "full"}`;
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
          ...errorOf(threadError(threadId, error)),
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
      const secret = randomBytes(32).toString("hex");
      currentAdmissionSecret = secret;
      try {
        if (client.registerTurnAdmission) {
          await client.registerTurnAdmission({
            claimUrl: `http://127.0.0.1:${AGENT_TOOL_PORT}${T3_CLAIM_AND_ARM_PATH}`,
            releaseUrl: `http://127.0.0.1:${AGENT_TOOL_PORT}${T3_RELEASE_CLAIM_PATH}`,
            secret,
          });
        }
      } catch (error) {
        if (currentAdmissionSecret === secret) {
          currentAdmissionSecret = undefined;
        }
        client.close();
        await server
          .stop()
          .catch(observed("stop after failed admission registration"));
        throw error;
      }
      const r: RunningT3 = {
        client,
        isSyncingSettings: false,
        projects: new Set(),
        server,
        syncedSettings: {
          autoUpdateProviders: prepared.autoUpdateProviders ?? false,
          backgroundCompaction: prepared.backgroundCompaction ?? true,
          hostMaxRuntimeMode: prepared.hostMaxRuntimeMode ?? null,
          keepAwake: prepared.keepAwake ?? true,
          promptSuggestions: prepared.promptSuggestions ?? true,
        },
      };
      const syncTimer = setInterval(() => {
        void syncLiveSettings(r);
      }, deps.settingsSyncIntervalMs ?? 5000);
      syncTimer.unref();
      void server.exited.then((code) => {
        clearInterval(syncTimer);
        log("agent-service.runtime", {
          runtime: "t3",
          what: "t3.exited",
          why: String(code),
        });
        client.close();
        if (currentAdmissionSecret === secret) {
          currentAdmissionSecret = undefined;
        }
        dirtyThreads.clear();
        lastKnownRuns.clear();
        lastToolStates.clear();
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
   * Unloads thread `threadId` across all active provider sessions and revokes its MCP credentials (patch 0015's
   * `host.unloadThread` when available, else `provider-session.detach` with `revokeMcpCredential: true`). Returns
   * true only when unload succeeded; on failure marks the thread dirty so the next turn fails closed until cleaned.
   */
  const unload = async (
    client: T3Client,
    threadId: string
  ): Promise<boolean> => {
    try {
      if (client.unloadThread) {
        await client.unloadThread(threadId);
      } else {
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
              revokeMcpCredential: true,
              threadId,
              type: "provider-session.detach",
            })
          )
        );
      }
      dirtyThreads.delete(threadId);
      lastKnownRuns.delete(threadId);
      lastToolStates.delete(threadId);
      return true;
    } catch (error) {
      dirtyThreads.add(threadId);
      log("agent-service.runtime", {
        runtime: "t3",
        thread: threadId,
        what: "t3.unload_failed",
        ...errorOf(threadError(threadId, error)),
      });
      return false;
    }
  };

  /**
   * Stops whatever tasks thread `threadId` delegated once its turn ended. Returns true when confirmed, false on error
   * (callers treat false as non-quiescent and force an unload).
   */
  const stopLeftTasks = async (
    client: T3Client,
    threadId: string
  ): Promise<boolean> => {
    try {
      await client.dispatch({
        reason: "Life's turn ended",
        stopDelegatedTasks: true,
        threadId,
        type: "thread.stop",
      });
      return true;
    } catch (error) {
      observed("stop left tasks")(threadError(threadId, error));
      return false;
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

  const syncLiveSettings = async (r: RunningT3) => {
    if (r.isSyncingSettings) {
      return;
    }
    const current = settings();
    const agentSettings = current.agentService;
    const autoUpdateProviders = agentSettings?.autoUpdateProviders ?? false;
    const backgroundCompaction = agentSettings?.backgroundCompaction ?? true;
    const hostMaxRuntimeMode: "approval-required" | null =
      current.agentAccess === "ask" ? "approval-required" : null;
    const keepAwake = agentSettings?.keepAwake ?? true;
    const promptSuggestions = agentSettings?.promptSuggestions ?? true;
    if (
      r.syncedSettings.autoUpdateProviders === autoUpdateProviders &&
      r.syncedSettings.backgroundCompaction === backgroundCompaction &&
      r.syncedSettings.hostMaxRuntimeMode === hostMaxRuntimeMode &&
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
          hostMaxRuntimeMode,
          keepAwakeWhileAgentsWork: keepAwake,
          promptSuggestionsEnabled: promptSuggestions,
        },
      });
      r.syncedSettings = {
        autoUpdateProviders,
        backgroundCompaction,
        hostMaxRuntimeMode,
        keepAwake,
        promptSuggestions,
      };
    } catch (error) {
      observed("syncSettings")(error);
    } finally {
      r.isSyncingSettings = false;
    }
  };

  const sessionOf: Runtime["session"] = async (ref) => {
    if (active.has(ref)) {
      return { state: "running" };
    }
    const r = await up();
    try {
      const projection = await r.client.projection(ref);
      // A deleted thread keeps a tombstone T3 still answers for: never resumed.
      return typeof projection.thread?.deletedAt === "string"
        ? { state: "gone" }
        : { compaction: newestCompactionOf(projection), state: "idle" };
    } catch (error) {
      if (error instanceof T3CallFailed && error.kind === "refused") {
        return { state: "gone" };
      }
      throw error;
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
    // Abort any trailing post-turn prompt-suggestion wait immediately so unload overlaps readiness and selection.
    if (ref !== null) {
      suggestionAborts.get(ref)?.();
    }
    const r = await up();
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
      prior.startsWith("life-isolated-") !== !!agent.isolated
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
    const messageId = deps.newId();
    if (runId !== undefined) {
      a.noteSteered(messageId);
    }
    let isTaken = false;
    try {
      const r = await up();
      if (active.get(threadId) !== a || a.isAccessCurrent?.() === false) {
        a.dropSteered(messageId);
        return false;
      }
      await r.client.dispatch({
        attachments: [],
        createdBy: "user",
        creationSource: "server",
        dispatchMode:
          runId === undefined
            ? { type: "start_immediately" }
            : { targetRunId: runId, type: "steer_active" },
        messageId,
        text,
        threadId,
        type: "message.dispatch",
      });
      isTaken = true;
      return true;
    } catch (error) {
      if (error instanceof T3CallFailed && error.kind === "refused") {
        a.dropSteered(messageId);
        return false;
      }
      throw error;
    } finally {
      settle?.(isTaken);
    }
  };

  /** Only the first assistant text can label this run. Keep at most a tag's worth across stream chunks. */
  const planKeeperOf = (agentId: string) => {
    let opening: string | undefined = "";
    return (u: Update) => {
      try {
        if (u.kind === "plan") {
          deps.keepTurnPlan(agentId, u.steps);
        } else if (u.kind === "words" && opening !== undefined) {
          opening = (opening + u.text.slice(0, 128)).slice(0, 128);
          if (opening.length < 128 && !opening.includes("</subject>")) return;
          const subject = /^\s*<subject>([^<>\p{Cc}]+)<\/subject>/u
            .exec(opening)?.[1]
            ?.trim();
          opening = undefined;
          if (
            subject !== undefined &&
            subject !== "" &&
            Array.from(subject).length <= 20
          ) {
            deps.keepTurnPlan(agentId, subject);
          }
        }
      } catch (error) {
        observed("turnPlan")(error);
      }
    };
  };

  const turnContextOf = (r: RunningT3, agent: Agent, projectId: string) => ({
    active,
    deps,
    dirtyThreads,
    instructionsText: agent.isolated
      ? [
          agent.rules,
          agent.inForce,
          "Isolated work can use only the listed Life lookups. Report missing access and any uncertainty.",
        ]
          .filter(Boolean)
          .join("\n\n")
      : agent.pluginChat
        ? (agent.rules ?? "")
        : instructionsOf(agent, Object.keys(toolDoorsOf())),
    lastKnownRuns,
    observed: agent.pluginChat
      ? (what: string) => () => observed(what)(new Error("Plugin chat"))
      : observed,
    projectId,
    projectTitle: lifeTitleOf(basename(agent.folder) || "Life"),
    r,
    retitle,
    steerInto,
    stopLeftTasks,
    stopRun,
    suggestionAborts,
    title: lifeTitleOf(agent.title),
    titles,
    unload,
    unconfirmed,
    unloading,
  });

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
  const refusalOn =
    (instanceId: string) =>
    async (
      mode?: "interactive"
    ): Promise<{ detail: string; refusal: PrePromptRefusal } | undefined> => {
      let client: T3Client;
      try {
        ({ client } = await up());
      } catch (error) {
        // Only a known availability failure is resumable; anything else stays generic.
        if (
          !(error instanceof T3CallFailed || error instanceof T3ServerRefused)
        ) {
          throw error;
        }
        return {
          detail: `the embedded T3 server couldn't check ${instanceId}: ${errorOf(error).error}`,
          refusal: { reason: "check_unavailable" },
        };
      }
      try {
        const why = await unlistedRefusal(client, instanceId);
        // T3 may still be checking a cold provider. Only an interactive request can ask it to refresh.
        if (why !== undefined && mode === "interactive") {
          await client.refreshProvider(instanceId);
          return await unlistedRefusal(client, instanceId);
        }
        return why;
      } catch (error) {
        if (error instanceof T3CallFailed) {
          return {
            detail: `the embedded T3 server couldn't check ${instanceId}: ${errorOf(error).error}`,
            refusal: { reason: "check_unavailable" },
          };
        }
        throw error;
      }
    };
  const runtimeOn = (instanceId: string): Runtime => {
    const checkRefusal = refusalOn(instanceId);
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
        talk(agent, ref, message, planKeeperOf(agent.id)),
      start: (agent, brief) =>
        talk(agent, null, brief, planKeeperOf(agent.id), undefined, true),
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
        if (dirtyThreads.has(ref) && running !== undefined) {
          const r = await running.catch((error: unknown) => {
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

  return {
    activeTurn: (threadId) => active.get(threadId),
    admissionSecret: () => currentAdmissionSecret,
    attachNativeTurn: async (input) => {
      const { agent, messageId, onAdopted, threadId } = input;
      if (active.has(threadId)) {
        throw new SessionLive(`session ${threadId} runs a turn`);
      }
      suggestionAborts.get(threadId)?.();
      const r = await up();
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
          onUpdate: planKeeperOf(agent.id),
          threadId,
        }
      );
      return { ...handle, modelSelection };
    },
    chatClient: async () => (await up()).client,
    projectionOf: async (threadId) => (await up()).client.projection(threadId),
    providerSetup: async (ask) => {
      if ("instanceId" in ask && ask.instanceId === "plugin-chat")
        throw new Error("Private chat provider.");
      const { client } = await up();
      if (isAccountAct(ask)) {
        // Unsure or done, his screens follow what T3 now holds.
        try {
          return await runAccountAct(client, ask);
        } finally {
          await refreshAgentChoices(client).catch(observed("choices"));
        }
      }
      const answer = await runProviderSetup(client, ask);
      // His picker follows what he just changed, not the next poll; a read changes nothing.
      if (
        ask.op !== "list" &&
        (ask.op !== "sign-in-state" ||
          (!Array.isArray(answer) && answer.phase === "succeeded"))
      ) {
        await refreshAgentChoices(client).catch(observed("choices"));
      }
      return answer;
    },
    refreshChoices: async () => await refreshAgentChoices((await up()).client),
    tidyThreads: (db) => {
      tidying ??= up()
        .then(({ client }) => tidyThreadList(db, client))
        .finally(() => {
          tidying = undefined;
        });
      return tidying;
    },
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
