import { describe, expect, it, test } from "bun:test";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { isObject } from "@life/server/src/core/settings";
import { CONNECTOR_TOOLS } from "@life/server/src/host/http/mcp";
import { SETUP_STEPS } from "@life/server/src/wire/settings/setup-step-catalog";

import {
  isNode,
  nameOf,
  nodeAt,
  nodesAt,
  nodesIn,
  nodesOf,
  ROOT,
  readCode,
  strAt,
  swiftCodeOf,
  textOf,
} from "./gate-source.test";

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

const TOOL_MENTION = /\btools?(?:\s+(?:called|named))?\s*:?\s*$/i;
const BACKTICKED_NAME = /`([a-z][a-z0-9_]*)(?:\([^`]*\))?`/g;
const PHONE_ID_COMPARE = /(?:\b(\w+)|\$0)\.id\s*(?:==|!=)\s*"([a-z][a-z_-]*)"/g;
const STEP_NAME = /step/i;
const STEP_COLLECTION = /steps\.(?:first|contains)\s*\{\s*$/;
const SWIFT_SWITCH = /switch\s+([^\n{]+)\s*\{([\s\S]*?)(?:default:|\n\s*\})/g;
const OPTION_SWITCH = /option\.id|optionI[Dd]|\bid\b/;
const SWIFT_CASE_ID = /case\s+(?:\([^\n]*?,\s*)?"([a-z][a-z_-]*)"/g;
const ANSWER_ID = /(?:options\s*[:=]=?\s*\[|option\s*:\s*)"([a-z][a-z_-]*)"/g;
const SERVER_TEST_FILE = /\.test\.ts$|\/test-data\//;
const TOOL_PROSE = /\bsays\s*:|\bdescription\s*:|\binstructions\s*=/;
const SWIFT_TEST_FILE = /\/Tests\/|\/Fixtures\//;
// A tool the phone calls by name (`client.call("read_pending_owner_requests", …)`, `readPages("read_instructions", …)`).
const SWIFT_TOOL_CALL = /\b(?:call|readPages)\(\s*"(?<tool>[a-z][a-z0-9_]*)"/gu;

// These registries are parsed, never imported: scripts may not reach into agent-service/.
const REGISTERED_AGENT_TOOL_FILES = [
  "agent-service/registered-agent-tools/work-tools.ts",
  "agent-service/registered-agent-tools/main-session-tools.ts",
  "agent-service/registered-agent-tools/artifact-tools.ts",
  "agent-service/registered-agent-tools/outside-work-tools.ts",
];
// Embedded T3 task tools `tool-guard.ts` allows an agent to call (`T3_TASK_TOOL`), parsed without importing `agent-service/`.
const SEND_GUARD_FILE = "agent-service/runtimes/tool-guard.ts";
const T3_TASK_TOOL_PATTERN = /^__\((?<names>[a-z0-9_|]+)\)\$/u;
const TOOL_VERB =
  /^(?:read|change|correct|request|answer|write|tell|open|find|follow|hand|ask|continue|end|move|mark|record|add|remove|rename|split|download|set|finish|report|adapt|save|forward|apply|replace|submit|delegate|notify|search|fetch|web|code|stop|cancel|delete|send|wait|list|get|update|create|run)_[a-z][a-z0-9_]*$/;
// Values of action/move/status fields and borrowed media vocabulary, not callable tools.
const VALUES = new Set([
  "change_model",
  "open_chat",
  "hand_over",
  "hand_back",
  "stop_here",
  "wait_owner_request",
  "wait_event",
  "wait_owner",
  "wait_until",
  "follow_up",
  "ask_key",
  "end_standing",
  // forward_owner_ask_to_agent's field: how long a question waits for its reply.
  "wait_seconds",
  "move_hidden",
  "end_offset",
  "rename_person",
  // A spend kind (`memory/runs/spends.ts`): what recorded turns spent on their web searches.
  "web_search",
]);
const CAPS: Record<string, Record<string, number>> = {};
const PHONE_CAPS: Record<string, string[]> = {};

function toolDefinitionsOf(text: string) {
  const nodes = nodesOf(text);
  const constants = new Map(
    nodes
      .filter((node) => node.type === "VariableDeclarator")
      .map((node) => [nameOf(node.id), nameOf(node.init)])
  );
  return nodes
    .filter((node) => node.type === "ObjectExpression")
    .flatMap((node) => {
      const props = nodesAt(node, "properties");
      if (
        !props.some((prop) =>
          ["run", "execute"].includes(nameOf(prop.key) ?? "")
        )
      ) {
        return [];
      }
      const value = props.find((prop) => nameOf(prop.key) === "name")?.value;
      const name = nameOf(value);
      return name !== undefined && name !== ""
        ? [constants.get(name) ?? name]
        : [];
    });
}
const embeddedT3ToolsOf = (text: string): string[] =>
  nodesOf(text).flatMap((node) => {
    if (
      node.type !== "VariableDeclarator" ||
      nameOf(node.id) !== "T3_TASK_TOOL"
    ) {
      return [];
    }
    const init = node.init;
    if (
      !isNode(init) ||
      init.type !== "RegExpLiteral" ||
      typeof init.pattern !== "string"
    ) {
      return [];
    }
    const names = T3_TASK_TOOL_PATTERN.exec(init.pattern)?.groups?.names;
    return names === undefined ? [] : names.split("|");
  });
const proseOf = (text: string) =>
  nodesOf(text).flatMap((node) => {
    if (
      node.type === "ObjectProperty" &&
      ["says", "description"].includes(nameOf(node.key) ?? "")
    ) {
      return nodesIn(node.value).flatMap((part) => textOf(part) ?? []);
    }
    if (
      node.type === "VariableDeclarator" &&
      nameOf(node.id) === "instructions"
    ) {
      return nodesIn(node.init).flatMap((part) => textOf(part) ?? []);
    }
    return [];
  });
const toolReferencesOf = (text: string, knownNames: Set<string>) =>
  [...text.matchAll(BACKTICKED_NAME)].flatMap((match) => {
    const name = match[1];
    if (name === undefined) {
      return [];
    }
    const isTool =
      knownNames.has(name) ||
      (TOOL_VERB.test(name) && !VALUES.has(name)) ||
      TOOL_MENTION.test(text.slice(Math.max(0, match.index - 50), match.index));
    return isTool ? [name] : [];
  });

// IDs are semantic wire values, not UI labels. Comments never participate.
function phoneIdsOf(text: string) {
  const code = swiftCodeOf(text);
  const options = new Set<string>();
  const steps = new Set<string>();
  for (const match of code.matchAll(PHONE_ID_COMPARE)) {
    const id = match[2];
    if (id === undefined) {
      continue;
    }
    const context = code.slice(Math.max(0, match.index - 140), match.index);
    const target =
      STEP_NAME.test(match[1] ?? "") || STEP_COLLECTION.test(context)
        ? steps
        : options;
    target.add(id);
  }
  for (const match of code.matchAll(SWIFT_SWITCH)) {
    const head = match[1] ?? "";
    const body = match[2] ?? "";
    if (!OPTION_SWITCH.test(head)) {
      continue;
    }
    for (const item of body.matchAll(SWIFT_CASE_ID)) {
      if (item[1] !== undefined) {
        (STEP_NAME.test(head) ? steps : options).add(item[1]);
      }
    }
  }
  for (const match of code.matchAll(ANSWER_ID)) {
    if (match[1] !== undefined) {
      options.add(match[1]);
    }
  }
  return {
    options: [...options],
    steps: [...steps].filter((step) => step !== "connection_retry"),
  };
}
function optionIdsOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(optionIdsOf);
  }
  if (!isObject(value)) {
    return [];
  }
  return Object.entries(value).flatMap(([key, item]) =>
    key === "options" && Array.isArray(item)
      ? item.flatMap((option: unknown) =>
          isObject(option) && "id" in option ? [String(option.id)] : []
        )
      : optionIdsOf(item)
  );
}
const stringsInDefinition = (file: string, definitions: string[]) => {
  const text = readCode(ROOT + file);
  return nodesOf(text)
    .filter((node) => definitions.includes(nameOf(node.id) ?? ""))
    .flatMap((node) => nodesIn(node))
    .flatMap((node) => {
      if (node.type === "ArrayExpression") {
        return nodesAt(node, "elements").flatMap((item) => {
          const v =
            item.type === "StringLiteral" ? strAt(item, "value") : undefined;
          return v === undefined ? [] : [v];
        });
      }
      if (node.type === "ObjectProperty") {
        const val = nodeAt(node, "value");
        const v =
          val?.type === "StringLiteral" ? strAt(val, "value") : undefined;
        return v === undefined ? [] : [v];
      }
      if (node.type === "ConditionalExpression") {
        return [nodeAt(node, "consequent"), nodeAt(node, "alternate")].flatMap(
          (item) => {
            const v =
              item?.type === "StringLiteral" ? strAt(item, "value") : undefined;
            return v === undefined ? [] : [v];
          }
        );
      }
      return [];
    });
};

test("gates-ii-ratchets: registered tools and wire ids are read as syntax, never inferred from comments or labels", () => {
  expect(
    toolDefinitionsOf(
      'const TOOL = "read_example"; const tools = [{ name: TOOL, run() {} }]; // name: "stale"'
    )
  ).toEqual(["read_example"]);
  expect(
    embeddedT3ToolsOf(
      "const T3_TASK_TOOL = /__(delegate_task|task_status)$/; // const T3_TASK_TOOL = /__(stale_tool)$/"
    )
  ).toEqual(["delegate_task", "task_status"]);
  expect(
    toolReferencesOf(
      '`read_example` `read_stale` `assignment_id` `fetch("ask/x")`',
      new Set(["read_example", "fetch"])
    )
  ).toEqual(["read_example", "read_stale", "fetch"]);
  expect(
    proseOf(
      'const instructions = () => `Use \\`read_example\\``; const t = { says: "Use `fetch`" };'
    )
  ).toEqual(["Use `read_example`", "Use `fetch`"]);
  expect(
    phoneIdsOf(
      '// option.id == "stale"\noption.id == "start"; action.steps.first { $0.id == "handed" }'
    )
  ).toEqual({ options: ["start"], steps: ["handed"] });
  expect(
    optionIdsOf({ options: [{ id: "send" }], other: { id: "unrelated" } })
  ).toEqual(["send"]);
});

const registered = new Set([
  ...CONNECTOR_TOOLS.map((tool) => tool.name),
  ...REGISTERED_AGENT_TOOL_FILES.flatMap((file) =>
    toolDefinitionsOf(readCode(ROOT + file))
  ),
  ...embeddedT3ToolsOf(readCode(ROOT + SEND_GUARD_FILE)),
]);

test("tool names in shipped skills, descriptions, MCP instructions and prompts are registered", () => {
  expect(registered.has("read_agent_turn_context")).toBe(true);
  expect(registered.has("delegate_task")).toBe(true);
  expect(registered.has("t3_thread_launch")).toBe(false);
  const prose = new Map<string, string[]>();
  for (const file of repoFiles(
    LIFE_CODE_DIR,
    ["apps/claude-plugin/skills", "prompts"],
    [".md"]
  )) {
    prose.set(file, [readCode(file)]);
  }
  for (const file of repoFiles(LIFE_CODE_DIR, [ROOT], [".ts"]).filter(
    (path) => !SERVER_TEST_FILE.test(path)
  )) {
    const text = readCode(file);
    if (TOOL_PROSE.test(text)) {
      prose.set(file, proseOf(text));
    }
  }
  const found: Record<string, Record<string, number>> = {};
  for (const [file, texts] of prose) {
    for (const name of texts.flatMap((text) =>
      toolReferencesOf(text, registered)
    )) {
      if (registered.has(name)) {
        continue;
      }
      const counts = found[file] ?? {};
      counts[name] = (counts[name] ?? 0) + 1;
      found[file] = counts;
    }
  }
  expect(found).toEqual(CAPS);
});

listedTest("tool names in the glossary are registered", () => {
  const glossary = repoFiles(
    LIFE_CODE_DIR,
    ["docs/glossary.md", "docs/glossary"],
    [".md"]
  )
    .map((file) => readCode(file))
    .join("\n");
  const unregistered = toolReferencesOf(glossary, registered).filter(
    (name) => !registered.has(name)
  );
  expect(unregistered).toEqual([]);
});

test("phone option ids have server-written fixtures and action steps have server definitions", () => {
  const options = new Set(
    repoFiles(LIFE_CODE_DIR, ["fixtures/wire/life"], [".json"]).flatMap(
      (file) => optionIdsOf(JSON.parse(readCode(file)))
    )
  );
  // A setup step has an `id` like an option and is a step: Settings names some of them.
  const setupSteps = SETUP_STEPS.map(({ id }): string => id);
  for (const id of setupSteps) {
    options.add(id);
  }
  const steps = new Set([
    ...setupSteps,
    ...stringsInDefinition("memory/owner-requests/draft-send-parts.ts", [
      "STEP",
    ]),
    ...stringsInDefinition("host/owner-requests/answer-result-view.ts", [
      "planOf",
    ]),
    ...stringsInDefinition("host/agents/change-registered-agent.ts", [
      "START_STAGES",
    ]),
    ...stringsInDefinition("host/matters/correct-matter.ts", ["closedStepOf"]),
  ]);
  expect(steps.has("handed")).toBe(true);
  expect(steps.has("recorded")).toBe(true);
  expect(steps.has("send")).toBe(false);
  expect(steps.has("todo_item")).toBe(false);
  const found: Record<string, string[]> = {};
  for (const file of repoFiles(LIFE_CODE_DIR, ["apps/ios"], [".swift"]).filter(
    (path) => !SWIFT_TEST_FILE.test(path)
  )) {
    const ids = phoneIdsOf(readCode(file));
    const missing = [
      ...ids.options
        .filter((id) => !options.has(id))
        .map((id) => `option:${id}`),
      ...ids.steps.filter((id) => !steps.has(id)).map((id) => `step:${id}`),
    ].sort();
    if (missing.length) {
      found[file] = missing;
    }
  }
  expect(found).toEqual(PHONE_CAPS);
});

/** The tool names `text` calls, by `pattern`, that `registered` lacks. */
const unregisteredCallsOf = (
  text: string,
  pattern: RegExp,
  knownNames: ReadonlySet<string>
): string[] =>
  [...text.matchAll(pattern)]
    .map((m) => m.groups?.tool ?? "")
    .filter((name) => !knownNames.has(name));

describe("shipped calls", () => {
  it("tool-names-shipped-calls: every tool the phone calls by name is registered", () => {
    const swift = repoFiles(LIFE_CODE_DIR, ["apps/ios"], [".swift"])
      .filter((path) => !SWIFT_TEST_FILE.test(path))
      .flatMap((file) =>
        unregisteredCallsOf(
          swiftCodeOf(readCode(file)),
          SWIFT_TOOL_CALL,
          registered
        ).map((name) => `${file}: ${name}`)
      );
    expect(swift).toStrictEqual([]);
    // Rejecting fixture: a misspelled read the phone calls.
    expect(
      unregisteredCallsOf(
        'try await client.call("read_inbx", [:])',
        SWIFT_TOOL_CALL,
        registered
      )
    ).toStrictEqual(["read_inbx"]);
    // The live calls are read at all: the phone's open requests.
    expect(
      unregisteredCallsOf(
        'client.call("read_pending_owner_requests", [:])',
        SWIFT_TOOL_CALL,
        new Set()
      )
    ).toStrictEqual(["read_pending_owner_requests"]);
  });
});
