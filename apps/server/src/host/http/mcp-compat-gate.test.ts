import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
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
  "answer_request_for_owner.ownerVerified":
    "v0.14.0 did not accept ownerVerified; sent only on verifiesOwner cards from host >= 0.14.x (omitted when nil).",
  "read_registered_agents.cursor":
    "v0.14.0 accepted only { ifNot }; cursor/limit paging added in #4075 (host >= 0.14.1).",
  "read_registered_agents.limit":
    "v0.14.0 accepted only { ifNot }; cursor/limit paging added in #4075 (host >= 0.14.1).",
};

/** Recursively reads all `.swift` files under `dirs`. */
function readSwiftSources(dirs: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (entry.endsWith(".swift")) {
        out.set(full, readFileSync(full, "utf8"));
      }
    }
  };
  for (const dir of dirs) {
    walk(dir);
  }
  return out;
}

/** Extracts balanced delimiter body (`{...}` or `(...)`) starting right after the opening delimiter. */
function balancedBodyAfter(
  source: string,
  openIdx: number,
  openCh: "{" | "(",
  closeCh: "}" | ")"
): string {
  let depth = 1;
  let i = openIdx;
  let inString = false;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '"' && source[i - 1] !== "\\") {
      inString = !inString;
    } else if (!inString) {
      if (ch === openCh) {
        depth += 1;
      } else if (ch === closeCh) {
        depth -= 1;
      }
    }
    i += 1;
  }
  return source.slice(openIdx, i - 1);
}

