import { expect, test } from "bun:test";
import { McpServer } from "@modelcontextprotocol/server";
import { CONNECTOR_WRITES } from "../../../core/names";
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

test("tools/list gives the connector's tools in their families' order", async () => {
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
    "read_design_catalog",
    "read_matters",
    "read_matter",
    "read_inbox",
    "read_thread",
    "request_decision",
    "answer_decision",
    "read_registered_agents",
    "change_registered_agent",
    "ask_main_session",
    "correct_memory",
    "delete_from_memory",
    "tell_life",
    "change_directory_entry",
    "read_instructions",
    "record_instruction",
    "read_settings",
    "change_setting",
    "open_mac_step",
    "revoke_paired_app",
    "change_design",
    "change_todo_item",
    "read_open_todo_items",
    "read_appointments",
    "change_appointment",
    "read_spending",
    "read_chat_list",
    "read_chat_page",
    "read_message_versions",
    "read_quick_suggestions",
    "translate_text",
    "read_voice_note_words",
    "search_chat_messages",
    "change_chat_marks",
    "act_in_chat",
    "read_new_events",
  ]);
});
