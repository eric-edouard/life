import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { writeJson } from "../../../core/files";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { pushIdOf } from "../../../core/push-id";
import { CONNECTOR_WRITES } from "../../../core/write-allowlists";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { CONNECTOR_TOOLS } from "../mcp";
import { compiledToolOf, lifeServerOf, tool } from "../mcp-tool";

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
  for (const write of CONNECTOR_TOOLS.filter(
    (t) => t.name === "save_owner_words_to_memory"
  )) {
    expect(() =>
      tool(lifeServerOf("connector", server), {
        ...write,
        surfaces: ["connector", "reads"],
      })
    ).toThrow("save_owner_words_to_memory is not a read");
  }
});

const ToolsListReply = z.object({
  result: z.object({
    tools: z.array(z.object({ name: z.string() })),
  }),
});
const ToolTextReply = z.object({
  result: z
    .object({
      content: z.array(z.object({ text: z.string() })).optional(),
    })
    .optional(),
});

test("tools/list gives the connector's tools in their families' order, then the shared writes", async () => {
  const raw: unknown = (
    await rpc(
      await token({ agent: undefined, client_id: "phone", phone: true }),
      "tools/list"
    )
  ).json;
  expect(ToolsListReply.parse(raw).result.tools.map((t) => t.name)).toEqual([
    "search",
    "fetch",
    "read_day",
    "read_current_situation",
    "read_people_and_organizations",
    "read_area_page_by_area_or_project",
    "read_chat_history",
    "read_places_visited",
    "read_observation",
    "read_people_and_organization_pictures",
    "search_phone",
    "read_life_status",
    "read_processing_runs",
    "read_memory_changes",
    "read_action_log",
    "read_integrations",
    "read_hey_life_readiness",
    "read_hey_life_request_end",
    "read_system_resource_samples",
    "read_screen_words_today",
    "read_matters",
    "read_matter",
    "read_pending_owner_requests",
    "read_life_conversation",
    "answer_request_for_owner",
    "read_registered_agents",
    "read_agent_work",
    "ask_life",
    "read_instructions",
    "read_settings",
    "estimate_history",
    "read_design_catalog",
    "read_open_todo_items",
    "read_life_calendar_appointment",
    "read_next_calendar_event",
    "read_model_spending",
    "read_chat_list",
    "read_messaging_chat_page",
    "read_message_versions",
    "adapt_message_to_chat_language",
    "read_voice_note_transcript",
    "search_chat_messages",
    "read_chat_notification",
    "act_in_chat",
    "reconnect_messaging_network",
    "remove_messaging_network",
    "read_events_since_cursor",
    "mint_pairing_code",
    "read_connected_lives",
    "manage_connected_life",
    "sleep_host",
    "change_ai_account",
    "submit_request_for_owner",
    "request_owner_face_id",
    "ask_owner_to_unlock_host",
    "change_registered_agent",
    "correct_memory",
    "delete_from_memory",
    "change_todo_item",
    "remove_or_restore_life_appointment",
    "save_owner_words_to_memory",
    "change_setting",
    "change_directory_entry",
    "apply_owner_instruction",
    "change_local_chat_state",
    "change_design",
    "open_mac_setup_step",
    "revoke_paired_app",
  ]);
});

/**
 * Every argument key Life's own clients send (the phone's `MCPLifeAPI` in `LifeAPI.swift` and the structs it encodes;
 * the embedded T3's MCP gateway sends only the agent tool server's own tools' arguments, `read_agent_turn_context` with none): each is in its tool's
 * input, so a strict input never refuses one of his apps' calls. A key the phone starts sending is added here first.
 */
