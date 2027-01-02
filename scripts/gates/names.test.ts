import { describe, expect, test as it } from "bun:test";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { SOURCE_NAMES } from "../../apps/server/src/core/source-name";
import type { SyntaxNode } from "./gate-source.test";
import {
  isInstructionsFile,
  nameOf,
  nodeAt,
  nodesAt,
  nodesIn,
  nodesOf,
  ROOT,
  readCode,
  strAt,
  swiftCodeOf,
  TEST_FILE,
} from "./gate-source.test";

const listedTest = it.skipIf((process.env.LIFE_LISTED ?? "") === "");

const OLD_SWIFT_TYPE =
  /\b(?:struct|class|enum|actor|protocol|typealias)\s+((?:Thread)?Ask(?:s|Row|List|FullScreenView)|ThreadAsk)\b/g;
const OLD_REQUEST_BINDING =
  /\b(?:let|var|func)\s+(?<name>decision(?:s|[A-Z]\w*)?)\b/gu;
const DECISION_CONTEXT = /decision|open-requests/i;
const CHECK_NAME = /check/i;
const TODO_CHECK_IMPORT = /import \{ checks \} from "[^"\n]*todo-list\//;
const HEALTH_FILES =
  /bridge-check\.ts$|mac-access\.ts$|http\/web-address\.ts$|integrations\.ts$/;

const SOURCE_OWNERS = ["sources/", "memory/units/sources.ts"];
// Names the code is leaving, counted per file so none comes back (AGENTS.md "Names"; the 9 Dec 2026 audits):
// - `async:` an exported async `xOf`: `xOf` is pure, one that reads is `readX`.
// - `ioOf:` in memory (but decisions and matters) and the add-ons, an exported sync `xOf` that reads disk, settings,
//   zones or the clock (`IO_CALLS`, in its parameters too): it takes the value read, or is `readX`.
// - `rowsOf:` `rowsOf` on an append-only file: those are read through `readAppended` (docs/helpers.md).
// - `sourceOn:` `isSourceOn("<name>")` outside `sources/`: a new step takes a descriptor capability instead.
// - `agentToolName:` the agent tool server comparing a tool's name as a string: a flag on the tool's definition instead.
// - `decisionName:` a decision still called a check in `host/` (LIFE-255); `swift:` the phone's old Ask types.
// File/rule/name counts are exact: lower or remove a cap when its violation disappears, never raise one.
const CAPS: Record<string, Record<string, number>> = {
  "apps/server/src/core/hash.ts": {
    "async:sha256Of": 1,
  },
  "apps/server/src/agent-service/assignments/packet-records.ts": {
    "async:resumedRecordOf": 1,
  },
  "apps/server/src/agent-service/assignments/role-agents.ts": {
    "async:roleStartBlockOf": 1,
  },
  "apps/server/src/agent-service/main-session/main-session-lines.ts": {
    "async:checkedTextOf": 1,
  },
  "apps/server/src/host/owner-requests/answer-result.ts": {
    "decisionName:agentQuestionCheckOf": 3,
    "decisionName:check": 5,
  },
  "apps/server/src/host/life-thread/life-thread.ts": {
    "decisionName:agentQuestionCheckOf": 3,
  },
  "apps/server/src/host/matters/correct-matter.ts": {
    "decisionName:check": 3,
    "decisionName:checkLaterByHisWord": 2,
  },
  "apps/server/src/memory/needs-owner/answer-owner-request.ts": {
    "async:liftLaterOf": 1,
  },
};
/**
 * Each memory ledger's one named reader: its single `rowsOf` call is the read every other module goes through, so it is
 * not counted (one per ledger, never a cap that grows).
 */
