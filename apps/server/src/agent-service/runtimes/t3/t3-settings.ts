import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

import {
  ISOLATED_MAIN_THREAD,
  ISOLATED_READS_THREAD,
  MAIN_THREAD,
  READS_THREAD,
  READS_THREAD_PREFIXES,
} from "../../../agent-service-reads/t3-thread-class";
import { writePrivate } from "../../../core/secret";

// The settings Life holds in the embedded T3 server's own settings file (`<base>/userdata/settings.json`, T3's server settings file,
// `apps/server/src/config.ts` at the pin): each upstream feature that would start work without a turn Life authorized,
// or reach the network at idle beyond provider upkeep, kept off by configuration (no patch). Written before every launch
// over whatever the file holds, so no client of the server can leave one on. Citations are to
// `packages/contracts/src/settings.ts` at the pin (`ServerSettings`) unless named. Provider instances, their checks and
// updates are T3's own (the owner's direction of 19 Dec 2026: T3 owns setup, sign-in, installs, updates and the
// catalog): Life writes only the private plugin-chat Pi instance (28 Dec 2026); he turns instances on or off, signs in and updates from setup's Agents page
// (`t3-provider-setup.ts`), through T3's own calls.

/**
 * How long T3 keeps the main session's idle provider session loaded after a turn, so his next words start none (T3's
 * own default is 2 minutes). The one number of its kind: change it here (`.claude/rules/agent-service.md`).
 */
export const MAIN_SESSION_READY_MS = 20 * 60_000;

/** T3's own tools the send guard refuses on every thread whatever they are given (`t3-server.test.ts` asks it). */
export const T3_TOOLS_ALWAYS_REFUSED = [
  "ci_logs",
  "ci_rerun",
  "comment_on_issue",
  "create_issue",
  "create_threads",
  "delete_scheduled_task",
  "device_close",
  "device_list",
  "device_open",
  "device_screenshot",
  "html_preview",
  "html_render",
  "link_issue",
  "link_pull_request",
  "link_pull_requests",
  "list_issues",
  "list_scheduled_tasks",
  "list_thread_issues",
  "list_thread_pull_requests",
  "preview_act",
  "preview_click",
  "preview_dialog",
  "preview_drag",
  "preview_evaluate",
  "preview_hover",
  "preview_navigate",
  "preview_open",
  "preview_press",
  "preview_recording_start",
  "preview_recording_stop",
  "preview_resize",
  "preview_scroll",
  "preview_select",
  "preview_set_appearance",
  "preview_snapshot",
  "preview_status",
  "preview_type",
  "preview_upload",
  "preview_wait_for",
  "pull_request_create",
  "pull_request_list",
  "pull_request_merge",
  "pull_request_read",
  "pull_request_respond",
  "pull_request_review",
  "pull_request_update",
  "read_issue",
  "read_pull_request_guide",
  "request_secret",
  "run_scheduled_task_now",
  "schedule_task",
  "send_to_user",
  "set_issue_state",
  "t3_attachment_discard",
  "t3_attachment_prepare_upload",
  "t3_background_wait",
  "t3_environment_link",
  "t3_environment_preferences_update",
  "t3_environment_unlink",
  "t3_feedback",
  "t3_mcp_server_update",
  "t3_mcp_servers_read",
  "t3_pending_request",
  "t3_pending_request_list",
  "t3_pending_request_read",
  "t3_pending_request_respond",
  "t3_preview_close",
  "t3_preview_list",
  "t3_project_clone",
  "t3_project_create",
  "t3_project_delete",
  "t3_project_read",
  "t3_project_update",
  "t3_queue",
  "t3_queue_cancel",
  "t3_queue_edit",
  "t3_queue_list",
  "t3_queue_promote_to_steer",
  "t3_queue_read",
  "t3_queue_reorder",
  "t3_submit_output",
  "t3_theme_read",
  "t3_theme_set",
  "t3_thread_configuration",
  "t3_thread_configure",
  "t3_thread_force_stop",
  "t3_thread_fork",
  "t3_thread_group",
  "t3_thread_handoff",
  "t3_thread_import",
  "t3_thread_merge_back",
  "t3_thread_organize",
  "t3_thread_send_attachments",
  "t3_thread_start",
  "t3_thread_transfer",
  "t3_thread_transfers",
  "t3_widget_delete",
  "t3_widget_list",
  "t3_widget_set",
  "t3_workflow",
  "t3_workflow_stop",
  "t3_worktree_handoff",
  "t3_worktree_status",
  "unlink_issue",
  "unlink_pull_request",
  "unlink_pull_requests",
  "unwatch_pull_request",
  "update_scheduled_task",
  "watch_pull_request",
  "write_pull_request_guides",
] as const;

