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
