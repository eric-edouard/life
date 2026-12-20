import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { LIFE_CODE_DIR } from "../../core/paths";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";

// Bidirectional cross-version iPhone <-> Host MCP compatibility gate:
//   Direction A (Shipped older iPhone -> Current Host): replays actual shipped TestFlight 0.14.0
//     payloads (including `read_registered_agents` `{ limit: 100 }`) against the current MCP server.
//   Direction B (Upcoming iPhone Kit source -> Current Host AND Released Host contract snapshot):
//     parses every `readPages("<tool>")` and `client.call("<tool>")` call in `apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift`
//     and verifies (1) every paged call is backed by `limit`/`cursor` on the current host, and (2) every tool call
//     matches the pinned released-host contract (exposing any breaking mismatch against already-released hosts).

const ToolCallBody = z.object({
  error: z.object({ message: z.string().optional() }).optional(),
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
});

const ToolsListBody = z.object({
  result: z
    .object({
      tools: z
        .array(
          z.object({
            inputSchema: z
              .object({
                properties: z.record(z.string(), z.unknown()).optional(),
              })
              .optional(),
            name: z.string(),
          })
        )
        .optional(),
    })
    .optional(),
});

interface ShippedPhoneCall {
  args: Record<string, unknown>;
  name: string;
  note: string;
}

const SHIPPED_IPHONE_CALLS: ShippedPhoneCall[] = [
  {
    args: { limit: 100 },
    name: "read_registered_agents",
    note: "TestFlight 0.14.0 Settings › Your agents paged call",
  },
  {
    args: {},
    name: "read_registered_agents",
    note: "Unpaged agent list call",
  },
  {
    args: { limit: 100 },
    name: "read_people_and_organizations",
    note: "Shipped iPhone People list paged call",
  },
  {
    args: {},
    name: "read_people_and_organizations",
    note: "Shipped iPhone People default call",
  },
  {
    args: { limit: 100 },
    name: "read_instructions",
    note: "Shipped iPhone Instructions paged call",
  },
  {
    args: {},
    name: "read_instructions",
    note: "Shipped iPhone Instructions default call",
  },
  {
    args: {},
    name: "read_life_status",
    note: "Shipped iPhone home/status probe",
  },
  {
    args: { query: "dinner" },
    name: "search",
    note: "Shipped iPhone search call",
  },
];

/**
 * Truthful contract snapshot of tools supported by the actual `v0.14.0` release tag.
 * Notice `read_registered_agents` is truthfully `paged: false` on `v0.14.0` (its schema was `z.object({})`
 * with `versioned: true`, i.e., `ifNot` only — fixed to accept `{ limit, cursor }` in #4075).
 */
const V0_14_0_HOST_CONTRACT: Record<string, { paged: boolean }> = {
  act_in_chat: { paged: false },
  adapt_message_to_chat_language: { paged: false },
  answer_request_for_owner: { paged: false },
  apply_owner_instruction: { paged: false },
  ask_life: { paged: false },
  change_design: { paged: false },
  change_directory_entry: { paged: false },
  change_local_chat_state: { paged: false },
  change_registered_agent: { paged: false },
  change_setting: { paged: false },
  change_todo_item: { paged: false },
  correct_memory: { paged: false },
  delete_from_memory: { paged: false },
  fetch: { paged: false },
  mint_pairing_code: { paged: false },
  open_mac_setup_step: { paged: false },
  read_chat_history: { paged: false },
  read_chat_list: { paged: false },
  read_day: { paged: false },
  read_design_catalog: { paged: false },
  read_events_since_cursor: { paged: false },
  read_instructions: { paged: true },
  read_integrations: { paged: false },
  read_life_calendar_appointment: { paged: false },
  read_life_conversation: { paged: false },
  read_life_status: { paged: false },
  read_matter: { paged: false },
  read_matters: { paged: true },
  read_message_versions: { paged: false },
  read_messaging_chat_page: { paged: false },
  read_model_spending: { paged: false },
  read_pending_owner_requests: { paged: true },
  read_people_and_organization_pictures: { paged: false },
  read_people_and_organizations: { paged: true },
  read_registered_agents: { paged: false },
  read_settings: { paged: false },
  read_voice_note_transcript: { paged: false },
  reconnect_messaging_network: { paged: false },
  remove_or_restore_life_appointment: { paged: false },
  revoke_paired_app: { paged: false },
  save_owner_words_to_memory: { paged: false },
  search: { paged: false },
  search_chat_messages: { paged: false },
  submit_request_for_owner: { paged: false },
};

/**
 * Explicitly acknowledged compatibility gaps between current iPhone `LifeAPI.swift` and `v0.14.0` hosts.
 * Any NEW breaking call added to `LifeAPI.swift` fails Direction C until either made backwards-compatible
 * with released hosts or explicitly recorded here with its fixing PR / minimum host version.
 */
const KNOWN_V0_14_0_HOST_GAPS: Record<string, string> = {
  read_registered_agents:
    "v0.14.0 declared z.object({}) + versioned (ifNot only); paged { limit, cursor } added in #4075 (host >= 0.14.1).",
};

