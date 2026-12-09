import { expect, test } from "bun:test";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";
import { CONNECTOR_TOOLS } from "@life/server/src/host/http/mcp";
import {
  nameOf,
  nodesOf,
  readCode,
  type SyntaxNode,
  swiftCodeOf,
  textOf,
} from "./gate-source";

const INSTRUCTIONS_ASSIGNMENT = /^instructions\s*=/;
const TOOL_MENTION = /\btools?(?:\s+(?:called|named))?\s*:?\s*$/i;
const BACKTICKED_NAME = /`([a-z][a-z_]*)(?:\([^`]*\))?`/g;
const PHONE_ID_COMPARE = /(?:\b(\w+)|\$0)\.id\s*(?:==|!=)\s*"([a-z][a-z_-]*)"/g;
const STEP_NAME = /step/i;
const STEP_COLLECTION = /steps\.(?:first|contains)\s*\{\s*$/;
const SWIFT_SWITCH = /switch\s+([^\n{]+)\s*\{([\s\S]*?)(?:default:|\n\s*\})/g;
const OPTION_SWITCH = /option\.id|optionI[Dd]|\bid\b/;
const SWIFT_CASE_ID = /case\s+(?:\([^\n]*?,\s*)?"([a-z][a-z_-]*)"/g;
const ANSWER_ID = /(?:options\s*[:=]=?\s*\[|option\s*:\s*)"([a-z][a-z_-]*)"/g;
const DEFINITION_ASSIGNMENT = /^(\w+)\s*=/;
const SERVER_TEST_FILE = /\.test\.ts$|\/test-data\//;
const TOOL_PROSE = /\bsays\s*:|\bdescription\s*:|\binstructions\s*=/;
const SWIFT_TEST_FILE = /\/Tests\/|\/Fixtures\//;

const ROOT = "apps/server/src/";
// These registries are parsed, never imported: scripts may not reach into desk/.
const DOOR = [
  "desk/door/work-tools.ts",
  "desk/door/main-session-tools.ts",
  "desk/door/outside-work-tools.ts",
  "desk/runtimes/pi/web-tools.ts",
];
const TOOL_VERB =
  /^(?:read|change|correct|request|answer|write|tell|open|find|follow|hand|ask|continue|end|move|mark|record|add|remove|rename|split|download|set|finish|complain|search|fetch|web|code|stop|cancel|delete|send|wait|list|get|update|create|run)_[a-z][a-z_]*$/;
// External runtime tools are not registered by Life.
const EXTERNAL = new Set(["web_search", "web_fetch"]);
// Values of action/move/status fields and borrowed media vocabulary, not callable tools.
const VALUES = new Set([
  "change_model",
  "hand_over",
  "hand_back",
  "stop_here",
  "wait_decision",
  "wait_event",
  "wait_owner",
  "wait_until",
  "follow_up",
  "start_ms",
  "end_ms",
  "ask_key",
  "continue_on_mac",
  "end_standing",
  "move_hidden",
  "end_offset",
  "rename_person",
]);
const CAPS: Record<string, Record<string, number>> = {};
const PHONE_CAPS: Record<string, string[]> = {
  "apps/voice/apps/ios/Life/Items/AskLook.swift": ["option:is-them"],
  "apps/voice/apps/ios/Life/Items/VoicesRow.swift": ["option:is-them"],
};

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
      const props = node.properties as SyntaxNode[];
      if (
        !props.some((prop) =>
          ["run", "execute"].includes(nameOf(prop.key) ?? "")
        )
      ) {
        return [];
      }
      const value = props.find((prop) => nameOf(prop.key) === "name")?.value;
      const name = nameOf(value);
      return name ? [constants.get(name) ?? name] : [];
    });
}
const proseOf = (text: string) =>
  nodesOf(text).flatMap((node) => {
    if (
      node.type === "ObjectProperty" &&
      ["says", "description"].includes(nameOf(node.key) ?? "")
    ) {
      return nodesOf(
        `const prose = ${text.slice((node.value as SyntaxNode).start as number, (node.value as SyntaxNode).end as number)}`
      ).flatMap((part) => textOf(part) ?? []);
    }
    if (
      node.type === "VariableDeclarator" &&
      nameOf(node.id) === "instructions"
    ) {
      return nodesOf(
        text
          .slice(node.start as number, node.end as number)
          .replace(INSTRUCTIONS_ASSIGNMENT, "const instructions =")
      ).flatMap((part) => textOf(part) ?? []);
    }
    return [];
  });
const toolReferencesOf = (text: string, registered: Set<string>) =>
  [...text.matchAll(BACKTICKED_NAME)].flatMap((match) => {
    const name = match[1] as string;
    const isTool =
      registered.has(name) ||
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
    const context = code.slice(Math.max(0, match.index - 140), match.index);
    const target =
      STEP_NAME.test(match[1] ?? "") || STEP_COLLECTION.test(context)
        ? steps
        : options;
    target.add(match[2] as string);
  }
  for (const match of code.matchAll(SWIFT_SWITCH)) {
    if (!OPTION_SWITCH.test(match[1] as string)) {
      continue;
    }
    for (const item of (match[2] as string).matchAll(SWIFT_CASE_ID)) {
      (STEP_NAME.test(match[1] as string) ? steps : options).add(
        item[1] as string
      );
    }
  }
  for (const match of code.matchAll(ANSWER_ID)) {
    options.add(match[1] as string);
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
  if (!value || typeof value !== "object") {
    return [];
  }
  return Object.entries(value).flatMap(([key, item]) =>
    key === "options" && Array.isArray(item)
      ? item.flatMap((option) =>
          typeof option === "object" && option !== null && "id" in option
            ? [String(option.id)]
            : []
        )
      : optionIdsOf(item)
  );
}
const stringsInDefinition = (file: string, definitions: string[]) => {
  const text = readCode(ROOT + file);
  return nodesOf(text)
    .filter((node) => definitions.includes(nameOf(node.id) ?? ""))
    .flatMap((node) =>
      nodesOf(
        text
          .slice(node.start as number, node.end as number)
          .replace(DEFINITION_ASSIGNMENT, "const $1 =")
      )
    )
    .flatMap((node) => {
      if (node.type === "ArrayExpression") {
        return (node.elements as SyntaxNode[])
          .filter((item) => item?.type === "StringLiteral")
          .map((item) => item.value as string);
      }
      if (
        node.type === "ObjectProperty" &&
        (node.value as SyntaxNode).type === "StringLiteral"
      ) {
        return [(node.value as SyntaxNode).value as string];
      }
      if (node.type === "ConditionalExpression") {
        return [node.consequent, node.alternate]
          .filter((item) => (item as SyntaxNode).type === "StringLiteral")
          .map((item) => (item as SyntaxNode).value as string);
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

test("tool names in shipped skills, descriptions, MCP instructions, prompts and glossary are registered", () => {
  const registered = new Set([
    ...CONNECTOR_TOOLS.map((tool) => tool.name),
    ...DOOR.flatMap((file) => toolDefinitionsOf(readCode(ROOT + file))),
  ]);
  expect(registered.has("read_packet")).toBe(true);
  expect(registered.has("web_search")).toBe(true);
  const prose = new Map<string, string[]>();
  for (const file of repoFiles(
    LIFE_CODE_DIR,
    [
      "apps/claude-plugin/skills",
      ".claude/skills",
      "prompts",
      "docs/glossary.md",
    ],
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
      if (registered.has(name) || EXTERNAL.has(name)) {
        continue;
      }
      const counts = found[file] ?? {};
      counts[name] = (counts[name] ?? 0) + 1;
      found[file] = counts;
    }
  }
  expect(found).toEqual(CAPS);
});

test("phone option ids have server-written fixtures and action steps have server definitions", () => {
  const options = new Set(
    repoFiles(
      LIFE_CODE_DIR,
      ["apps/voice/fixtures/wire/life"],
      [".json"]
    ).flatMap((file) => optionIdsOf(JSON.parse(readCode(file))))
  );
  const steps = new Set([
    ...stringsInDefinition("memory/draft-send-parts.ts", ["STEP"]),
    ...stringsInDefinition("host/answer-result.ts", ["planOf"]),
    ...stringsInDefinition("host/change-registered-agent.ts", ["START_STAGES"]),
    ...stringsInDefinition("host/correct-matter.ts", ["closedStepOf"]),
  ]);
  expect(steps.has("handed")).toBe(true);
  expect(steps.has("recorded")).toBe(true);
  expect(steps.has("send")).toBe(false);
  expect(steps.has("todo_item")).toBe(false);
  const found: Record<string, string[]> = {};
  for (const file of repoFiles(
    LIFE_CODE_DIR,
    ["apps/voice/apps/ios"],
    [".swift"]
  ).filter((path) => !SWIFT_TEST_FILE.test(path))) {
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
