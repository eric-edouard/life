import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";

import { isPluginChatThread } from "../../../agent-service-reads/t3-thread-class";
import {
  clearRootSessions,
  linkRootSession,
  setTurnRecipients,
} from "../../../core/agent-acts";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { ROOT_SESSIONS, TURN_RECIPIENTS } from "../../../core/paths";
import { settings } from "../../../core/settings";
import {
  AGENT_TOOL_PORT,
  T3_CLAIM_AND_ARM_PATH,
  T3_RELEASE_CLAIM_PATH,
} from "../../../host/connector/connector-http";
import type { PlanStep } from "../../contracts/contract";
import { holdTurnSessionInStore } from "../../store/agent-session-writes";
import { recordTurnPlanInStore } from "../../store/turn-writes";
import { isReadingThisLife } from "../connector-reads";
import { agentEnvOf, guardToolHooksOf } from "../send-guard-env";
import { inTurnSpendingStop, runningUsdOf } from "../spending-in-turn";
import type { T3Client, T3Endpoint } from "./t3-client";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import type { T3LifeSettings, T3Server } from "./t3-server";
import { REAL_T3_SERVER_DEPS, startT3Server } from "./t3-server";
import type { RunningT3, T3TurnDeps } from "./t3-turn";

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
export const threadError = (id: string, error: unknown) =>
  isPluginChatThread(id) ? new Error("Plugin chat") : error;

/** Logs a side step's failure that the run carries on without (a stop, a steer, an unload). */
export const observed = (what: string) => (error: unknown) => {
  log("agent-service.runtime", {
    runtime: "t3",
    step: what,
    what: "t3.side_step_failed",
    ...errorOf(error),
  });
};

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

export async function syncLiveSettings(r: RunningT3): Promise<void> {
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
}

export interface T3ProcessHost {
  admissionSecret: () => string | undefined;
  running: () => Promise<RunningT3> | undefined;
  up: () => Promise<RunningT3>;
}

export function createT3ProcessHost(
  deps: T3RuntimeDeps,
  onServerExit: (code: unknown) => void
): T3ProcessHost {
  let running: Promise<RunningT3> | undefined;
  let currentAdmissionSecret: string | undefined;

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
        running = undefined;
        onServerExit(code);
      });
      return r;
    })();
    running.catch(() => {
      running = undefined;
    });
    return running;
  };

  return {
    admissionSecret: () => currentAdmissionSecret,
    running: () => running,
    up,
  };
}