describe("bidirectional cross-version iPhone <-> host MCP compatibility gate", () => {
  test("Direction A: every shipped iPhone client tool payload succeeds without Unknown argument errors", async () => {
    const auth = await token();
    for (const call of SHIPPED_IPHONE_CALLS) {
      const reply = await rpc(auth, "tools/call", {
        arguments: call.args,
        name: call.name,
      });
      expect(reply.res.status, `${call.name} (${call.note}) HTTP status`).toBe(
        200
      );
      const body = ToolCallBody.parse(reply.json);
      expect(
        body.error,
        `${call.name} (${call.note}) JSON-RPC error`
      ).toBeUndefined();
      const text = (body.result?.content ?? [])
        .map((c) => c.text ?? "")
        .join("\n");
      expect(
        text.trim().length,
        `${call.name} (${call.note}) returned non-empty payload`
      ).toBeGreaterThan(0);
      expect(
        text,
        `${call.name} (${call.note}) must not reject shipped client arguments`
      ).not.toContain("Invalid arguments");
      expect(
        text,
        `${call.name} (${call.note}) must not reject unknown argument`
      ).not.toContain("Unknown argument");
      expect(
        body.result?.isError,
        `${call.name} (${call.note}) isError`
      ).not.toBe(true);
    }
  });

  test("Direction B: every iPhone LifeAPI.swift tool & readPages call matches current host schema and released-host contract", async () => {
    const lifeApi = readFileSync(
      join(LIFE_CODE_DIR, "apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift"),
      "utf8"
    );
    const pagedCalls = [
      ...new Set(
        [...lifeApi.matchAll(/readPages\(\s*"(?<tool>[a-z_]+)"/gu)].map(
          (m) => m.groups?.tool ?? ""
        )
      ),
    ].filter((name) => name !== "");
    const directCalls = [
      ...new Set(
        [...lifeApi.matchAll(/client\.call\(\s*"(?<tool>[a-z_]+)"/gu)].map(
          (m) => m.groups?.tool ?? ""
        )
      ),
    ].filter((name) => name !== "");

    expect(pagedCalls.length).toBeGreaterThanOrEqual(3);
    expect(directCalls.length).toBeGreaterThanOrEqual(10);

    const auth = await token();
    const reply = await rpc(auth, "tools/list", {});
    expect(reply.res.status).toBe(200);
    const body = ToolsListBody.parse(reply.json);
    const byName = new Map((body.result?.tools ?? []).map((t) => [t.name, t]));

    // Every `readPages("<tool>")` in iOS Kit must advertise `limit` + `cursor` on current host,
    // AND either be paged on v0.14.0 OR explicitly recorded in KNOWN_V0_14_0_HOST_GAPS.
    for (const toolName of pagedCalls) {
      const tool = byName.get(toolName);
      expect(tool, `${toolName} registered in tools/list`).toBeDefined();
      expect(
        tool?.inputSchema?.properties,
        `${toolName} exposes limit for iPhone readPages()`
      ).toHaveProperty("limit");
      expect(
        tool?.inputSchema?.properties,
        `${toolName} exposes cursor for iPhone readPages()`
      ).toHaveProperty("cursor");
      const supportedOnV0140 = V0_14_0_HOST_CONTRACT[toolName]?.paged === true;
      const acknowledgedGap = Object.hasOwn(KNOWN_V0_14_0_HOST_GAPS, toolName);
      expect(
        supportedOnV0140 || acknowledgedGap,
        `${toolName} is paged in LifeAPI.swift but not paged on v0.14.0 and not recorded in KNOWN_V0_14_0_HOST_GAPS`
      ).toBe(true);
    }

    // Negative proof: verify the v0.14.0 contract truthfully reproduces the pilot `read_registered_agents` mismatch.
    expect(V0_14_0_HOST_CONTRACT.read_registered_agents?.paged).toBe(false);
    const v0140RegisteredAgentsSchema = z
      .object({ ifNot: z.string().optional() })
      .strict();
    const v0140Replay = v0140RegisteredAgentsSchema.safeParse({ limit: 100 });
    expect(v0140Replay.success).toBe(false);

    // Every direct `client.call("<tool>")` in iOS Kit must exist on current host AND in V0_14_0_HOST_CONTRACT (or KNOWN_V0_14_0_HOST_GAPS).
    for (const toolName of directCalls) {
      expect(
        byName.has(toolName),
        `iPhone LifeAPI tool ${toolName} must be registered on current host`
      ).toBe(true);
      expect(
        Object.hasOwn(V0_14_0_HOST_CONTRACT, toolName) ||
          Object.hasOwn(KNOWN_V0_14_0_HOST_GAPS, toolName),
        `iPhone LifeAPI tool ${toolName} must be accounted for in V0_14_0_HOST_CONTRACT or KNOWN_V0_14_0_HOST_GAPS`
      ).toBe(true);
    }
  });
});
