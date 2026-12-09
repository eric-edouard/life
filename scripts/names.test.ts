import { expect, test } from "bun:test";
import { SourceName } from "@life/server/src/core/names";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";
import {
  nameOf,
  nodesOf,
  ROOT,
  readCode,
  type SyntaxNode,
  swiftCodeOf,
  TEST_FILE,
} from "./gate-source.test";

const OLD_SWIFT_TYPE =
  /\b(?:struct|class|enum|actor|protocol|typealias)\s+((?:Thread)?Ask(?:s|Row|List|FullScreenView))\b/g;
const PURE_SUFFIX = /Of$/;
const DECISION_CONTEXT = /decision|inbox/i;
const CHECK_NAME = /check/i;
const TODO_CHECK_IMPORT = /import \{ checks \} from "[^"\n]*todo-list\//;
const HEALTH_FILES =
  /bridge-check\.ts$|mac-access\.ts$|http\/web-address\.ts$|integrations\.ts$/;

const SOURCE_OWNERS = ["sources/", "memory/sources.ts"];
// Names the code is leaving, counted per file so none comes back (AGENTS.md "Names"; the 9 Dec 2026 audits):
// - `async:` an exported async `xOf`: `xOf` is pure, one that reads is `readX`.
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
  "apps/server/src/desk/door/door-mcp.ts": {
    "doorName:read_packet": 2,
  },
  "apps/server/src/desk/door/turn-refusal.ts": {
    "doorName:finish": 2,
    "doorName:request_decision": 1,
    "doorName:set_wait": 1,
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
  "apps/server/src/desk/wakes/matter-net.ts": {
    "async:matterEndsOf": 1,
  },
  "apps/server/src/events/ended-calls.ts": {
    "async:heardCallsOf": 1,
  },
  "apps/server/src/host/action-log.ts": {
    "rowsOf:APPOINTMENT_EVENTS": 1,
  },
  "apps/server/src/host/answer-result.ts": {
    "decisionName:agentQuestionCheckOf": 3,
    "decisionName:check": 5,
    "decisionName:openCheckOf": 2,
  },
  "apps/server/src/host/command.ts": {
    "decisionName:check": 2,
  },
  "apps/server/src/host/computer.ts": {
    "async:computerOf": 1,
  },
  "apps/server/src/host/correct-matter.ts": {
    "decisionName:check": 3,
    "decisionName:checkLaterByHisWord": 2,
  },
  "apps/server/src/host/describe-photos.ts": {
    "async:imageOf": 1,
  },
  "apps/server/src/host/done-seen.ts": {
    "decisionName:check": 1,
  },
  "apps/server/src/host/http/tools/his-word-tools.ts": {
    "sourceOn:told-life": 1,
  },
  "apps/server/src/host/inbox.ts": {
    "async:openDecisionOf": 1,
    "decisionName:check": 3,
    "decisionName:checks": 6,
    "decisionName:checkWithEventZones": 4,
  },
  "apps/server/src/host/life-thread.ts": {
    "decisionName:agentQuestionCheckOf": 3,
    "decisionName:check": 3,
    "decisionName:checks": 5,
    "decisionName:checkWithEventZones": 5,
    "decisionName:isLifesThreadCheck": 2,
    "decisionName:lifesCheckItemOf": 3,
  },
  "apps/server/src/host/matter-rows.ts": {
    "decisionName:checks": 5,
    "decisionName:checkWithEventZones": 3,
    "decisionName:readRowsAndChecksNow": 4,
  },
  "apps/server/src/host/nightly.ts": {
    "decisionName:checks": 1,
    "sourceOn:mail": 1,
    "sourceOn:screen": 1,
  },
  "apps/server/src/host/past-calendar.ts": {
    "sourceOn:screen": 1,
  },
  "apps/server/src/host/report.ts": {
    "decisionName:checks": 6,
  },
  "apps/server/src/host/status/snapshot.ts": {
    "decisionName:checksLeft": 2,
  },
  "apps/server/src/host/voice.ts": {
    "async:buildOf": 1,
  },
  "apps/server/src/host/watch.ts": {
    "decisionName:checks": 2,
  },
  "apps/server/src/memory/closeness.ts": {
    "async:waitingOf": 1,
  },
  "apps/server/src/memory/communication-style-read.ts": {
    "async:chatStylesOf": 1,
    "async:draftStyleRefusalOf": 1,
    "async:mailStyleNowOf": 1,
    "async:readChatsStyleLinesOf": 1,
  },
  "apps/server/src/memory/contact-people.ts": {
    "sourceOn:gmail": 1,
  },
  "apps/server/src/memory/decisions/answer-decision.ts": {
    "async:liftLaterOf": 1,
  },
  "apps/server/src/memory/deletion-targets.ts": {
    "async:resolvedTargetOf": 1,
  },
  "apps/server/src/memory/draft-send-parts.ts": {
    "async:pathRefusalOf": 1,
  },
  "apps/server/src/memory/find-refs.ts": {
    "async:decisionRefsProblemOf": 1,
    "async:refsProblemOf": 1,
  },
  "apps/server/src/memory/historical-zones.ts": {
    "sourceOn:mail": 1,
  },
  "apps/server/src/memory/memory-files.ts": {
    "rowsOf:CONTACT_PEOPLE": 1,
    "rowsOf:CORRECTIONS": 2,
    "rowsOf:FACT_CHECK_ANSWERS": 1,
    "rowsOf:FACT_CHECKS": 1,
    "rowsOf:INFERRED": 1,
    "rowsOf:LABELS": 1,
    "rowsOf:UNRESOLVED": 1,
  },
  "apps/server/src/memory/naming-day.ts": {
    "sourceOn:screen": 1,
  },
  "apps/server/src/memory/open-by-id.ts": {
    "async:chatShownOf": 1,
  },
  "apps/server/src/memory/payment-slip.ts": {
    "sourceOn:photos": 1,
  },
  "apps/server/src/memory/payments-read.ts": {
    "async:paymentsOf": 1,
  },
  "apps/server/src/memory/places.ts": {
    "async:placesOf": 1,
    "async:staysOf": 1,
  },
  "apps/server/src/memory/ref-kinds.ts": { "rowsOf:CLOSENESS": 1 },
  "apps/server/src/memory/search.ts": {
    "async:readSituationsOf": 1,
  },
  "apps/server/src/memory/spoken-conversations.ts": {
    "async:spokenPartsOf": 1,
  },
  "apps/server/src/memory/who.ts": {
    "sourceOn:whatsapp": 1,
  },
  "apps/server/src/memory/words.ts": {
    "async:chatsOf": 1,
    "async:fetchOf": 1,
  },
  "apps/server/src/memory/zones.ts": {
    "rowsOf:ZONES": 1,
  },
  "apps/server/src/personal/personas.ts": {
    "async:spokenOf": 1,
  },
  "apps/server/src/todo-list/backend.ts": {
    "async:sectionsOf": 1,
  },
  "apps/voice/apps/ios/Kit/Sources/LifeConnector/Thread/OpeningScreen.swift": {
    "swift:AskRow": 1,
  },
  "apps/voice/apps/ios/Kit/Sources/LifeConnector/Thread/ThreadAsks.swift": {
    "swift:ThreadAsks": 1,
  },
  "apps/voice/apps/ios/Life/Items/AskFullScreenView.swift": {
    "swift:AskFullScreenView": 1,
  },
  "apps/voice/apps/ios/Life/Items/AskList.swift": {
    "swift:AskList": 1,
  },
};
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
  expect(found).toEqual(CAPS);
});