/** Splits comma-separated arguments at nesting depth 0 (ignoring nested `()`, `[]`, `{}` and strings). */
function splitTopLevelArgs(argList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inString = false;
  let start = 0;
  for (let i = 0; i < argList.length; i += 1) {
    const ch = argList[i];
    if (ch === '"' && argList[i - 1] !== "\\") {
      inString = !inString;
    } else if (!inString) {
      if (ch === "(" || ch === "[" || ch === "{") {
        depth += 1;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth -= 1;
      } else if (ch === "," && depth === 0) {
        parts.push(argList.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = argList.slice(start).trim();
  if (tail !== "") {
    parts.push(tail);
  }
  return parts;
}

const braceBodyAfter = (source: string, openIdx: number) =>
  balancedBodyAfter(source, openIdx, "{", "}");

interface SwiftStructFields {
  all: string[];
  alwaysEncoded: string[];
}

/**
 * Parses every `struct <Name>: ... Encodable|Codable` across Swift sources into its encoded JSON keys.
 * Honors `CodingKey` enums (`CodingKeys` / `Key`) when present (custom `encode(to:)`), otherwise reads
 * top-level stored `let`/`var` properties (skipping `static` and computed properties) and tracks which
 * fields are always encoded (non-optional or defaulted to non-nil, vs `nil`-defaulted optionals omitted by JSONEncoder).
 */
function parseSwiftEncodableStructs(
  swiftSources: ReadonlyMap<string, string>
): Map<string, SwiftStructFields> {
  const map = new Map<string, SwiftStructFields>();
  const declRe =
    /\bstruct\s+(?<name>[A-Za-z_]\w*)\s*:\s*[^{]*\b(?:Encodable|Codable)\b[^{]*\{/gu;
  for (const swift of swiftSources.values()) {
    for (const match of swift.matchAll(declRe)) {
      const name = match.groups?.name;
      if (name === undefined) {
        continue;
      }
      const body = braceBodyAfter(swift, match.index + match[0].length);

      // Prefer explicit top-level `enum CodingKeys` / `enum Key: ... CodingKey` when declared.
      const codingKeyRe =
        /\benum\s+(?:CodingKeys|Key)\s*:\s*[^{]*CodingKey[^{]*\{/u;
      const ckMatch = codingKeyRe.exec(body);
      if (ckMatch !== null) {
        const ckBody = braceBodyAfter(body, ckMatch.index + ckMatch[0].length);
        const keys: string[] = [];
        for (const line of ckBody.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("case ")) {
            continue;
          }
          for (const part of trimmed.slice(5).split(",")) {
            const rawVal = /[=]\s*"(?<wire>[^"]+)"/u.exec(part)?.groups?.wire;
            const ident = /^\s*(?<id>[A-Za-z_]\w*)/u.exec(part)?.groups?.id;
            const wire = rawVal ?? ident;
            if (wire !== undefined) {
              keys.push(wire);
            }
          }
        }
        map.set(name, { all: keys, alwaysEncoded: keys });
        continue;
      }

      // Otherwise parse top-level stored `let`/`var` fields (skipping `static` and computed `{` properties).
      const all: string[] = [];
      const alwaysEncoded: string[] = [];
      let nested = 0;
      for (const line of body.split("\n")) {
        const trimmed = line.trim();
        if (
          nested === 0 &&
          !trimmed.startsWith("//") &&
          !/\bstatic\b/u.test(trimmed)
        ) {
          const field =
            /^(?:(?:public|internal|private|fileprivate)\s+)?(?:let|var)\s+(?<prop>[A-Za-z_]\w*)\b(?<rest>.*)$/u.exec(
              trimmed
            );
          if (field?.groups?.prop !== undefined) {
            const rest = field.groups.rest ?? "";
            // Skip computed properties (`var foo: Bar { ... }` where `{` precedes any `=`), keep stored defaults (`= [:]`).
            const braceIdx = rest.indexOf("{");
            const eqIdx = rest.indexOf("=");
            const isComputed =
              braceIdx !== -1 && (eqIdx === -1 || braceIdx < eqIdx);
            if (!isComputed) {
              all.push(field.groups.prop);
              const isOptional = /:\s*[^=]*\?\s*(?:=\s*nil)?\s*$/u.test(rest);
              if (!isOptional) {
                alwaysEncoded.push(field.groups.prop);
              }
            }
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
      map.set(name, { all, alwaysEncoded });
    }
  }
  return map;
}

/**
 * Parses `func readPages(...)` and its `ReadPageRequest(...)` call directly from `ReadPages.swift`
 * so changes to default parameter values (e.g. `history: Bool? = false`) or new fields are never missed.
 */
function parseReadPagesHelper(readPagesSwift: string): {
  alwaysKeys: string[];
  nilDefaultParams: Set<string>;
  paramToWireKey: Map<string, string>;
} {
  const sigMatch = /\bfunc\s+readPages\(/u.exec(readPagesSwift);
  if (sigMatch === null) {
    throw new Error("ReadPages.swift: missing func readPages(...)");
  }
  const sigBody = balancedBodyAfter(
    readPagesSwift,
    sigMatch.index + sigMatch[0].length,
    "(",
    ")"
  );
  const nilDefaultParams = new Set<string>();
  const nonNilDefaultParams = new Set<string>();
  for (const param of splitTopLevelArgs(sigBody)) {
    const m =
      /^(?:_\s+)?(?<name>[A-Za-z_]\w*)\s*:\s*[^=]+(?:[=]\s*(?<def>.+))?$/u.exec(
        param
      );
    const name = m?.groups?.name;
    if (name === undefined) {
      continue;
    }
    const def = m?.groups?.def?.trim();
    if (def === "nil") {
      nilDefaultParams.add(name);
    } else if (def !== undefined) {
      nonNilDefaultParams.add(name);
    }
  }

  const reqMatch = /ReadPageRequest\(/u.exec(readPagesSwift);
  if (reqMatch === null) {
    throw new Error("ReadPages.swift: missing ReadPageRequest(...) call");
  }
  const reqBody = balancedBodyAfter(
    readPagesSwift,
    reqMatch.index + reqMatch[0].length,
    "(",
    ")"
  );
  const alwaysKeys: string[] = [];
  const paramToWireKey = new Map<string, string>();
  for (const arg of splitTopLevelArgs(reqBody)) {
    const kv = /^(?<key>[A-Za-z_]\w*)\s*:\s*(?<val>.+)$/u.exec(arg);
    const key = kv?.groups?.key;
    const val = kv?.groups?.val?.trim();
    if (key === undefined || val === undefined) {
      continue;
    }
    if (nilDefaultParams.has(val)) {
      paramToWireKey.set(val, key);
    } else if (nonNilDefaultParams.has(val) || val !== "nil") {
      alwaysKeys.push(key);
      if (/^[A-Za-z_]\w*$/u.test(val)) {
        paramToWireKey.set(val, key);
      }
    }
  }
  return { alwaysKeys, nilDefaultParams, paramToWireKey };
}

/** Extracts `(toolName, argKeys)` for EVERY `readPages` and `client.call` site in `LifeAPI.swift`. */
function extractLifeApiCallArgs(
  lifeApi: string,
  swiftSources: ReadonlyMap<string, string>
): {
  argKeys: string[];
  source: string;
  tool: string;
  uncovered: string[];
}[] {
  const structs = parseSwiftEncodableStructs(swiftSources);
  const readPagesEntry = [...swiftSources.entries()].find(([p]) =>
    p.endsWith("/ReadPages.swift")
  );
  if (readPagesEntry === undefined) {
    throw new Error("ReadPages.swift missing from Swift sources");
  }
  const readPagesHelper = parseReadPagesHelper(readPagesEntry[1]);
  const extracted: {
    argKeys: string[];
    source: string;
    tool: string;
    uncovered: string[];
  }[] = [];

  // 1. Paged calls: derive keys dynamically from `ReadPages.swift` (`readPages` signature + `ReadPageRequest` call).
  for (const match of lifeApi.matchAll(/readPages\(/gu)) {
    const callBody = balancedBodyAfter(
      lifeApi,
      match.index + match[0].length,
      "(",
      ")"
    );
    const args = splitTopLevelArgs(callBody);
    const toolMatch = /^"(?<tool>[a-z_]+)"$/u.exec(args[0] ?? "");
    if (toolMatch?.groups?.tool === undefined) {
      continue;
    }
    const tool = toolMatch.groups.tool;
    const argKeys = new Set(readPagesHelper.alwaysKeys);
    for (const arg of args.slice(1)) {
      const label = /^(?<lbl>[A-Za-z_]\w*)\s*:/u.exec(arg)?.groups?.lbl;
      if (label !== undefined) {
        const wireKey = readPagesHelper.paramToWireKey.get(label);
        if (wireKey !== undefined) {
          argKeys.add(wireKey);
        }
      }
    }
    extracted.push({
      argKeys: [...argKeys],
      source: "readPages",
      tool,
      uncovered: [],
    });
  }

  // 2. Every `client.call("<tool>", <payloadExpr>, ...)` site in LifeAPI.swift (single-line or multi-line) — zero skips.
  for (const match of lifeApi.matchAll(/client\.call\(/gu)) {
    const body = balancedBodyAfter(
      lifeApi,
      match.index + match[0].length,
      "(",
      ")"
    );
    const args = splitTopLevelArgs(body);
    const toolMatch = /^"(?<tool>[a-z_]+)"$/u.exec(args[0] ?? "");
    if (toolMatch?.groups?.tool === undefined) {
      continue;
    }
    const tool = toolMatch.groups.tool;
    const expr = (args[1] ?? "").trim();

    // Locate enclosing `func ... { ... }` context for variable & switch-dict resolution.
    const beforeCall = lifeApi.slice(0, match.index);
    const lastFuncIdx = beforeCall.lastIndexOf("func ");
    const funcContext =
      lastFuncIdx >= 0 ? lifeApi.slice(lastFuncIdx, match.index + 200) : "";

    // Case A: Explicit empty payload `[String: String]()`.
    if (expr === "[String: String]()" || expr === "[:]") {
      extracted.push({
        argKeys: [],
        source: "empty-dict",
        tool,
        uncovered: [],
      });
      continue;
    }

    // Case B: Struct constructor `TypeName(label: ...)` or static factory `TypeName.stop`.
    const ctorMatch = /^(?<type>[A-Z][A-Za-z_]\w*)(?<sep>\(|\.)/u.exec(expr);
    if (ctorMatch?.groups?.type !== undefined) {
      const typeName = ctorMatch.groups.type;
      const info = structs.get(typeName);
      if (info === undefined) {
        extracted.push({
          argKeys: [],
          source: `struct:${typeName}`,
          tool,
          uncovered: [`unknown struct ${typeName}`],
        });
        continue;
      }
      let argKeys: string[];
      if (ctorMatch.groups.sep === "(") {
        // Explicit initializer call: combine always-encoded fields + any passed initializer labels (omitting unpassed nil optionals).
        const ctorBody = balancedBodyAfter(expr, ctorMatch[0].length, "(", ")");
        const passedLabels = splitTopLevelArgs(ctorBody)
          .map((arg) => /^(?<lbl>[A-Za-z_]\w*)\s*:/u.exec(arg)?.groups?.lbl)
          .filter((lbl): lbl is string => lbl !== undefined);
        argKeys = [...new Set([...info.alwaysEncoded, ...passedLabels])];
      } else {
        argKeys = info.all;
      }
      extracted.push({
        argKeys,
        source: `struct:${typeName}`,
        tool,
        uncovered: [],
      });
      continue;
    }

    // Case C: Inline dictionary literal (including `ifNot.map { ["ifNot": $0] } ?? [:]`).
    const dictMatch = /\[(?<dict>[^\]]+)\]/u.exec(expr);
    if (dictMatch?.groups?.dict !== undefined) {
      const argKeys = [
        ...dictMatch.groups.dict.matchAll(
          /(?:^|,)\s*"(?<k>[A-Za-z_]\w*)"\s*:/gu
        ),
      ]
        .map((m) => m.groups?.k ?? "")
        .filter((k) => k !== "");
      extracted.push({
        argKeys,
        source: "inline-dict",
        tool,
        uncovered: argKeys.length === 0 ? [expr] : [],
      });
      continue;
    }

    // Case D: Identifier passed from local `let/var` or enclosing function parameter.
    const varMatch = /^(?<var>[a-z_]\w*)$/u.exec(expr);
    if (varMatch?.groups?.var !== undefined) {
      const varName = varMatch.groups.var;
      // D1: Local constructor `var/let <varName> = TypeName(`.
      const localCtor = new RegExp(
        `(?:let|var)\\s+${varName}\\s*=\\s*(?<type>[A-Z][A-Za-z_]\\w*)\\(`,
        "u"
      ).exec(funcContext);
      if (localCtor?.groups?.type !== undefined) {
        const typeName = localCtor.groups.type;
        const info = structs.get(typeName);
        extracted.push({
          argKeys: info?.all ?? [],
          source: `local-struct:${typeName}`,
          tool,
          uncovered: info === undefined ? [`unknown struct ${typeName}`] : [],
        });
        continue;
      }

      // D2: Function parameter `<varName>: TypeName`.
      const paramType = new RegExp(
        `\\b${varName}\\s*:\\s*(?<type>[A-Z][A-Za-z_]\\w*)`,
        "u"
      ).exec(funcContext);
      if (paramType?.groups?.type !== undefined) {
        const typeName = paramType.groups.type;
        const info = structs.get(typeName);
        extracted.push({
          argKeys: info?.all ?? [],
          source: `param-struct:${typeName}`,
          tool,
          uncovered: info === undefined ? [`unknown struct ${typeName}`] : [],
        });
        continue;
      }

      // D3: Switch returning inline dictionaries (`let arguments = switch ... { case ...: ["k": v] }`).
      const switchDictKeys = [
        ...funcContext.matchAll(/case\s+[^:]+:\s*\[(?<dict>[^\]]+)\]/gu),
      ].flatMap((m) =>
        [
          ...(m.groups?.dict ?? "").matchAll(
            /(?:^|,)\s*"(?<k>[A-Za-z_]\w*)"\s*:/gu
          ),
        ]
          .map((k) => k.groups?.k ?? "")
          .filter((k) => k !== "")
      );
      if (switchDictKeys.length > 0) {
        extracted.push({
          argKeys: [...new Set(switchDictKeys)],
          source: `switch-dict:${varName}`,
          tool,
          uncovered: [],
        });
        continue;
      }
    }

    extracted.push({
      argKeys: [],
      source: "unresolved",
      tool,
      uncovered: [`unresolved client.call("${tool}", ${expr})`],
    });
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
    const swiftSources = readSwiftSources([
      join(LIFE_CODE_DIR, "apps/ios/Kit/Sources"),
      join(LIFE_CODE_DIR, "apps/ios/LifeWire/Sources"),
    ]);
    const lifeApiPath = join(
      LIFE_CODE_DIR,
      "apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift"
    );
    const lifeApi =
      swiftSources.get(lifeApiPath) ?? readFileSync(lifeApiPath, "utf8");
    const directCalls = [
      ...new Set(
        [...lifeApi.matchAll(/client\.call\(\s*"(?<tool>[a-z_]+)"/gu)].map(
          (m) => m.groups?.tool ?? ""
        )
      ),
    ].filter((name) => name !== "");
    const callPayloads = extractLifeApiCallArgs(lifeApi, swiftSources);

    expect(directCalls.length).toBeGreaterThanOrEqual(25);
    expect(callPayloads.length).toBeGreaterThanOrEqual(30);

    // Every single `client.call` site in LifeAPI.swift must be extracted with zero unresolved sites.
    const uncovered = callPayloads.flatMap((p) => p.uncovered);
    expect(
      uncovered,
      "every LifeAPI.swift client.call site must resolve its payload keys"
    ).toStrictEqual([]);
    const extractedTools = new Set(callPayloads.map((p) => p.tool));
    for (const toolName of directCalls) {
      expect(
        extractedTools.has(toolName),
        `client.call("${toolName}") must be covered by payload extractor`
      ).toBe(true);
    }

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

    // Every extracted argument key sent by LifeAPI.swift (inline dict, Encodable struct across Kit/LifeWire, switch dict, or readPages)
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

    // Mutation self-tests proving the extractor genuinely catches real Swift payload regressions:
    // 1. Mutating LifeAPI.swift `read_settings` call to pass `limit: 100` on `ReadPageRequest` is caught immediately!
    const mutatedLifeApi = lifeApi.replace(
      'client.call("read_settings", ReadPageRequest(ifNot: ifNot))',
      'client.call("read_settings", ReadPageRequest(ifNot: ifNot, limit: 100))'
    );
    expect(mutatedLifeApi).not.toBe(lifeApi);
    const mutatedSettingsPayload = extractLifeApiCallArgs(
      mutatedLifeApi,
      swiftSources
    ).find((p) => p.tool === "read_settings");
    expect(mutatedSettingsPayload?.argKeys).toContain("limit");
    expect(
      findUnsupportedArgs(
        "read_settings",
        mutatedSettingsPayload?.argKeys ?? [],
        V0_14_0_HOST_CONTRACT.read_settings?.args ?? [],
        KNOWN_V0_14_0_ARG_GAPS
      )
    ).toStrictEqual(["limit"]);

    // 2. Mutating MainSessionRequest in MainSessionWire.swift to add an unsupported field is caught on `ask_life`!
    const mainWirePath = join(
      LIFE_CODE_DIR,
      "apps/ios/LifeWire/Sources/LifeWire/Thread/MainSessionWire.swift"
    );
    const mutatedMainWire = new Map(swiftSources);
    mutatedMainWire.set(
      mainWirePath,
      (swiftSources.get(mainWirePath) ?? "").replace(
        "public struct MainSessionRequest: Encodable, Sendable, Equatable {",
        "public struct MainSessionRequest: Encodable, Sendable, Equatable {\n    public var unsupportedFutureFlag: Bool?"
      )
    );
    const mutatedAskPayload = extractLifeApiCallArgs(
      lifeApi,
      mutatedMainWire
    ).find((p) => p.tool === "ask_life");
    expect(mutatedAskPayload?.argKeys).toContain("unsupportedFutureFlag");
    expect(
      findUnsupportedArgs(
        "ask_life",
        mutatedAskPayload?.argKeys ?? [],
        V0_14_0_HOST_CONTRACT.ask_life?.args ?? [],
        KNOWN_V0_14_0_ARG_GAPS
      )
    ).toStrictEqual(["unsupportedFutureFlag"]);

    // 3. Mutating ReadPages.swift `history: Bool? = nil` -> `history: Bool? = false` is caught on `read_people_and_organizations`!
    const readPagesPath = join(
      LIFE_CODE_DIR,
      "apps/ios/Kit/Sources/LifeTransport/ReadPages.swift"
    );
    const mutatedReadPages = new Map(swiftSources);
    const originalReadPages = swiftSources.get(readPagesPath) ?? "";
    const brokenReadPages = originalReadPages.replace(
      "history: Bool? = nil",
      "history: Bool? = false"
    );
    expect(brokenReadPages).not.toBe(originalReadPages);
    mutatedReadPages.set(readPagesPath, brokenReadPages);
    const mutatedPeoplePayload = extractLifeApiCallArgs(
      lifeApi,
      mutatedReadPages
    ).find((p) => p.tool === "read_people_and_organizations");
    expect(mutatedPeoplePayload?.argKeys).toContain("history");
    expect(
      findUnsupportedArgs(
        "read_people_and_organizations",
        mutatedPeoplePayload?.argKeys ?? [],
        V0_14_0_HOST_CONTRACT.read_people_and_organizations?.args ?? [],
        KNOWN_V0_14_0_ARG_GAPS
      )
    ).toStrictEqual(["history"]);

    // 4. Truthful v0.14.0 contract rejects `{ limit, cursor }` on `read_registered_agents` when not in gaps.
    expect(V0_14_0_HOST_CONTRACT.read_registered_agents?.paged).toBe(false);
    expect(
      findUnsupportedArgs(
        "read_registered_agents",
        ["limit", "cursor", "ifNot"],
        V0_14_0_HOST_CONTRACT.read_registered_agents?.args ?? [],
        {}
      )
    ).toStrictEqual(["limit", "cursor"]);
  });
});