const PHONE_KEYS: Record<string, string[]> = {
  act_in_chat: ["chat", "act", "message", "key", "confirmed", "typing"],
  manage_connected_life: [
    "action",
    "confirmed",
    "name",
    "peer",
    "personRef",
    "rule",
    "token",
    "trust",
  ],
  read_connected_lives: ["includeHidden", "limit", "peer", "personRef"],
  answer_request_for_owner: [
    "ref",
    "options",
    "ownerVerified",
    "excludeVoices",
    "note",
    "person",
    "name",
    "undo",
    "rate",
    "edit",
    "until",
    "revise",
  ],
  ask_life: [
    "catalog",
    "files",
    "matter",
    "phoneChanges",
    "react",
    "screen",
    "siri",
    "stop",
    "tap",
    "words",
    "wroteAt",
  ],
  remove_or_restore_life_appointment: ["action", "appointment"],
  change_local_chat_state: [
    "chats",
    "person",
    "matter",
    "source",
    "pinned",
    "mutedUntil",
    "archived",
    "markedUnread",
    "hide",
    "unhide",
    "hiddenInLife",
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
    "options",
    "said",
  ],
  change_setting: ["acceptsRetention", "changes", "confirmed"],
  change_todo_item: ["kind", "title", "due", "said"],
  save_owner_words_to_memory: ["said"],
  correct_memory: ["kind", "correction"],
  delete_from_memory: ["refs", "said", "confirm"],
  fetch: ["id"],
  mint_pairing_code: [],
  sleep_host: ["confirmed"],
  change_ai_account: [
    "act",
    "confirmed",
    "creditId",
    "instanceId",
    "savedCount",
  ],
  open_mac_setup_step: ["step"],
  read_life_calendar_appointment: ["pushId", "appointment"],
  read_next_calendar_event: [],
  read_chat_list: [
    "archived",
    "before",
    "ifNot",
    "includeHidden",
    "merged",
    "sources",
  ],
  read_messaging_chat_page: [
    "chat",
    "person",
    "before",
    "after",
    "around",
    "includeHidden",
    "limit",
  ],
  read_design_catalog: ["ifNot"],
  read_pending_owner_requests: ["pushId"],
  read_hey_life_readiness: [],
  read_instructions: ["history"],
  read_integrations: [],
  read_matter: ["id"],
  read_message_versions: ["message"],
  read_people_and_organizations: ["includeHidden"],
  read_people_and_organization_pictures: ["ids"],
  read_registered_agents: [],
  read_settings: [],
  estimate_history: ["from"],
  remove_messaging_network: ["confirmed", "network"],
  read_life_conversation: ["before", "ifNot", "includeHidden", "pushId"],
  read_voice_note_transcript: ["message"],
  ...Object.fromEntries([
    [
      "reconnect_messaging_network",
      ["network", "flow", "loginId", "stepId", "type", "answers"],
    ],
  ]),
  apply_owner_instruction: [
    "scope",
    "text",
    "said",
    "effect",
    "until",
    "replaces",
    "via",
  ],
  submit_request_for_owner: ["typed"],
  revoke_paired_app: ["client", "confirmed"],
  search_chat_messages: ["q", "before", "sources"],
  search_phone: ["query", "tier", "limit"],
  adapt_message_to_chat_language: ["chat", "into", "text"],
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

describe("exact alert pushId fetch resolution", (): void => {
  test("fetch resolves an exact alert pushId to its messageRef for direct notification routing", async (): Promise<void> => {
    const storePath: string = join(
      LIFE_STATE_DIR,
      "watch",
      "exact-alerts.json"
    );
    const alertId = "alrt_0123456789ab";
    writeJson(storePath, {
      alerts: [
        {
          at: "2026-12-17T08:00:00.000Z",
          channel: "gmail",
          eventId: "gmail:m_alert_1",
          id: alertId,
          instructionId: "ins_1",
          silent: false,
        },
      ],
      cursor: undefined,
      seen: {},
      unsent: [],
    });
    try {
      const raw: unknown = (
        await rpc(await token(), "tools/call", {
          arguments: { id: pushIdOf(alertId) },
          name: "fetch",
        })
      ).json;
      const text = ToolTextReply.parse(raw).result?.content?.[0]?.text ?? "";
      expect(JSON.parse(text)).toMatchObject({
        channel: "gmail",
        eventId: "gmail:m_alert_1",
        id: alertId,
        messageRef: "msg:gmail|gmail:m_alert_1",
      });
    } finally {
      await rm(storePath, { force: true });
    }
  });
});

test("date-time and date schemas drop Zod's leap-year pattern while keeping format, description, and strict runtime validation", () => {
  const readChat = CONNECTOR_TOOLS.find((t) => t.name === "read_chat_history");
  expect(readChat).toBeDefined();
  if (!readChat) return;
  const compiled = compiledToolOf(readChat);
  const SchemaProps = z.object({
    properties: z.record(
      z.string(),
      z.object({
        description: z.string().optional(),
        format: z.string().optional(),
        pattern: z.string().optional(),
      })
    ),
  });
  const props = SchemaProps.parse(
    compiled.schema["~standard"].jsonSchema.input({ target: "draft-2020-12" })
  ).properties;
  expect(props.before?.format).toBe("date-time");
  expect(typeof props.before?.description).toBe("string");
  expect(props.before?.pattern).toBeUndefined();
  expect(props.from).toMatchObject({
    description: "Earliest day",
    format: "date",
  });
  expect(props.from?.pattern).toBeUndefined();
  // Runtime validation still refuses the exact same bad date and date-time.
  expect(compiled.parse({ from: "2026-02-30", who: "Sam" }).success).toBe(
    false
  );
  expect(
    compiled.parse({ before: "2026-02-30T10:00:00Z", who: "Sam" }).success
  ).toBe(false);
  expect(
    compiled.parse({
      before: "2026-02-28T10:00:00Z",
      from: "2026-02-28",
      who: "Sam",
    }).success
  ).toBe(true);
});