/** T3 tools allowed on full-power turns (discovery, tasks, peer-forwarding) that `readsRefusalOf` always refuses on read-only threads. */
export const T3_FULL_ONLY_TOOLS = [
  "delegate_task",
  "orchestrator_capabilities",
  "t3_environment_links",
  "t3_environment_read",
  "t3_project_list",
  "t3_thread_interrupt",
  "t3_thread_launch",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_search",
  "t3_thread_send",
  "t3_thread_update",
  "t3_thread_wait",
  "t3_worktree_list",
  "task_cancel",
  "task_status",
] as const;

/** Provider tools the send guard always refuses on every thread (`providerAskRefusalOf`, `providerPublishRefusalOf`). */
const PROVIDER_TOOLS_ALWAYS_REFUSED = [
  "AskUserQuestion",
  "DesignSync",
  "PublishPlugin",
  "PushNotification",
  "RemoteTrigger",
  "SavePlugin",
  "SendUserFile",
  "ShareOnboardingGuide",
] as const;

/** Claude's own helpers and extras, left off main-session and read-only threads. */
const HELPER_TOOLS = [
  "Agent",
  "Artifact",
  "ReportFindings",
  "ScheduleWakeup",
  "Task",
  "Workflow",
] as const;

/** Tools left off main-session threads: helpers (`mainHelperRefusalOf`) and unused Claude tools. */
const MAIN_DISALLOWED_TOOLS = [
  ...HELPER_TOOLS,
  ...t3ToolNamesOf("delegate_task"),
] as const;

/** Tools left off read-only threads (`readsRefusalOf` refuses every T3 and built-in tool). */
const READS_DISALLOWED_TOOLS = [
  ...HELPER_TOOLS,
  ...T3_FULL_ONLY_TOOLS.flatMap(t3ToolNamesOf),
] as const;

/** Tool `name` as Claude names it on each of T3's two servers (`T3_OWN_TOOL`). */
function t3ToolNamesOf(name: string) {
  return [`mcp__t3-code__${name}`, `mcp__t3_code_direct__${name}`];
}

