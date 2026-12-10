import { expect, test } from "bun:test";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { SourceName } from "../../apps/server/src/core/source-name";
import {
  nameOf,
  nodesIn,
  nodesOf,
  ROOT,
  readCode,
  type SyntaxNode,
  swiftCodeOf,
  TEST_FILE,
} from "./gate-source.test";

const OLD_SWIFT_TYPE =
  /\b(?:struct|class|enum|actor|protocol|typealias)\s+((?:Thread)?Ask(?:s|Row|List|FullScreenView)|ThreadAsk)\b/g;
const PURE_SUFFIX = /Of$/;
const DECISION_CONTEXT = /decision|inbox/i;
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
// - `doorName:` the door comparing a tool's name as a string: a flag on the tool's definition instead.
// - `decisionName:` a decision still called a check in `host/` (LIFE-255); `swift:` the phone's old Ask types.
// File/rule/name counts are exact: lower or remove a cap when its violation disappears, never raise one.
const CAPS: Record<string, Record<string, number>> = {
  "apps/claude-plugin/hooks/door.ts": {
    "async:guardRefusalOf": 1,
  },
  "apps/server/src/core/hash.ts": {
    "async:sha256Of": 1,
  },
  "apps/server/src/desk/assignments/packet-records.ts": {
    "async:resumedRecordOf": 1,
  },
  "apps/server/src/desk/assignments/role-agents.ts": {
    "async:roleStartBlockOf": 1,
    "async:workerStartBlockOf": 1,
  },
  "apps/server/src/desk/decisions/decision-home.ts": {
    "async:decisionHomeOf": 1,
  },
  "apps/server/src/desk/main-session/main-session-lines.ts": {
    "async:checkedTextOf": 1,
  },
  "apps/server/src/desk/moves/moved-lines.ts": {
    "async:movedLinesOf": 1,
  },
  "apps/server/src/desk/runtimes/claude/claude-query-options.ts": {
    "async:claudeQueryOptionsOf": 1,
  },
  "apps/server/src/desk/runtimes/codex/codex-app-runtime.ts": {
    "async:codexServerSpecOf": 1,
  },
  "apps/server/src/desk/runtimes/pi/web-tools.ts": {
    "async:searchAnswerOf": 1,
  },
  "apps/server/src/desk/runtimes/runtime-fallback.ts": {
    "async:blockOf": 1,
    "async:runnableAgentOf": 1,
    "async:startBlockOf": 1,
  },
  "apps/server/src/desk/t3/coding-worktree.ts": {
    "async:matterCodingRepoOf": 1,
  },
  "apps/server/src/desk/t3/t3-thread.ts": {
    "async:readT3ThreadOf": 1,
  },
  "apps/server/src/events/ended-calls.ts": {
    "async:heardCallsOf": 1,
  },
  "apps/server/src/host/cards/answer-result.ts": {
    "decisionName:agentQuestionCheckOf": 3,
    "decisionName:check": 5,
  },
  "apps/server/src/host/cards/done-seen.ts": {
    "decisionName:check": 1,
  },
  "apps/server/src/host/cards/inbox.ts": {
    "async:openDecisionOf": 1,
    "decisionName:checks": 1,
    "decisionName:checkWithEventZones": 4,
  },
  "apps/server/src/host/cards/life-thread.ts": {
    "decisionName:agentQuestionCheckOf": 3,
    "decisionName:checkWithEventZones": 5,
  },
  "apps/server/src/host/matters/correct-matter.ts": {
    "decisionName:check": 3,
    "decisionName:checkLaterByHisWord": 2,
  },
  "apps/server/src/host/matters/matter-rows.ts": {
    "decisionName:checks": 5,
    "decisionName:checkWithEventZones": 3,
    "decisionName:readRowsAndChecksNow": 4,
  },
  // Kept until B-CARDS splits `memory/decisions/agent-questions.ts`, its one caller, and renames it there (#3005).
  "apps/server/src/memory/communication-styles/record-style-wants.ts": {
    "async:draftStyleRefusalOf": 1,
  },
  "apps/server/src/memory/decisions/answer-decision.ts": {
    "async:liftLaterOf": 1,
  },
  "apps/server/src/memory/decisions/draft-send-parts.ts": {
    "async:pathRefusalOf": 1,
  },
  // Kept until its one caller, `desk/assignments/session-agent.ts`, passes the instructions, his name and the instant (#3005).
  "apps/server/src/memory/ledger/instructions.ts": {
    "ioOf:inForceOf": 1,
  },
  // Kept until B-CARDS renames its caller in `memory/decisions/agent-questions.ts` (#3005).
  "apps/server/src/memory/reads/find-refs.ts": {
    "async:decisionRefsProblemOf": 1,
  },
  // The B-CARDS inbox: `host/cards/inbox.ts` and `memory/decisions/decisions.ts` pass the instant and zone when it splits them (#3005).
  "apps/server/src/memory/reads/opening-part.ts": {
    "ioOf:inboxOf": 1,
    "ioOf:inboxOrderOf": 1,
  },
  "apps/server/src/todo-list/backend.ts": {
    "async:sectionsOf": 1,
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
        delete counts[name];
      }
    }
    if (Object.keys(counts).length === 0) {
      delete found[file];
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
  "DECISIONS",
  "COMPLAINTS",
  "INSTRUCTIONS",
  "STYLE_WANTS",
]);
const SOURCES = new Set<string>(SourceName.options);
// Health checks, bridge checks, software updates and todo-backend reachability are not decisions.
const HEALTH_CHECK =
  /bridge|engine|automation|access|update|actionChecks|writeWaitChecks/i;
