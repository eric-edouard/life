import { describe, expect, it } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { CONNECTOR_TOOLS } from "@life/server/src/host/http/mcp";

// Every connector tool file holds one domain's tools (`connector.structure.tool-files`): the table names each file's
// domain by its tools; a tool defined in another file, or a file the table doesn't know, fails.

const TOOLS = join(LIFE_CODE_DIR, "apps/server/src/host/http/tools");

/** Each tool file and the tools of its one domain. */
const TOOL_DOMAINS: Record<string, readonly string[]> = {
  "agent-tools.ts": [
    "ask_life",
    "change_registered_agent",
    "read_agent_work",
    "read_registered_agents",
  ],
  "appointment-tools.ts": [
    "remove_or_restore_life_appointment",
    "read_calendar",
    "read_life_calendar_appointment",
    "read_next_calendar_event",
  ],
  "owner-request-tools.ts": [
    "answer_request_for_owner",
    "read_pending_owner_requests",
    "read_life_conversation",
    "request_owner_face_id",
    "ask_owner_to_unlock_host",
    "submit_request_for_owner",
  ],
  "design-tools.ts": ["change_design", "read_design_catalog"],
  "directory-tools.ts": ["change_directory_entry"],
  "event-tools.ts": ["read_events_since_cursor"],
  "instruction-tools.ts": [
    "read_instructions",
    "apply_owner_instruction",
    "save_owner_words_to_memory",
  ],
  "life-status-tools.ts": [
    "read_action_log",
    "read_hey_life_readiness",
    "read_hey_life_request_end",
    "read_integrations",
    "read_life_status",
    "read_memory_changes",
    "read_processing_runs",
    "read_screen_words_today",
    "read_system_resource_samples",
  ],
  "matter-tools.ts": ["read_matter", "read_matters"],
  "memory-correction-tools.ts": ["correct_memory", "delete_from_memory"],
  "memory-read-tools.ts": [
    "fetch",
    "read_area_page_by_area_or_project",
    "read_chat_history",
    "read_current_situation",
    "read_day",
    "read_observation",
    "read_people_and_organizations",
    "read_people_and_organization_pictures",
    "read_places_visited",
    "search",
    "search_phone",
  ],
  "messaging-tools.ts": [
    "act_in_chat",
    "change_local_chat_state",
    "read_chat_list",
    "read_chat_notification",
    "read_messaging_chat_page",
    "read_message_versions",
    "read_voice_note_transcript",
    "reconnect_messaging_network",
    "remove_messaging_network",
    "search_chat_messages",
    "adapt_message_to_chat_language",
  ],
  "money-tools.ts": ["read_payments", "read_model_spending"],
  "host-tools.ts": ["sleep_host", "read_storage_protection"],
  "ai-account-tools.ts": ["change_ai_account"],
  "pairing-tools.ts": ["mint_pairing_code", "revoke_paired_app"],
  "peer-connector-tools.ts": ["manage_connected_life", "read_connected_lives"],
  "setting-tools.ts": [
    "change_setting",
    "estimate_history",
    "open_mac_setup_step",
    "read_settings",
  ],
  "todo-list-tools.ts": ["change_todo_item", "read_open_todo_items"],
};

/** The tools each file defines (a definition's `name: "<tool>"` line), files with none left out. */
const definedOf = (texts: Record<string, string>): Record<string, string[]> =>
  Object.fromEntries(
    Object.entries(texts)
      .map(
        ([file, text]) =>
          [
            file,
            [...text.matchAll(/^\s+name: "(?<tool>[a-z_]+)",$/gmu)]
              .map((m) => m.groups?.tool ?? "")
              .toSorted((a, b) => a.localeCompare(b)),
          ] as const
      )
      .filter(([, names]) => names.length > 0)
  );

/** What breaks the table: a tool in a file other than its domain's, or a file with tools the table doesn't name. */
const misplacedOf = (
  table: Record<string, readonly string[]>,
  defined: Record<string, string[]>
): string[] =>
  Object.entries(defined).flatMap(([file, names]) =>
    names
      .filter((name) => !table[file]?.includes(name))
      .map((name) => `${name} in ${file}`)
  );

describe("connector tool files", () => {
  it("tool-files-one-domain: each connector tool file defines exactly its domain's tools, and the table covers the registry", async () => {
    const files = (await readdir(TOOLS)).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts")
    );
    const texts = Object.fromEntries(
      await Promise.all(
        files.map(
          async (f) => [f, await Bun.file(join(TOOLS, f)).text()] as const
        )
      )
    );
    const defined = definedOf(texts);
    expect(misplacedOf(TOOL_DOMAINS, defined)).toStrictEqual([]);
    expect(defined).toStrictEqual(
      Object.fromEntries(
        Object.entries(TOOL_DOMAINS).map(([f, n]) => [
          f,
          n.toSorted((a, b) => a.localeCompare(b)),
        ])
      )
    );
    expect(new Set(CONNECTOR_TOOLS.map((t) => t.name))).toStrictEqual(
      new Set(Object.values(TOOL_DOMAINS).flat())
    );
    // Rejecting fixture: `revoke_paired_app` defined among the settings' tools.
    expect(
      misplacedOf(TOOL_DOMAINS, {
        "setting-tools.ts": ["read_settings", "revoke_paired_app"],
      })
    ).toStrictEqual(["revoke_paired_app in setting-tools.ts"]);
  });
});