/** Each key Life sets, and why. */
export const T3_SETTINGS_LIFE_HOLDS = {
  // Usage-limit recovery never restarts a thread on its own (line 1586).
  autoResumeLimitedThreads: false,
  // No `git fetch` in the background: the battery-saver profile sets its interval to 0
  // (`packages/shared/src/backgroundActivitySettings.ts:46-49`).
  backgroundActivity: { profile: "battery-saver" },
  // Compact a long session on a copy beside its turns: Codex by itself (patch 0011) and the main session's Claude, whose
  // copy T3 swaps in while he is not asking (patch 0018; the owner's yes of 28 Dec 2026), so no ask waits for a compaction.
  backgroundCompactionDrivers: ["codex"],
  backgroundCompactionEnabled: true,
  claudePreparedCompactionOnThreads: [MAIN_THREAD],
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
  /** Life's T3 patch 0023: when `agentAccess === "ask"`, clamps execution/launch runtimeMode and blocks non-host upgrades. */
  hostMaxRuntimeMode: null as "approval-required" | null,
  // Prevent Claude's resume_return AskUserQuestion dialog (which Life does not answer) while leaving native auto-compaction intact.
  idleCompaction: "off",
  // Life's T3 patch 0017: the main session's threads alone; every other thread keeps T3's 2 minutes.
  idleTimeoutMsOnThreads: { [MAIN_THREAD]: MAIN_SESSION_READY_MS },
  // Hold an OS sleep inhibitor while any run is active (upstream default; explicitly held).
  keepAwakeWhileAgentsWork: true,
  // Predict the owner's next prompt on main-session threads only (line 1616; scoped by Life's T3 patch 0010).
  promptSuggestionsEnabled: true,
  promptSuggestionsOnThreads: [MAIN_THREAD],
  // Life's threads sit in one group of his T3 app (`t3-thread-list.ts`); T3 refuses groups while this is off.
  threadGroupsEnabled: true,
  // No workflow runs (line 1610).
  workflowsEnabled: false,
  // Life's T3 patch 0006 and the server's `CODEX_HOME`: agents start fresh, with only what Life gives them (the owner's ruling of 23 Dec
  // 2026). Nothing of his own setup loads: instruction files, skills, plugins, hooks, MCP servers, apps and connectors;
  // Codex runs in Life's own home, and Pi on his Pi sign-in and model list with its flags keeping the rest out.
  personalConfig: false,
  // Life's T3 patch 0006: a `reads` turn's thread runs with Codex's hosted web search off: its open-page fetch would let
  // work a stranger's words started send what it read to any address (Claude's reads turn refuses its WebSearch too).
  hostedWebSearchOffThreads: READS_THREAD_PREFIXES,
  // Life's T3 patch 0006: the main session's Claude threads start without tools it has no use for, about a third of
  // their descriptions (the owner's ask of 23 Dec 2026): a claude.ai page the send guard refuses on every thread anyway,
  // a scripted workflow is a worker's, and a wakeup dies with the turn (`change_reminder` and a Matter's waits do that
  // job). A worker keeps its own list.
  // On every thread (`""`), the T3 tools the send guard always refuses: listed, agents called them and were refused
  // each time (28 Dec 2026). The guard stays the guarantee; `delegate_task` is refused on the main session's alone.
  claudeDisallowedToolsOnThreads: {
    "": [
      ...T3_TOOLS_ALWAYS_REFUSED.flatMap(t3ToolNamesOf),
      ...PROVIDER_TOOLS_ALWAYS_REFUSED,
    ],
    [MAIN_THREAD]: MAIN_DISALLOWED_TOOLS,
    [ISOLATED_MAIN_THREAD]: MAIN_DISALLOWED_TOOLS,
    [READS_THREAD]: READS_DISALLOWED_TOOLS,
    [ISOLATED_READS_THREAD]: READS_DISALLOWED_TOOLS,
  },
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
  /** Whether `agentAccess === "ask"` enforces `"approval-required"` in T3 (patch 0023). */
  hostMaxRuntimeMode?: "approval-required" | null;
  keepAwake?: boolean;
  mcpServers: Record<string, unknown>;
  promptSuggestions?: boolean;
  toolHooks: unknown[];
}

/**
 * The keys a project's override never sets: Life's holds and its MCP servers (T3's `mcpServers` is project-scoped:
 * an override could switch Life's tool doors off). T3 reads `toolHooks` from the server's settings alone.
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

/** Personal agent MCP server names Life switches off inside its embedded T3 (its own `life_connector` + `agent_service` doors already serve Life over loopback; a remote personal `life` entry stalls Codex resume by ~5 s). */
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
  return {
    ...stored,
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
    hostMaxRuntimeMode:
      life.hostMaxRuntimeMode ?? T3_SETTINGS_LIFE_HOLDS.hostMaxRuntimeMode,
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
  writePrivate(file, `${JSON.stringify(next, null, 2)}\n`);
}