const propertyOf = (node: SyntaxNode) => nameOf(node.property) ?? nameOf(node);
function exportedAsyncNames(nodes: SyntaxNode[]) {
  const asyncLocals = new Set(
    nodes
      .filter(
        (node) =>
          (node.type === "FunctionDeclaration" && node.async) ||
          (node.type === "VariableDeclarator" &&
            (node.init as SyntaxNode | null)?.async)
      )
      .map((node) => nameOf(node.id))
  );
  return nodes
    .filter((node) => node.type === "ExportNamedDeclaration")
    .flatMap((node) => {
      const specifiers = (node.specifiers as SyntaxNode[])
        .filter((specifier) => asyncLocals.has(nameOf(specifier.local)))
        .map((specifier) => nameOf(specifier.exported));
      const declaration = node.declaration as SyntaxNode | null;
      const declared =
        declaration?.type === "FunctionDeclaration" && declaration.async
          ? [nameOf(declaration.id)]
          : [];
      const variables = (
        (declaration?.declarations as SyntaxNode[] | undefined) ?? []
      )
        .filter((item) => (item.init as SyntaxNode | null)?.async)
        .map((item) => nameOf(item.id));
      return [...specifiers, ...declared, ...variables]
        .filter((name) => PURE_SUFFIX.test(name ?? ""))
        .map((name) => `async:${name}`);
    });
}
/** Where an exported sync `xOf` must be pure: memory (but decisions' and matters', B-CARDS' and B-MATTERS') and the add-ons. */
const isPureScope = (file: string) =>
  (file.startsWith(`${ROOT}memory/`) &&
    !file.startsWith(`${ROOT}memory/decisions/`) &&
    !file.startsWith(`${ROOT}memory/matters/`)) ||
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
const isFunction = (node: SyntaxNode | null | undefined) =>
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
      const declaration = node.declaration as SyntaxNode | null;
      const functions =
        declaration?.type === "FunctionDeclaration"
          ? [[nameOf(declaration.id), declaration] as const]
          : ((declaration?.declarations as SyntaxNode[] | undefined) ?? [])
              .filter((item) => isFunction(item.init as SyntaxNode))
              .map(
                (item) => [nameOf(item.id), item.init as SyntaxNode] as const
              );
      return functions
        .filter(([name, fn]) => PURE_SUFFIX.test(name ?? "") && !fn.async)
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
      const [firstNode] = node.arguments as SyntaxNode[];
      const first = canonical(firstNode);
      if (canonical(node.callee) === "rowsOf" && first && LEDGERS.has(first)) {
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
function doorNamesOf(file: string, nodes: SyntaxNode[]) {
  if (!file.startsWith(`${ROOT}desk/door/`)) {
    return [];
  }
  return nodes
    .filter(
      (node) =>
        node.type === "BinaryExpression" &&
        ["===", "!=="].includes(node.operator as string)
    )
    .flatMap((node) =>
      [
        [node.left, node.right],
        [node.right, node.left],
      ].flatMap(([literal, other]) =>
        (literal as SyntaxNode).type === "StringLiteral" &&
        propertyOf(other as SyntaxNode) === "name"
          ? [`doorName:${nameOf(literal)}`]
          : []
      )
    );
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
      .map(
        (node) => ((node.key ?? node.property) as SyntaxNode | undefined)?.start
      )
  );
  return nodes
    .filter(
      (node) =>
        node.type === "Identifier" &&
        CHECK_NAME.test(node.name as string) &&
        !HEALTH_CHECK.test(node.name as string)
    )
    .filter(
      (node) =>
        !(
          node.name === "checks" &&
          TODO_CHECK_IMPORT.test(text) &&
          !fieldPositions.has(node.start)
        )
    )
    .map((node) => `decisionName:${node.name}`);
}
function namesOf(file: string, text: string) {
  const found: Record<string, number> = {};
  const nodes = file.endsWith(".swift") ? [] : nodesOf(text, file);
  const names = file.endsWith(".swift")
    ? [...swiftCodeOf(text).matchAll(OLD_SWIFT_TYPE)].map(
        (match) => `swift:${match[1]}`
      )
    : [
        ...exportedAsyncNames(nodes),
        ...ioNamesOf(file, nodes),
        ...callNamesOf(file, nodes),
        ...doorNamesOf(file, nodes),
        ...decisionNamesOf(file, text, nodes),
      ];
  for (const name of names) {
    found[name] = (found[name] ?? 0) + 1;
  }
  return found;
}

test("gates-ii-ratchets: name scanner sees aliases and async exports, ignores comments", () => {
  const found = namesOf(
    `${ROOT}host/example.ts`,
    `
    import { rowsOf as rows, isSourceOn as on } from "../memory/sources";
    import { CORRECTIONS as log } from "../memory/memory-files";
    export async function valueOf() {};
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
    namesOf(`${ROOT}desk/door/example.ts`, 'tool.name ===\n"read_example"')
  ).toEqual({ "doorName:read_example": 1 });
  expect(
    namesOf(
      "Example.swift",
      '// struct AskRow {}\n/* outer /* inner */ struct Asks {} */\nstruct AskRow {} let s = "//"'
    )
  ).toEqual({ "swift:AskRow": 1 });
});

test("names and source vocabulary stay at their exact shrinking caps", () => {
  const files = repoFiles(
    LIFE_CODE_DIR,
    ["apps"],
    [".ts", ".tsx", ".swift"]
  ).filter((file) => !TEST_FILE.test(file));
  const found = Object.fromEntries(
    files
      .map((file) => [file, namesOf(file, readCode(file))] as const)
      .filter(([, counts]) => Object.keys(counts).length)
  );
  expect(withoutReaderSites(found)).toEqual(CAPS);
});

test("names: a ledger reader's second `rowsOf` call, or a reader site gone, fails", () => {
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