const READER_SITES: Record<string, string[]> = {
  "apps/server/src/memory/corrections/corrections.ts": [
    "rowsOf:CORRECTIONS",
    "rowsOf:LABELS",
  ],
  "apps/server/src/memory/people/inferred-people.ts": [
    "rowsOf:CLOSENESS",
    "rowsOf:CONTACT_PEOPLE",
    "rowsOf:INFERRED",
    "rowsOf:UNRESOLVED",
  ],
  "apps/server/src/memory/time/zone-store.ts": ["rowsOf:ZONES"],
};
/** `found` less each ledger reader's one `rowsOf` call. */
function withoutReaderSites(found: Record<string, Record<string, number>>) {
  for (const [file, names] of Object.entries(READER_SITES)) {
    const counts = found[file] ?? {};
    for (const name of names) {
      counts[name] = (counts[name] ?? 0) - 1;
      if (counts[name] === 0) {
        Reflect.deleteProperty(counts, name);
      }
    }
    if (Object.keys(counts).length === 0) {
      Reflect.deleteProperty(found, file);
    } else {
      found[file] = counts;
    }
  }
  return found;
}
const LEDGERS = new Set([
  "AGENT_ACTS",
  "OWNER_CHANGES",
  "REPLAY_INTENTS",
  "MATTER_LOG",
  "MATTER_VERSIONS",
  "PUBLICATIONS",
  "EXTRACTED",
  "UNRESOLVED",
  "SUPERSESSIONS",
  "CORRECTIONS",
  "CLOSENESS",
  "ICON_PICKS",
  "ZONES",
  "INFERRED",
  "CONTACT_PEOPLE",
  "APPOINTMENT_EVENTS",
  "IMPORTED",
  "LEDGER",
  "LABELS",
  "VERDICTS",
  "FILES",
  "FACT_CHECKS",
  "FACT_CHECK_ANSWERS",
  "SCORES",
  "OWNER_REQUESTS",
  "INSTRUCTIONS",
  "STYLE_WANTS",
]);
const SOURCES = new Set<string>(SOURCE_NAMES);
// Health checks, bridge checks, software updates and todo-backend reachability are not decisions.
const HEALTH_CHECK =
  /bridge|engine|automation|access|update|actionChecks|writeWaitChecks/i;
const propertyOf = (node: SyntaxNode) => nameOf(node.property) ?? nameOf(node);
function exportedAsyncNames(nodes: SyntaxNode[]) {
  const asyncLocals = new Set(
    nodes
      .filter(
        (node) =>
          (node.type === "FunctionDeclaration" && node.async === true) ||
          (node.type === "VariableDeclarator" &&
            nodeAt(node, "init")?.async === true)
      )
      .map((node) => nameOf(node.id))
  );
  const exported = nodes
    .filter((node) => node.type === "ExportNamedDeclaration")
    .flatMap((node) => {
      const specifiers = nodesAt(node, "specifiers")
        .filter((specifier) => asyncLocals.has(nameOf(specifier.local)))
        .map((specifier) => nameOf(specifier.exported));
      const declaration = nodeAt(node, "declaration");
      const declared =
        declaration?.type === "FunctionDeclaration" &&
        declaration.async === true
          ? [nameOf(declaration.id)]
          : [];
      const variables = (
        declaration ? nodesAt(declaration, "declarations") : []
      )
        .filter((item) => nodeAt(item, "init")?.async === true)
        .map((item) => nameOf(item.id));
      return [...specifiers, ...declared, ...variables]
        .filter((name) => (name ?? "").endsWith("Of"))
        .map((name) => `async:${name}`);
    });
  // Grit skips generic declarations. Check these on the already parsed tree, including locals.
  const typed = nodes
    .filter(
      (node) =>
        node.type === "FunctionDeclaration" &&
        node.async === true &&
        node.typeParameters !== undefined &&
        nameOf(node.id)?.endsWith("Of") === true
    )
    .map((node) => `typedAsync:${nameOf(node.id)}`);
  return [...exported, ...typed];
}
/** Where an exported sync `xOf` must be pure: memory (but decisions' and matters', B-CARDS' and B-MATTERS') and the add-ons. */
const isPureScope = (file: string) =>
  (file.startsWith(`${ROOT}memory/`) &&
    !file.startsWith(`${ROOT}memory/owner-requests/`) &&
    (!file.startsWith(`${ROOT}memory/matters/`) || isInstructionsFile(file))) ||
  file.startsWith(`${ROOT}personal/`);
/** Calls that read disk, settings, zones or the clock: an `xOf` making one is `readX`, or takes the value read. */
const IO_CALLS = new Set([
  "rowsOf",
  "readFileSync",
  "statSync",
  "existsSync",
  "readdirSync",
  "readIndex",
  "openMemoryStore",
  "settings",
  "enabledSources",
  "zones",
  "zoneNow",
  "clock",
]);
const isFunction = (node: SyntaxNode | null | undefined): node is SyntaxNode =>
  !!node &&
  [
    "FunctionDeclaration",
    "ArrowFunctionExpression",
    "FunctionExpression",
  ].includes(node.type);
