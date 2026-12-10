import { expect, test } from "bun:test";
import { McpServer } from "@modelcontextprotocol/server";
import { CONNECTOR_WRITES } from "../../../core/write-allowlists";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { CONNECTOR_TOOLS } from "../mcp";
import { lifeServerOf, tool } from "../mcp-tool";

test("the send guard's list (`CONNECTOR_WRITES`) is exactly the connector's tools that are not reads, those switched off included", () => {
  expect(
    CONNECTOR_TOOLS.filter((t) => t.access !== "read")
      .map((t) => t.name)
      .sort()
  ).toEqual([...CONNECTOR_WRITES].sort());
  // Only a read is on the reads-only server: declaring otherwise is refused when it is registered.
  expect(
    CONNECTOR_TOOLS.filter(
      (t) => t.access !== "read" && t.surfaces.includes("reads")
    )
  ).toEqual([]);
  const server = new McpServer({ name: "Life", version: "1.0.0" });
  for (const write of CONNECTOR_TOOLS.filter((t) => t.name === "tell_life")) {
    expect(() =>
      tool(lifeServerOf("connector", server), {
        ...write,
        surfaces: ["connector", "reads"],
      })
    ).toThrow("tell_life is not a read");
  }
});

test("tools/list gives the connector's tools in their families' order, then the shared writes", async () => {
  const { json } = await rpc(await token(), "tools/list");
  expect(json.result.tools.map((t: { name: string }) => t.name)).toEqual([
    "search",
    "fetch",
    "read_day",
    "read_people_and_organizations",
    "read_area_page",
    "read_chats",
    "read_places_visited",
    "read_observation",
    "read_person_pictures",
    "read_life_status",
    "read_processing_runs",
    "read_memory_changes",
    "read_action_log",
    "read_integrations",
    "read_resource_samples",
    "read_matters",
    "read_matter",
    "read_inbox",
    "read_thread",
    "answer_decision",
    "read_registered_agents",
    "ask_main_session",
    "read_instructions",
    "read_settings",
    "read_design_catalog",
    "read_open_todo_items",
    "read_appointments",
    "read_spending",
    "read_chat_list",
    "read_chat_page",
    "read_message_versions",
    "read_quick_suggestions",
    "translate_text",
    "read_voice_note_words",
    "search_chat_messages",
    "act_in_chat",
    "read_new_events",
    "request_decision",
    "change_registered_agent",
    "correct_memory",
    "delete_from_memory",
    "change_todo_item",
    "change_appointment",
    "tell_life",
    "change_setting",
    "change_directory_entry",
    "record_instruction",
    "change_chat_marks",
    "change_design",
    "open_mac_step",
    "revoke_paired_app",
  ]);
});

/**
 * Every argument key Life's own clients send (the phone's `MCPLifeAPI` in `LifeAPI.swift` and the structs it encodes;
 * the plugin and pi send only the door's own tools' arguments, `read_packet` with none): each is in its tool's
 * input, so a strict input never refuses one of his apps' calls. A key the phone starts sending is added here first.
 */
const PHONE_KEYS: Record<string, string[]> = {
  act_in_chat: ["chat", "act", "message", "key", "confirmed", "typing"],
  answer_decision: [
    "ref",
    "options",
    "note",
    "person",
    "name",
    "undo",
    "rate",
    "edit",
    "until",
    "revise",
  ],
  ask_main_session: [
    "catalog",
    "files",
    "matter",
    "phoneChanges",
    "react",
    "screen",
    "stop",
    "tap",
    "words",
    "wroteAt",
  ],
  change_appointment: ["action", "appointment"],
  change_chat_marks: [
    "chats",
    "person",
    "source",
    "pinned",
    "mutedUntil",
    "archived",
    "markedUnread",
    "hide",
    "unhide",
    "notify",
  ],
  change_design: ["change"],
  change_directory_entry: [
    "kind",
    "action",
    "id",
    "text",
    "called",
    "number",
    "order",
    "languages",
    "said",
  ],
  change_registered_agent: [
    "action",
    "agent",
    "runtime",
    "model",
    "effort",
    "said",
  ],
  change_setting: ["changes", "confirmed"],
  correct_memory: ["kind", "correction"],
  delete_from_memory: ["refs", "said", "confirm"],
  fetch: ["id"],
  open_mac_step: ["step"],
  read_appointments: ["pushId", "appointment"],
  read_chat_list: ["archived", "before", "ifNot", "merged", "sources"],
  read_chat_page: ["chat", "person", "before", "after", "around", "limit"],
  read_design_catalog: ["ifNot"],
  read_inbox: ["pushId"],
  read_instructions: ["history"],
  read_integrations: [],
  read_matter: ["id"],
  read_message_versions: ["message"],
  read_people_and_organizations: [],
  read_person_pictures: ["ids"],
  read_quick_suggestions: ["chat", "pushId"],
  read_registered_agents: [],
  read_settings: [],
  read_thread: ["before", "ifNot"],
  read_voice_note_words: ["message"],
  record_instruction: [
    "scope",
    "text",
    "said",
    "effect",
    "until",
    "replaces",
    "via",
  ],
  request_decision: ["typed"],
  revoke_paired_app: ["client", "confirmed"],
  search_chat_messages: ["q", "before", "sources"],
  translate_text: ["chat", "into", "text"],
};

test("every argument key his phone's app sends is in its tool's input (strict inputs refuse only strangers)", () => {
  const missing = Object.entries(PHONE_KEYS).flatMap(([name, keys]) => {
    const t = CONNECTOR_TOOLS.find((x) => x.name === name);
    return t
      ? keys.filter((k) => !(k in t.input.shape)).map((k) => `${name}.${k}`)
      : [`${name}: no such tool`];
  });
  expect(missing).toEqual([]);
});
