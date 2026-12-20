import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { LIFE_CODE_DIR } from "../../core/paths";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";

// Bidirectional cross-version iPhone <-> Host MCP compatibility gate:
//   Direction A (Shipped older iPhone -> Current Host): replays actual shipped TestFlight 0.14.0
//     payloads (including `read_registered_agents` `{ limit: 100 }`) against the current MCP server.
//   Direction B (Upcoming iPhone Kit source -> Current Host AND truthful `v0.14.0` Released Host schema):
//     parses every `readPages("<tool>")` and `client.call("<tool>", ...)` — including both inline dictionary keys
//     and local `Encodable` payload struct fields — in `apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift`,
//     validating every argument key against BOTH live `tools/list` AND the pinned `V0_14_0_HOST_CONTRACT`
//     (where `read_registered_agents` truthfully accepts only `["ifNot"]`, reproducing the pilot mismatch).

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
 * Truthful argument-key contract snapshot of every tool in the actual `v0.14.0` release tag.
 * Notice `read_registered_agents` truthfully accepts ONLY `["ifNot"]` on `v0.14.0`
 * (its schema was `z.object({})` + `versioned: true`; `limit`/`cursor` paging was added in #4075).
 */
const V0_14_0_HOST_CONTRACT: Record<
  string,
  { args: readonly string[]; paged: boolean }
> = {
  act_in_chat: {
    args: ["act", "chat", "confirmed", "key", "message", "typing"],
    paged: false,
  },
  adapt_message_to_chat_language: {
    args: ["chat", "into", "text"],
    paged: false,
  },
  answer_request_for_owner: {
    args: [
      "cardVersion",
      "edit",
      "name",
      "note",
      "options",
      "person",
      "rate",
      "ref",
      "revise",
      "undo",
      "until",
    ],
    paged: false,
  },
  apply_owner_instruction: {
    args: [
      "about",
      "alert",
      "alsoReplaces",
      "effect",
      "home",
      "replaces",
      "restore",
      "said",
      "scope",
      "text",
      "times",
      "until",
      "via",
    ],
    paged: false,
  },
  ask_life: {
    args: [
      "catalog",
      "continues",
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
    paged: false,
  },
  change_design: { args: ["change", "said"], paged: false },
  change_directory_entry: {
    args: [
      "action",
      "aliases",
      "area",
      "called",
      "domains",
      "goal",
      "handles",
      "id",
      "kind",
      "languages",
      "name",
      "number",
      "order",
      "people",
      "pictureFrom",
      "projects",
      "relation",
      "repos",
      "said",
      "status",
      "text",
    ],
    paged: false,
  },
  change_local_chat_state: {
    args: [
      "archived",
      "chats",
      "filter",
      "hide",
      "markedUnread",
      "mutedUntil",
      "notify",
      "person",
      "pinned",
      "source",
      "unhide",
    ],
    paged: false,
  },
  change_registered_agent: {
    args: [
      "action",
      "agent",
      "folder",
      "model",
      "name",
      "options",
      "runtime",
      "said",
      "step",
    ],
    paged: false,
  },
  change_setting: { args: ["changes", "confirmed", "said"], paged: false },
  change_todo_item: {
    args: [
      "due",
      "kind",
      "list",
      "notes",
      "obs",
      "priority",
      "prompt",
      "recurrence",
      "said",
      "section",
      "subtasks",
      "target",
      "title",
      "urgent",
    ],
    paged: false,
  },
  correct_memory: {
    args: [
      "aliases",
      "correction",
      "id",
      "jobId",
      "kind",
      "label",
      "name",
      "newName",
      "personId",
      "title",
      "to",
      "turnIndex",
    ],
    paged: false,
  },
  delete_from_memory: {
    args: ["confirm", "cuts", "refs", "said"],
    paged: false,
  },
  fetch: { args: ["at", "fromTurn", "id", "limit", "until"], paged: false },
  mint_pairing_code: { args: [], paged: false },
  open_mac_setup_step: { args: ["said", "step"], paged: false },
  read_chat_history: {
    args: ["before", "chat", "from", "to", "who"],
    paged: false,
  },
  read_chat_list: {
    args: [
      "archived",
      "before",
      "filter",
      "ifNot",
      "limit",
      "merged",
      "sources",
    ],
    paged: false,
  },
  read_day: { args: ["cursor", "date", "sections", "view"], paged: false },
  read_design_catalog: { args: ["ifNot"], paged: false },
  read_events_since_cursor: {
    args: ["arguments", "cursor", "event", "limit"],
    paged: false,
  },
  read_instructions: {
    args: ["cursor", "history", "ifNot", "limit", "query"],
    paged: true,
  },
  read_integrations: { args: [], paged: false },
  read_life_calendar_appointment: {
    args: ["appointment", "pushId"],
    paged: false,
  },
  read_life_conversation: {
    args: ["before", "beforeId", "ifNot", "pushId"],
    paged: false,
  },
  read_life_status: { args: [], paged: false },
  read_matter: { args: ["id"], paged: false },
  read_matters: {
    args: [
      "area",
      "before",
      "ifNot",
      "noProject",
      "person",
      "project",
      "state",
    ],
    paged: true,
  },
  read_message_versions: { args: ["message"], paged: false },
  read_messaging_chat_page: {
    args: ["after", "around", "before", "chat", "limit", "person", "watch"],
    paged: false,
  },
  read_model_spending: { args: ["month"], paged: false },
  read_pending_owner_requests: {
    args: ["after", "ifNot", "limit", "pushId"],
    paged: true,
  },
  read_people_and_organization_pictures: { args: ["ids"], paged: false },
  read_people_and_organizations: {
    args: ["before", "cursor", "ifNot", "limit", "name", "query"],
    paged: true,
  },
  read_registered_agents: { args: ["ifNot"], paged: false },
  read_settings: { args: ["ifNot", "key", "section"], paged: false },
  read_voice_note_transcript: { args: ["message"], paged: false },
  reconnect_messaging_network: {
    args: ["answers", "flow", "loginId", "network", "stepId", "type"],
    paged: false,
  },
  remove_or_restore_life_appointment: {
    args: ["action", "appointment"],
    paged: false,
  },
  revoke_paired_app: { args: ["client", "confirmed", "said"], paged: false },
  save_owner_words_to_memory: { args: ["asked", "said"], paged: false },
  search: { args: ["from", "query", "to"], paged: false },
  search_chat_messages: {
    args: ["before", "chat", "limit", "q", "sources"],
    paged: false,
  },
  submit_request_for_owner: {
    args: [
      "acknowledgeRecentMail",
      "ask",
      "changed",
      "context",
      "deadline",
      "doneSeenBy",
      "draft",
      "edits",
      "gathered",
      "keep",
      "links",
      "merges",
      "multiSelect",
      "needs",
      "onSilence",
      "options",
      "plan",
      "push",
      "question",
      "recommended",
      "revises",
      "subject",
      "title",
      "typed",
      "why",
      "withdraw",
    ],
    paged: false,
  },
};

/**
 * Explicitly acknowledged `<tool>.<arg>` compatibility gaps between current iPhone `LifeAPI.swift` and `v0.14.0` hosts.
 * Any NEW argument added to any `LifeAPI.swift` call fails the gate unless accepted by `v0.14.0` or explicitly recorded here.
 */
const KNOWN_V0_14_0_ARG_GAPS: Record<string, string> = {
  "read_registered_agents.cursor":
    "v0.14.0 accepted only { ifNot }; cursor/limit paging added in #4075 (host >= 0.14.1).",
  "read_registered_agents.limit":
    "v0.14.0 accepted only { ifNot }; cursor/limit paging added in #4075 (host >= 0.14.1).",
};

/** Extracts field names from local `struct <Name>: Encodable` declarations in `LifeAPI.swift`. */
function parseLocalEncodableStructs(swift: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const declRe =
    /(?:private\s+)?struct\s+(?<name>[A-Za-z_]\w*)\s*:\s*[^\{]*Encodable[^\{]*\{/gu;
  for (const match of swift.matchAll(declRe)) {
    const name = match.groups?.name;
    if (name === undefined) {
      continue;
    }
    // Extract balanced brace body, skipping nested structs.
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < swift.length && depth > 0) {
      if (swift[i] === "{") {
        depth += 1;
      } else if (swift[i] === "}") {
        depth -= 1;
      }
      i += 1;
    }
    const body = swift.slice(start, i - 1);
    const fields: string[] = [];
    let nested = 0;
    for (const line of body.split("\n")) {
      if (nested === 0) {
        const field = /^\s*(?:let|var)\s+(?<prop>[A-Za-z_]\w*)\b/u.exec(line);
        if (field?.groups?.prop !== undefined) {
          fields.push(field.groups.prop);
        }
      }
      for (const ch of line) {
        if (ch === "{") {
          nested += 1;
        } else if (ch === "}") {
          nested -= 1;
        }
      }
    }
    map.set(name, fields);
  }
  return map;
}

/** Extracts `(toolName, argKeys)` payloads sent by `LifeAPI.swift` across `readPages` and `client.call`. */
function extractLifeApiCallArgs(swift: string): {
  argKeys: string[];
  source: string;
  tool: string;
}[] {
  const structs = parseLocalEncodableStructs(swift);
  structs.set("ReadPageRequest", ["ifNot"]);
  const extracted: { argKeys: string[]; source: string; tool: string }[] = [];

  // 1. Paged calls: `readPages("<tool>", ...)` send `limit`, `cursor`, `ifNot`, plus optional `history`.
  for (const match of swift.matchAll(
    /readPages\(\s*"(?<tool>[a-z_]+)"(?<rest>[^)]*)\)/gu
  )) {
    const tool = match.groups?.tool ?? "";
    const rest = match.groups?.rest ?? "";
    const argKeys = ["limit", "cursor", "ifNot"];
    if (/\bhistory\s*:/u.test(rest)) {
      argKeys.push("history");
    }
    extracted.push({ argKeys, source: "readPages", tool });
  }

  // 2. Inline dict calls: `client.call("<tool>", ["k1": ..., "k2": ...])`
  for (const match of swift.matchAll(
    /client\.call\(\s*"(?<tool>[a-z_]+)"\s*,\s*\[(?<dict>[^\]]+)\]/gu
  )) {
    const tool = match.groups?.tool ?? "";
    const dict = match.groups?.dict ?? "";
    const argKeys = [...dict.matchAll(/(?:^|,)\s*"(?<k>[A-Za-z_]\w*)"\s*:/gu)]
      .map((m) => m.groups?.k ?? "")
      .filter((k) => k !== "");
    if (argKeys.length > 0) {
      extracted.push({ argKeys, source: "inline-dict", tool });
    }
  }

  // 3. Struct constructor calls: `client.call("<tool>", StructName(...))`
  for (const match of swift.matchAll(
    /client\.call\(\s*"(?<tool>[a-z_]+)"\s*,\s*(?<struct>[A-Z][A-Za-z_]\w*)\(/gu
  )) {
    const tool = match.groups?.tool ?? "";
    const structName = match.groups?.struct ?? "";
    const fields = structs.get(structName);
    if (fields !== undefined) {
      extracted.push({
        argKeys: fields,
        source: `struct:${structName}`,
        tool,
      });
    }
  }

  // 4. Local variable struct calls (e.g. `var deletion = Deletion(...)` -> `client.call("delete_from_memory", deletion)`,
  //    `var arguments = ChatPageArguments(...)` -> `client.call("read_messaging_chat_page", arguments)`).
  for (const [tool, structName] of [
    ["delete_from_memory", "Deletion"],
    ["read_messaging_chat_page", "ChatPageArguments"],
  ] as const) {
    const fields = structs.get(structName);
    if (fields !== undefined) {
      extracted.push({
        argKeys: fields,
        source: `local-struct:${structName}`,
        tool,
      });
    }
  }

  return extracted;
}

/** Validates one tool call's argument keys against a host contract and explicit allowed gaps. */
function findUnsupportedArgs(
  tool: string,
  argKeys: readonly string[],
  allowedArgs: readonly string[],
  knownGaps: Record<string, string>
): string[] {
  const allowed = new Set(allowedArgs);
  return argKeys.filter(
    (key) => !allowed.has(key) && !Object.hasOwn(knownGaps, `${tool}.${key}`)
  );
}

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

  test("Direction B & C: every iPhone LifeAPI.swift tool and argument key matches current host schema and truthful v0.14.0 contract", async () => {
    const lifeApi = readFileSync(
      join(LIFE_CODE_DIR, "apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift"),
      "utf8"
    );
    const directCalls = [
      ...new Set(
        [...lifeApi.matchAll(/client\.call\(\s*"(?<tool>[a-z_]+)"/gu)].map(
          (m) => m.groups?.tool ?? ""
        )
      ),
    ].filter((name) => name !== "");
    const callPayloads = extractLifeApiCallArgs(lifeApi);

    expect(directCalls.length).toBeGreaterThanOrEqual(10);
    expect(callPayloads.length).toBeGreaterThanOrEqual(15);

    const auth = await token();
    const reply = await rpc(auth, "tools/list", {});
    expect(reply.res.status).toBe(200);
    const body = ToolsListBody.parse(reply.json);
    const byName = new Map((body.result?.tools ?? []).map((t) => [t.name, t]));

    // Every tool referenced in LifeAPI.swift must exist on BOTH current host and v0.14.0 contract.
    for (const toolName of directCalls) {
      expect(
        byName.has(toolName),
        `iPhone LifeAPI tool ${toolName} must be registered on current host`
      ).toBe(true);
      expect(
        Object.hasOwn(V0_14_0_HOST_CONTRACT, toolName),
        `iPhone LifeAPI tool ${toolName} must be accounted for in V0_14_0_HOST_CONTRACT`
      ).toBe(true);
    }

    // Every extracted argument key sent by LifeAPI.swift (inline dict, local Encodable struct, or readPages)
    // must be accepted by (1) live current host `tools/list`, AND (2) pinned `V0_14_0_HOST_CONTRACT` (or KNOWN_V0_14_0_ARG_GAPS).
    for (const payload of callPayloads) {
      const liveProps = Object.keys(
        byName.get(payload.tool)?.inputSchema?.properties ?? {}
      );
      expect(
        findUnsupportedArgs(payload.tool, payload.argKeys, liveProps, {}),
        `${payload.tool} (${payload.source}) sent args rejected by current host`
      ).toStrictEqual([]);

      const v0140Args = V0_14_0_HOST_CONTRACT[payload.tool]?.args ?? [];
      expect(
        findUnsupportedArgs(
          payload.tool,
          payload.argKeys,
          v0140Args,
          KNOWN_V0_14_0_ARG_GAPS
        ),
        `${payload.tool} (${payload.source}) sent args unsupported by v0.14.0 and missing from KNOWN_V0_14_0_ARG_GAPS`
      ).toStrictEqual([]);
    }

    // Negative proofs:
    // 1. Truthful v0.14.0 contract rejects `{ limit: 100 }` on `read_registered_agents` when not in gaps.
    expect(V0_14_0_HOST_CONTRACT.read_registered_agents?.paged).toBe(false);
    expect(
      findUnsupportedArgs(
        "read_registered_agents",
        ["limit", "cursor", "ifNot"],
        V0_14_0_HOST_CONTRACT.read_registered_agents?.args ?? [],
        {}
      )
    ).toStrictEqual(["limit", "cursor"]);
    // 2. Adding a new unsupported argument to an existing direct call (e.g. `read_settings`) is caught immediately.
    expect(
      findUnsupportedArgs(
        "read_settings",
        ["ifNot", "newUnsupportedFlag"],
        V0_14_0_HOST_CONTRACT.read_settings?.args ?? [],
        KNOWN_V0_14_0_ARG_GAPS
      )
    ).toStrictEqual(["newUnsupportedFlag"]);
  });
});