/** `ioOf:` each exported sync `xOf` whose parameters or body call one of `IO_CALLS`. */
function ioNamesOf(file: string, nodes: SyntaxNode[]) {
  if (!isPureScope(file)) {
    return [];
  }
  return nodes
    .filter((node) => node.type === "ExportNamedDeclaration")
    .flatMap((node) => {
      const declaration = nodeAt(node, "declaration");
      const functions: readonly (readonly [string | undefined, SyntaxNode])[] =
        declaration?.type === "FunctionDeclaration"
          ? [[nameOf(declaration.id), declaration] as const]
          : (declaration ? nodesAt(declaration, "declarations") : []).flatMap(
              (item) => {
                const init = nodeAt(item, "init");
                return isFunction(init)
                  ? [[nameOf(item.id), init] as const]
                  : [];
              }
            );
      return functions
        .filter(
          ([name, fn]) => (name ?? "").endsWith("Of") && fn.async !== true
        )
        .filter(([, fn]) =>
          nodesIn(fn).some(
            (n) =>
              n.type === "CallExpression" &&
              IO_CALLS.has(nameOf(n.callee) ?? "")
          )
        )
        .map(([name]) => `ioOf:${name}`);
    });
}
function callNamesOf(file: string, nodes: SyntaxNode[]) {
  const aliases = new Map(
    nodes
      .filter((node) => node.type === "ImportSpecifier")
      .map((node) => [nameOf(node.local), nameOf(node.imported)])
  );
  const canonical = (node: unknown) =>
    aliases.get(nameOf(node)) ?? nameOf(node);
  const ownsSources =
    !file.startsWith(ROOT) ||
    SOURCE_OWNERS.some((owner) => file.startsWith(ROOT + owner));
  return nodes
    .filter((node) => node.type === "CallExpression")
    .flatMap((node) => {
      const [firstNode] = nodesAt(node, "arguments");
      const first = canonical(firstNode);
      if (
        canonical(node.callee) === "rowsOf" &&
        first !== undefined &&
        first !== "" &&
        LEDGERS.has(first)
      ) {
        return [`rowsOf:${first}`];
      }
      if (
        !ownsSources &&
        canonical(node.callee) === "isSourceOn" &&
        firstNode?.type === "StringLiteral" &&
        SOURCES.has(first ?? "")
      ) {
        return [`sourceOn:${first}`];
      }
      return [];
    });
}
function agentToolNamesOf(file: string, nodes: SyntaxNode[]) {
  if (!file.startsWith(`${ROOT}agent-service/registered-agent-tools/`)) {
    return [];
  }
  return nodes
    .filter((node) => {
      const operator = strAt(node, "operator");
      return (
        node.type === "BinaryExpression" &&
        operator !== undefined &&
        ["===", "!=="].includes(operator)
      );
    })
    .flatMap((node) => {
      const left = nodeAt(node, "left");
      const right = nodeAt(node, "right");
      if (!(left && right)) {
        return [];
      }
      return [[left, right] as const, [right, left] as const].flatMap(
        ([literal, other]) =>
          literal.type === "StringLiteral" && propertyOf(other) === "name"
            ? [`agentToolName:${nameOf(literal)}`]
            : []
      );
    });
}
function decisionNamesOf(file: string, text: string, nodes: SyntaxNode[]) {
  if (
    !(file.startsWith(`${ROOT}host/`) && DECISION_CONTEXT.test(text)) ||
    HEALTH_FILES.test(file)
  ) {
    return [];
  }
  const fieldPositions = new Set(
    nodes
      .filter((node) =>
        ["ObjectProperty", "TSPropertySignature", "MemberExpression"].includes(
          node.type
        )
      )
      .map((node) => (nodeAt(node, "key") ?? nodeAt(node, "property"))?.start)
  );
  return nodes
    .filter((node) => {
      const name = strAt(node, "name");
      return (
        node.type === "Identifier" &&
        name !== undefined &&
        CHECK_NAME.test(name) &&
        !HEALTH_CHECK.test(name)
      );
    })
    .filter(
      (node) =>
        !(
          node.name === "checks" &&
          TODO_CHECK_IMPORT.test(text) &&
          !fieldPositions.has(node.start)
        )
    )
    .map((node) => `decisionName:${String(node.name)}`);
}
function namesOf(file: string, text: string) {
  const found: Record<string, number> = {};
  const nodes = file.endsWith(".swift") ? [] : nodesOf(text, file);
  const names = file.endsWith(".swift")
    ? [OLD_SWIFT_TYPE, OLD_REQUEST_BINDING]
        .flatMap((pattern) => Array.from(swiftCodeOf(text).matchAll(pattern)))
        .map((match) => `swift:${match[1]}`)
    : [
        ...exportedAsyncNames(nodes),
        ...ioNamesOf(file, nodes),
        ...callNamesOf(file, nodes),
        ...agentToolNamesOf(file, nodes),
        ...decisionNamesOf(file, text, nodes),
      ];
  for (const name of names) {
    found[name] = (found[name] ?? 0) + 1;
  }
  return found;
}

