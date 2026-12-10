import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { CONNECTOR_TOOLS } from "@life/server/src/host/http/mcp";

// Every connector tool file holds one domain's tools (`connector.structure.tool-files`): the table names each file's
// domain by its tools; a tool defined in another file, or a file the table doesn't know, fails.

const TOOLS = join(LIFE_CODE_DIR, "apps/server/src/host/http/tools");

/** Each tool file and the tools of its one domain. */
const TOOL_DOMAINS: Record<string, readonly string[]> = {
  "agent-tools.ts": [
    "ask_main_session",
    "change_registered_agent",
    "read_registered_agents",
  ],
  "appointment-tools.ts": ["change_appointment", "read_appointments"],
  "decision-tools.ts": [
    "answer_decision",
    "read_inbox",
    "read_thread",
    "request_decision",
  ],
  "design-tools.ts": ["change_design", "read_design_catalog"],
  "directory-tools.ts": ["change_directory_entry"],
  "event-tools.ts": ["read_new_events"],
  "instruction-tools.ts": [
    "read_instructions",
    "record_instruction",
    "tell_life",
  ],
  "life-status-tools.ts": [
    "read_action_log",
    "read_integrations",
    "read_life_status",
    "read_memory_changes",
    "read_processing_runs",
    "read_resource_samples",
  ],
  "matter-tools.ts": ["read_matter", "read_matters"],
  "memory-correction-tools.ts": ["correct_memory", "delete_from_memory"],
  "memory-read-tools.ts": [
    "fetch",
    "read_area_page",
    "read_chats",
    "read_day",
    "read_observation",
    "read_people_and_organizations",
    "read_person_pictures",
    "read_places_visited",
    "search",
  ],
  "messaging-tools.ts": [
    "act_in_chat",
    "change_chat_marks",
    "read_chat_list",
    "read_chat_page",
    "read_message_versions",
    "read_quick_suggestions",
    "read_voice_note_words",
    "search_chat_messages",
    "translate_text",
  ],
  "money-tools.ts": ["read_payments", "read_spending"],
  "pairing-tools.ts": ["revoke_paired_app"],
  "setting-tools.ts": ["change_setting", "open_mac_step", "read_settings"],
  "todo-list-tools.ts": ["change_todo_item", "read_open_todo_items"],
};

/** The tools each file defines (a definition's `name: "<tool>"` line), files with none left out. */
const definedOf = (texts: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(texts)
      .map(
        ([file, text]) =>
          [
            file,
            [...text.matchAll(/^\s+name: "([a-z_]+)",$/gm)]
              .map((m) => m[1] as string)
              .sort(),
          ] as const
      )
      .filter(([, names]) => names.length > 0)
  );

/** What breaks the table: a tool in a file other than its domain's, or a file with tools the table doesn't name. */
const misplacedOf = (
  table: Record<string, readonly string[]>,
  defined: Record<string, string[]>
) =>
  Object.entries(defined).flatMap(([file, names]) =>
    names
      .filter((name) => !table[file]?.includes(name))
      .map((name) => `${name} in ${file}`)
  );

test("tool-files-one-domain: each connector tool file defines exactly its domain's tools, and the table covers the registry", () => {
  const texts = Object.fromEntries(
    readdirSync(TOOLS)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => [f, readFileSync(join(TOOLS, f), "utf8")])
  );
  const defined = definedOf(texts);
  expect(misplacedOf(TOOL_DOMAINS, defined)).toEqual([]);
  expect(defined).toEqual(
    Object.fromEntries(
      Object.entries(TOOL_DOMAINS).map(([f, n]) => [f, [...n].sort()])
    )
  );
  expect(new Set(CONNECTOR_TOOLS.map((t) => t.name))).toEqual(
    new Set(Object.values(TOOL_DOMAINS).flat())
  );
  // Rejecting fixture: `revoke_paired_app` defined among the settings' tools.
  expect(
    misplacedOf(TOOL_DOMAINS, {
      "setting-tools.ts": ["read_settings", "revoke_paired_app"],
    })
  ).toEqual(["revoke_paired_app in setting-tools.ts"]);
});
