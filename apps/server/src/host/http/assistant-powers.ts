import {
  registeredPluginActions,
  registeredPluginTools,
} from "../../plugins/loader";
import { listInstalledPlugins } from "../../plugins/plugin-state";
import { CONNECTOR_TOOLS } from "./mcp";
import type { ConnectorTool } from "./mcp-tool";

export type AssistantPowerGroupId = "read" | "update" | "act" | "plugins";

export interface AssistantPowerGroup {
  id: AssistantPowerGroupId;
  title: string;
  detail: string;
  tools: readonly string[];
}

export interface AssistantPowers {
  groups: readonly AssistantPowerGroup[];
  onlyYou: string;
  ownerAppOnlyTools: readonly string[];
}

/**
 * Exhaustive classification of every built-in tool exposed to an external assistant
 * (`surfaces.includes("connector") && !ownerAppOnly`). Adding a connector tool without
 * classifying it fails `assistant-powers.test.ts` and throws at runtime.
 */
export const EXTERNAL_TOOL_GROUPS: Readonly<
  Record<string, Exclude<AssistantPowerGroupId, "plugins">>
> = {
  // Read your memory
  adapt_message_to_chat_language: "read",
  fetch: "read",
  read_action_log: "read",
  read_agent_work: "read",
  read_area_page_by_area_or_project: "read",
  read_chat_history: "read",
  read_chat_list: "read",
  read_connected_lives: "read",
  read_current_situation: "read",
  read_day: "read",
  read_design_catalog: "read",
  read_events_since_cursor: "read",
  read_hey_life_readiness: "read",
  estimate_history: "read",
  read_instructions: "read",
  read_integrations: "read",
  read_life_calendar_appointment: "read",
  read_life_conversation: "read",
  read_life_status: "read",
  read_matter: "read",
  read_matters: "read",
  read_memory_changes: "read",
  read_message_versions: "read",
  read_messaging_chat_page: "read",
  read_model_spending: "read",
  read_next_calendar_event: "read",
  read_observation: "read",
  read_open_todo_items: "read",
  read_payments: "read",
  read_pending_owner_requests: "read",
  read_people_and_organization_pictures: "read",
  read_people_and_organizations: "read",
  read_places_visited: "read",
  read_processing_runs: "read",
  read_registered_agents: "read",
  read_screen_words_today: "read",
  read_settings: "read",
  read_system_resource_samples: "read",
  read_voice_note_transcript: "read",
  search: "read",
  search_chat_messages: "read",
  search_phone: "read",

  // Change things
  apply_owner_instruction: "update",
  change_design: "update",
  change_directory_entry: "update",
  change_local_chat_state: "update",
  change_setting: "update",
  change_todo_item: "update",
  correct_memory: "update",
  delete_from_memory: "update",
  open_mac_setup_step: "update",
  remove_or_restore_life_appointment: "update",
  revoke_paired_app: "update",
  save_owner_words_to_memory: "update",

  // Act for you
  answer_request_for_owner: "act",
  ask_life: "act",
  ask_owner_to_unlock_host: "act",
  change_registered_agent: "act",
  request_owner_face_id: "act",
  submit_request_for_owner: "act",
};

/**
 * Exhaustive classification of every `ownerAppOnly` connector tool, used to verify
 * that new owner-app-only tools stay accounted for in the consent page's limits.
 */
export const OWNER_APP_ONLY_LIMITS: Readonly<Record<string, string>> = {
  act_in_chat:
    "Act directly in your chats (react, unsend, typing, read receipts)",
  change_ai_account: "Change your AI accounts",
  manage_connected_life: "Manage connected Lives",
  mint_pairing_code: "Create pairing codes",
  read_chat_notification: "Read raw push notification payloads",
  read_hey_life_request_end: "Read Hey Life voice handoff state",
  reconnect_messaging_network: "Reconnect messaging networks",
  remove_messaging_network: "Remove messaging networks",
  read_storage_protection: "Check disk protection",
  sleep_host: "Put your computer to sleep",
};

export interface ReadAssistantPowersOptions {
  /** Override built-in connector tools (for tests). */
  tools?: readonly Pick<ConnectorTool, "name" | "ownerAppOnly" | "surfaces">[];
  /** Override live plugin tools (for tests). */
  pluginTools?: readonly { name: string; pluginId: string }[];
  /** Override live plugin actions (for tests). */
  pluginActions?: readonly { name: string; pluginId: string }[];
  /** Override plugin id -> display name lookup (for tests). */
  pluginNames?: Readonly<Record<string, string>>;
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/**
 * Derives the exact powers and limits of an external assistant connected via OAuth
 * directly from `CONNECTOR_TOOLS` and currently enabled plugins.
 */
export function readAssistantPowers(
  options: ReadAssistantPowersOptions = {}
): AssistantPowers {
  const tools = options.tools ?? CONNECTOR_TOOLS;
  const pluginTools = options.pluginTools ?? registeredPluginTools();
  const pluginActions = options.pluginActions ?? registeredPluginActions();

  const grouped: Record<Exclude<AssistantPowerGroupId, "plugins">, string[]> = {
    read: [],
    update: [],
    act: [],
  };
  const ownerAppOnlyTools: string[] = [];

  for (const t of tools) {
    if (!t.surfaces.includes("connector")) continue;
    if (t.ownerAppOnly) {
      if (!(t.name in OWNER_APP_ONLY_LIMITS)) {
        throw new Error(
          `Unclassified ownerAppOnly connector tool "${t.name}" in OWNER_APP_ONLY_LIMITS`
        );
      }
      ownerAppOnlyTools.push(t.name);
      continue;
    }
    const group = EXTERNAL_TOOL_GROUPS[t.name];
    if (!group) {
      throw new Error(
        `Unclassified external connector tool "${t.name}" in EXTERNAL_TOOL_GROUPS`
      );
    }
    grouped[group].push(t.name);
  }

  const groups: AssistantPowerGroup[] = [
    {
      id: "read",
      title: "Read your memory",
      detail: "Chats, mail, recordings, notes, people, places and payments.",
      tools: grouped.read,
    },
    {
      id: "update",
      title: "Change things",
      detail: "Facts, to-dos, calendar events Life added, and settings.",
      tools: grouped.update,
    },
    {
      id: "act",
      title: "Act for you",
      detail:
        "Run your agents and answer Life’s cards. Answering a card can send its message.",
      tools: grouped.act,
    },
  ];

  const pluginIds = [
    ...new Set([
      ...pluginTools.map((t) => t.pluginId),
      ...pluginActions.map((a) => a.pluginId),
    ]),
  ].sort();
  if (pluginIds.length > 0) {
    const installedNames =
      options.pluginNames ??
      Object.fromEntries(
        listInstalledPlugins().flatMap((p) =>
          p.id !== undefined ? [[p.id, p.name ?? p.id] as const] : []
        )
      );
    const displayNames = pluginIds.map((id) => installedNames[id] ?? id);
    groups.push({
      id: "plugins",
      title: "Use your plugins",
      detail: `${joinNames(displayNames)}.`,
      tools: [
        ...pluginTools.map((t) => t.name),
        ...pluginActions.map((a) => a.name),
      ],
    });
  }

  // Reflects live code enforcement: #6442 / #6464 (deletions & plugin approvals),
  // #6469 / Gap 64 (turning plugins on & widening allowed chats), Mac-link-only boundaries,
  // and the 8 `ownerAppOnly` connector tools.
  const onlyYou =
    "Delete memories, turn plugins on, approve plugins, widen plugin chats, control your screen, or unlock your computer.";

  return { groups, onlyYou, ownerAppOnlyTools };
}
