import {
  constants,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import {
  isOtherOpenRouterModel,
  PI_FLASH,
  ModelSelection,
} from "../../../core/model-selection";
import { writePrivate } from "../../../core/secret";
import { MAIN_THREAD, READS_THREAD } from "../send-guard";

// The settings Life holds in the embedded T3 server's own settings file (`<base>/userdata/settings.json`, T3's server settings file,
// `apps/server/src/config.ts` at the pin): each upstream feature that would start work without a turn Life authorized,
// or reach the network at idle beyond provider upkeep, kept off by configuration (no patch). Written before every launch
// over whatever the file holds, so no client of the server can leave one on. Citations are to
// `packages/contracts/src/settings.ts` at the pin (`ServerSettings`) unless named. Provider instances, their checks and
// updates are T3's own (the owner's direction of 19 Dec 2026: T3 owns setup, sign-in, installs, updates and the
// catalog): Life writes none of them; he turns instances on or off, signs in and updates from setup's Agents page
// (`t3-provider-setup.ts`), through T3's own calls.

/**
 * How long T3 keeps the main session's idle provider session loaded after a turn, so his next words start none (T3's
 * own default is 2 minutes). The one number of its kind: change it here (`.claude/rules/agent-service.md`).
 */
export const MAIN_SESSION_READY_MS = 20 * 60_000;

/** Each key Life sets, and why. */
export const T3_SETTINGS_LIFE_HOLDS = {
  // Usage-limit recovery never restarts a thread on its own (line 1586).
  autoResumeLimitedThreads: false,
  // No `git fetch` in the background: the battery-saver profile sets its interval to 0
  // (`packages/shared/src/backgroundActivitySettings.ts:46-49`).
  backgroundActivity: { profile: "battery-saver" },
  // Compact Codex context asynchronously beside turns (scoped to Codex only by patch 0011).
  backgroundCompactionDrivers: ["codex"],
  backgroundCompactionEnabled: true,
  // A run cut by a restart is never continued by T3 (line 1503, on by default upstream).
  continueThreadsAfterServerUpdate: false,
  // No authenticated client reaches other loopback ports through T3 (line 1515, on by default upstream).
  enablePreviewTunnel: false,
  // No OTLP export: no traces, metrics or logs address (`packages/contracts/src/settings.ts:1121-1125`).
  observability: { otlpLogsUrl: "", otlpMetricsUrl: "", otlpTracesUrl: "" },
  // No guest sharing or OAuth MCP gateway (lines 1603, 1622).
  guestSharingEnabled: false,
  mcpGatewayEnabled: false,
  // Life's T3 patch 0015: route Life's two loopback MCP doors through T3's gateway under host-armed per-turn credentials.
  hostArmedMcpServers: ["agent_service", "life_connector"],
  // Prevent Claude's resume_return AskUserQuestion dialog (which Life does not answer) while leaving native auto-compaction intact.
  idleCompaction: "off",
  // Life's T3 patch 0017: the main session's threads alone; every other thread keeps T3's 2 minutes.
  idleTimeoutMsOnThreads: { [MAIN_THREAD]: MAIN_SESSION_READY_MS },
  // Hold an OS sleep inhibitor while any run is active (upstream default; explicitly held).
  keepAwakeWhileAgentsWork: true,
  // Predict the owner's next prompt on main-session threads only (line 1616; scoped by Life's T3 patch 0010).
  promptSuggestionsEnabled: true,
  promptSuggestionsOnThreads: [MAIN_THREAD],
  // No workflow runs (line 1610).
  workflowsEnabled: false,
  // Life's T3 patch 0006 and the server's `CODEX_HOME`: agents start fresh, with only what Life gives them (the owner's ruling of 23 Dec
  // 2026). On Claude and Codex nothing of his own setup loads: settings, instruction files, skills, plugins, hooks, MCP
  // servers, apps and connectors; Codex runs in Life's own home. On Pi no extension of his does; its instruction files,
  // skills and MCP servers still do, until it has a home of Life's own (`plan/2026-12-23-fresh-agents.md`).
  personalConfig: false,
  // Life's T3 patch 0006: a `reads` turn's thread runs with Codex's hosted web search off: its open-page fetch would let
  // work a stranger's words started send what it read to any address (Claude's reads turn refuses its WebSearch too).
  hostedWebSearchOffThreads: [READS_THREAD],
} as const;

/** What the server stored: any object; anything else is replaced whole. */
const storedSettings = z.record(z.string(), z.unknown());

/**
 * What Life runs on the server beyond keeping features off (`t3-runtime.ts` gives it): the MCP servers every session
 * gets (T3's `McpServers`) and the send guard as T3's tool hooks (`settings.toolHooks`, Life's T3 patch 0004).
 */
export interface T3LifeSettings {
  autoUpdateProviders?: boolean;
  backgroundCompaction?: boolean;
  keepAwake?: boolean;
  mcpServers: Record<string, unknown>;
  promptSuggestions?: boolean;
  toolHooks: unknown[];
}

/**
 * The keys a project's override never sets: Life's holds and its MCP servers (T3's `mcpServers` is project-scoped:
 * an override could switch Life's bridges off). T3 reads `toolHooks` from the server's settings alone.
 */
const PROJECT_HELD_KEYS = new Set([
  ...Object.keys(T3_SETTINGS_LIFE_HOLDS),
  "mcpServers",
]);

/**
 * `overrides` (T3's `projectSettingsOverrides`) without any key Life holds in any project: a project's override
 * could otherwise undo a hold, like switching Life's MCP servers off or continuing runs cut by a restart
 * (`PROJECT_SCOPED_SERVER_SETTING_KEYS`; the owner's app may write project settings, `T3_OWNER_PAIRING_SCOPES`). Pure.
 */
const projectOverridesOf = (overrides: unknown): unknown => {
  const parsed = storedSettings.safeParse(overrides);
  if (!parsed.success) {
    return overrides;
  }
  return Object.fromEntries(
    Object.entries(parsed.data).map(([project, o]) => {
      const each = storedSettings.safeParse(o);
      if (!each.success) {
        return [project, o];
      }
      return [
        project,
        Object.fromEntries(
          Object.entries(each.data).filter(
            ([key]) => !PROJECT_HELD_KEYS.has(key)
          )
        ),
      ];
    })
  );
};

/** Personal agent MCP server names Life switches off inside its embedded T3 (its own `life_connector` + `agent_service` bridges already serve Life over loopback; a remote personal `life` entry stalls Codex resume by ~5 s). */
const DISABLED_AGENT_MCP_SERVERS = ["life"] as const;

const disabledAgentMcpServersOf = (stored: unknown): string[] => {
  const existing = Array.isArray(stored)
    ? stored.filter((v): v is string => typeof v === "string")
    : [];
  return [...new Set([...existing, ...DISABLED_AGENT_MCP_SERVERS])];
};

/** `current` with every key Life holds set to Life's value and Life's tool hooks always written; anything else the server stored is kept (its provider instances T3's own). Pure. */
export function t3SettingsOf(
  current: unknown,
  life: T3LifeSettings = { mcpServers: {}, toolHooks: [] }
): Record<string, unknown> {
  const parsed = storedSettings.safeParse(current);
  const stored: Record<string, unknown> = parsed.success ? parsed.data : {};
  // Convert the embedded server's own saved choice before T3 starts. Keep its account and options.
  const backup = ModelSelection.extend({ model: z.string().trim() }).safeParse(
    stored.fallbackModelSelection
  ).data;
  return {
    ...stored,
    ...(backup && isOtherOpenRouterModel(backup.model)
      ? { fallbackModelSelection: { ...backup, model: PI_FLASH } }
      : {}),
    ...("projectSettingsOverrides" in stored
      ? {
          projectSettingsOverrides: projectOverridesOf(
            stored.projectSettingsOverrides
          ),
        }
      : {}),
    ...T3_SETTINGS_LIFE_HOLDS,
    ...(life.autoUpdateProviders === undefined
      ? {}
      : { autoUpdateProviders: life.autoUpdateProviders }),
    backgroundCompactionEnabled:
      life.backgroundCompaction ??
      T3_SETTINGS_LIFE_HOLDS.backgroundCompactionEnabled,
    disabledAgentMcpServers: disabledAgentMcpServersOf(
      stored.disabledAgentMcpServers
    ),
    keepAwakeWhileAgentsWork:
      life.keepAwake ?? T3_SETTINGS_LIFE_HOLDS.keepAwakeWhileAgentsWork,
    promptSuggestionsEnabled:
      life.promptSuggestions ?? T3_SETTINGS_LIFE_HOLDS.promptSuggestionsEnabled,
    mcpServers: life.mcpServers,
    toolHooks: life.toolHooks,
  };
}

/** Writes Life's settings into the server's settings file `file`, private to this user. */
export function writeT3Settings(file: string, life?: T3LifeSettings) {
  let current: unknown = {};
  if (existsSync(file)) {
    try {
      current = JSON.parse(readFileSync(file, "utf-8"));
    } catch {
      current = {};
    }
  }
  const next = t3SettingsOf(current, life);
  if (
    next.fallbackModelSelection !==
    storedSettings.safeParse(current).data?.fallbackModelSelection
  ) {
    copyFileSync(
      file,
      `${file}.before-flash-${crypto.randomUUID()}`,
      constants.COPYFILE_EXCL
    );
  }
  writePrivate(file, `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * An account added before 23 Dec 2026 shared his own Codex home: its links to what Life's home `home` doesn't hold
 * stay, and Codex would read his instructions and MCP servers through them. So every link of an added account's home
 * (T3's `providers/codex/<id>/account`) that points outside `home` goes; the file it pointed at stays, and T3 links
 * the home's own entries again. Changes nothing the second time.
 */
export function unlinkForeignCodexLinks(base: string, home: string) {
  const accounts = join(base, "userdata", "providers", "codex");
  if (!existsSync(accounts)) {
    return;
  }
  for (const id of readdirSync(accounts)) {
    const account = join(accounts, id, "account");
    if (!existsSync(account)) {
      continue;
    }
    for (const entry of readdirSync(account, { withFileTypes: true })) {
      const link = join(account, entry.name);
      if (
        entry.isSymbolicLink() &&
        dirname(resolve(account, readlinkSync(link))) !== resolve(home)
      ) {
        unlinkSync(link);
      }
    }
  }
}