it("gates-ii-ratchets: name scanner sees aliases and async exports, ignores comments", () => {
  const found = namesOf(
    `${ROOT}host/example.ts`,
    `
    import { rowsOf as rows, isSourceOn as on } from "../memory/sources";
    import { CORRECTIONS as log } from "../memory/memory-files";
    export async function valueOf() {};
    async function genericOf<T>(arg: T): Promise<T> { return arg; }
    function pureOf<T>(arg: T): T { return arg; }
    async function readGeneric<T>(arg: T): Promise<T> { return arg; }
    const aliased = async () => {}; export { aliased as aliasOf };
    rows(log); on("gmail");
    // rowsOf(CORRECTIONS)
  `
  );
  expect(found).toEqual({
    "async:aliasOf": 1,
    "async:valueOf": 1,
    "rowsOf:CORRECTIONS": 1,
    "sourceOn:gmail": 1,
    "typedAsync:genericOf": 1,
  });
  expect(
    namesOf(
      `${ROOT}memory/example.ts`,
      `
    export const fooOf = () => rowsOf(X, S);
    export const barOf = (d = zoneNow()) => d;
    export const pureOf = (d: string) => d;
    export async function readThing() { return zoneNow(); }
  `
    )
  ).toEqual({ "ioOf:barOf": 1, "ioOf:fooOf": 1 });
  expect(
    namesOf(`${ROOT}host/example.ts`, "export const fooOf = () => clock();")
  ).toEqual({});
  expect(
    namesOf(
      `${ROOT}agent-service/registered-agent-tools/example.ts`,
      'tool.name ===\n"read_example"'
    )
  ).toEqual({ "agentToolName:read_example": 1 });
  expect(
    namesOf(
      "Example.swift",
      '// struct AskRow {}\n/* outer /* inner */ struct Asks {} */\nstruct AskRow {} let s = "//"'
    )
  ).toEqual({ "swift:AskRow": 1 });
});

listedTest(
  "names and source vocabulary stay at their exact shrinking caps",
  () => {
    const files = repoFiles(
      LIFE_CODE_DIR,
      ["apps", "packages"],
      [".ts", ".tsx", ".swift"]
    ).filter((file) => !TEST_FILE.test(file));
    const found = Object.fromEntries(
      files
        .map((file) => [file, namesOf(file, readCode(file))] as const)
        .filter(([, counts]) => Object.keys(counts).length)
    );
    expect(withoutReaderSites(found)).toEqual(CAPS);
  }
);

it("names: a ledger reader's second `rowsOf` call, or a reader site gone, fails", () => {
  const reader = "apps/server/src/memory/time/zone-store.ts";
  expect(withoutReaderSites({ [reader]: { "rowsOf:ZONES": 2 } })).toMatchObject(
    {
      [reader]: { "rowsOf:ZONES": 1 },
    }
  );
  expect(withoutReaderSites({})).toMatchObject({
    [reader]: { "rowsOf:ZONES": -1 },
  });
});

describe("request vocabulary", () => {
  it("request-vocabulary: reject retired Swift request bindings", () => {
    expect(
      namesOf("Example.swift", "if let decision = result.requestForOwner {}")
    ).toStrictEqual({ "swift:decision": 1 });
  });
});
