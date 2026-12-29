import {
  registeredPluginActions,
  registeredPluginTools,
} from "../../plugins/loader";
import { CONNECTOR_TOOLS } from "../http/mcp";
import type { ConnectorTool } from "../http/mcp-tool";

export type AssistantPowerGroupId = "read" | "update" | "act" | "plugins";

export interface AssistantPowerGroup {
  id: AssistantPowerGroupId;
  title: string;
  items: readonly string[];
  tools: readonly string[];
}

export interface AssistantPowers {
  groups: readonly AssistantPowerGroup[];
  cannotDo: readonly string[];
}

/**
 * Exhaustive classification of every built-in tool exposed to an external assistant
 * (`surfaces.includes("connector") && !ownerAppOnly`). Adding a connector tool without
 * classifying it fails `assistant-powers.test.ts` and throws at runtime.
 */
export const EXTERNAL_TOOL_GROUPS: Readonly<
  Record<string, Exclude<AssistantPowerGroupId, "plugins">>
> = {
  // Read your memory and messages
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

  // Update your memory, to-dos, calendar, and settings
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

  // Talk to Life, run agents, and act on cards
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
  sleep_host: "Put your computer to sleep",
};

export interface ReadAssistantPowersOptions {
  /** Override built-in connector tools (for tests). */
  tools?: readonly Pick<ConnectorTool, "name" | "ownerAppOnly" | "surfaces">[];
  /** Override live plugin tools (for tests). */
  pluginTools?: readonly { name: string; pluginId: string }[];
  /** Override live plugin actions (for tests). */
  pluginActions?: readonly { name: string; pluginId: string }[];
  /** True once deletions and plugin approvals require a tap in the owner's Life app (Builder 5 / gap 4). */
  ownerAppOnlyDeletionsAndPlugins?: boolean;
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
  const ownerOnlyDeletionsAndPlugins =
    options.ownerAppOnlyDeletionsAndPlugins === true;

  const grouped: Record<Exclude<AssistantPowerGroupId, "plugins">, string[]> = {
    read: [],
    update: [],
    act: [],
  };
  const seenOwnerOnly: string[] = [];

  for (const t of tools) {
    if (!t.surfaces.includes("connector")) continue;
    if (t.ownerAppOnly) {
      if (!(t.name in OWNER_APP_ONLY_LIMITS)) {
        throw new Error(
          `Unclassified ownerAppOnly connector tool "${t.name}" in OWNER_APP_ONLY_LIMITS`
        );
      }
      seenOwnerOnly.push(t.name);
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
      title: "Read your memory and messages",
      items: [
        "Search and open your chats, emails, recorded conversations, Apple Notes, screen words, payments, places visited, files, and Life's pages on people, organizations, projects, areas, and days.",
        "Read your open to-dos, calendar appointments Life added, running matters, pending approval cards, Life thread, active agents, instructions, settings, connected Lives, and live activity feed.",
      ],
      tools: grouped.read,
    },
    {
      id: "update",
      title: "Update your memory, to-dos, calendar, and settings",
      items: [
        "Save notes you ask it to remember, correct facts, speaker names, or conversation titles, and update your directory (people, organizations, projects, areas, goals).",
        "Add, edit, or complete to-do items, and remove or restore calendar appointments Life added.",
        "Change Life settings (except turning plugins on, which requires your tap in the Life app), instructions, local chat marks, and thread appearance; open Mac setup steps; revoke paired apps.",
        ownerOnlyDeletionsAndPlugins
          ? "Preview memory deletions (confirming a deletion requires your tap in the Life app)."
          : "Preview and confirm memory deletions.",
      ],
      tools: grouped.update,
    },
    {
      id: "act",
      title: "Talk to Life, run agents, and act on cards",
      items: [
        "Send messages to Ask Life and start, stop, or manage your registered agents.",
        "Send approval cards to your phone or Mac, and request Face ID / Touch ID or a computer unlock.",
        ownerOnlyDeletionsAndPlugins
          ? "Answer pending cards in your name, including sending an approved message draft or closing a matter (except plugin approvals and plugin actions)."
          : "Answer pending cards in your name, including sending an approved message draft or closing a matter.",
      ],
      tools: grouped.act,
    },
  ];

  const pluginNames = [
    ...new Set([
      ...pluginTools.map((t) => t.pluginId),
      ...pluginActions.map((a) => a.pluginId),
    ]),
  ].sort();
  if (pluginNames.length > 0) {
    groups.push({
      id: "plugins",
      title: "Use your enabled plugins",
      items: [
        `Run read-only tools and propose card-gated actions from enabled plugins (${pluginNames.join(", ")}).`,
      ],
      tools: [
        ...pluginTools.map((t) => t.name),
        ...pluginActions.map((a) => a.name),
      ],
    });
  }

  const cannotDo: string[] = [
    ...(seenOwnerOnly.length > 0
      ? [
          "Act directly in your chats, reconnect messaging networks, mint pairing codes, manage connected Lives, sleep your computer, or change AI accounts.",
        ]
      : []),
    "Control your computer screen, run admin commands, or unlock your computer without your approval on your phone or Mac.",
    ownerOnlyDeletionsAndPlugins
      ? "Turn plugins on, confirm memory deletions, or approve plugins and plugin actions without your tap in the Life app."
      : "Turn plugins on without your tap in the Life app.",
  ];

  return { groups, cannotDo };
}
