import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "@babel/parser";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { CONNECTOR_TOOLS } from "@life/server/src/host/http/mcp";

const WIRE = join(LIFE_CODE_DIR, "fixtures/wire/life");
const CALL = /\bexpectWire\s*\(/;
const PRODUCER = /\bexpectWire\s*\(\s*["']([^"']+)["']/g;
const SKIPPED = /\.\s*(?:skip|todo)\b|\bskipIf\b/;

/** Strip actual comments, preserving strings such as URLs and template literals. */
function wireNamesOf(source: string, file = "made-up.test.ts") {
  if (!source.includes("expectWire")) {
    return [];
  }
  const { comments } = parse(source, {
    plugins: ["typescript"],
    sourceType: "module",
  });
  let code = source;
  for (const comment of (comments ?? []).toReversed()) {
    code = `${code.slice(0, comment.start ?? 0)} ${code.slice(comment.end ?? 0)}`;
  }
  const names = [...code.matchAll(PRODUCER)].map((match) => `${match[1]}.json`);
  expect(
    CALL.test(code) && SKIPPED.test(code),
    `${file}: wire producers cannot skip tests`
  ).toBe(false);
  return names;
}

// The gate runs each producer once to check contents; this check only finds fixtures with no producer (#2859, #2858).
const producedNames = () =>
  new Set(
    repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".test.ts"]).flatMap(
      (file) =>
        wireNamesOf(readFileSync(join(LIFE_CODE_DIR, file), "utf8"), file)
    )
  );
test("wire-fixtures-have-producers: every wire/life fixture is named by a server test", () => {
  const named = producedNames();
  expect(readdirSync(WIRE).filter((file) => !named.has(file))).toEqual([]);
});

test("wire-producer-comments-and-skips: commented calls never cover a fixture, and skipped producers fail", () => {
  expect(
    wireNamesOf(`
    // expectWire("line", {}); test.skip
    /* expectWire("block", {}); skipIf */
    const url = "https://example.invalid/*path*/";
    expectWire("real", { url });
  `)
  ).toEqual(["real.json"]);
  expect(wireNamesOf('// expectWire("only-comment", {});')).toEqual([]);
  for (const skip of ["test.skip", "test.todo", "test.skipIf(true)"]) {
    expect(() =>
      wireNamesOf(`${skip}("a case", () => expectWire("hidden", {}));`)
    ).toThrow("wire producers cannot skip tests");
  }
  expect(() =>
    wireNamesOf('test.skip("dynamic", () => expectWire(name, {}));')
  ).toThrow("wire producers cannot skip tests");
  expect(wireNamesOf('test.skip("unrelated", () => {});')).toEqual([]);
});

// Client call inventory is exhaustive. Wave 2B's producer fixture checks use this same list after its strict schemas land.
const APPLE_CLIENT_TOOLS = [
  "act_in_chat",
  "adapt_message_to_chat_language",
  "answer_request_for_owner",
  "apply_owner_instruction",
  "ask_life",
  "change_ai_account",
  "change_design",
  "change_directory_entry",
  "change_local_chat_state",
  "change_registered_agent",
  "change_setting",
  "change_todo_item",
  "correct_memory",
  "delete_from_memory",
  "estimate_history",
  "fetch",
  "manage_connected_life",
  "mint_pairing_code",
  "open_mac_setup_step",
  "read_agent_work",
  "read_chat_list",
  "read_chat_notification",
  "read_connected_lives",
  "read_design_catalog",
  "read_hey_life_readiness",
  "read_hey_life_request_end",
  "read_instructions",
  "read_integrations",
  "read_life_calendar_appointment",
  "read_life_conversation",
  "read_matter",
  "read_matters",
  "read_message_versions",
  "read_messaging_chat_page",
  "read_model_spending",
  "read_next_calendar_event",
  "read_pending_owner_requests",
  "read_people_and_organization_pictures",
  "read_people_and_organizations",
  "read_registered_agents",
  "read_screen_words_today",
  "read_settings",
  "read_system_resource_samples",
  "read_voice_note_transcript",
  "reconnect_messaging_network",
  "remove_messaging_network",
  "remove_or_restore_life_appointment",
  "revoke_paired_app",
  "save_owner_words_to_memory",
  "search_chat_messages",
  "search_phone",
  "sleep_host",
  "submit_request_for_owner",
];
const appleToolsOf = (text: string) =>
  [
    ...new Set(
      [...text.matchAll(/(?:client\.call|readPages)\(\s*"([^"\n]+)"/g)].flatMap(
        (m) => (m[1] === undefined ? [] : [m[1]])
      )
    ),
  ].sort();
const unknownAppleTools = (text: string, registered: Set<string>) =>
  appleToolsOf(text).filter((tool) => !registered.has(tool));
test("Swift client calls are exhaustively inventoried and every call names a registered connector tool", () => {
  const api = readFileSync(
    join(LIFE_CODE_DIR, "apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift"),
    "utf8"
  );
  const registered = new Set(CONNECTOR_TOOLS.map((tool) => tool.name));
  expect(appleToolsOf(api)).toEqual(APPLE_CLIENT_TOOLS);
  expect(unknownAppleTools(api, registered)).toEqual([]);
  expect(
    unknownAppleTools(
      'client.call("read_unknown")',
      new Set(["read_life_conversation"])
    )
  ).toEqual(["read_unknown"]);
  expect(
    appleToolsOf('readPages("read_people_and_organizations", field: "people")')
  ).toEqual(["read_people_and_organizations"]);
});

/** The HTTP paths his apps call outside the connector, as their fixtures name them: `POST /files`, `POST /web-address/proof`. */
const APPLE_CLIENT_PATHS = ["files", "web_address_proof"];
/** The calls among `calls` with no server-produced fixture `<call>.json` or `<call>_<case>.json`. */
const unfixturedOf = (calls: readonly string[], produced: Set<string>) =>
  calls.filter(
    (call) =>
      ![...produced].some(
        (file) => file === `${call}.json` || file.startsWith(`${call}_`)
      )
  );
test("client-calls-have-producers: every tool and HTTP path his apps call has a server-produced wire fixture", () => {
  expect(
    unfixturedOf(
      [...APPLE_CLIENT_TOOLS, ...APPLE_CLIENT_PATHS],
      producedNames()
    )
  ).toEqual([]);
  expect(
    unfixturedOf(
      ["read_life_conversation", "read_settings", "files"],
      new Set([
        "read_life_conversation_answered.json",
        "read_settings_x.json",
        "files.json",
      ])
    )
  ).toEqual([]);
  expect(
    unfixturedOf(
      ["read_life_conversation", "read_mat"],
      new Set(["read_matter.json"])
    )
  ).toEqual(["read_life_conversation", "read_mat"]);
});
