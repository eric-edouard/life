import { expect, test } from "bun:test";
import { SourceName } from "@life/server/src/core/names";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";
import {
  nameOf,
  nodesOf,
  readCode,
  type SyntaxNode,
  swiftCodeOf,
} from "./gate-source";

const NON_SOURCE_CALL = /^(?:kindOf|engine)$/;
const OLD_SWIFT_TYPE =
  /\b(?:struct|class|enum|actor|protocol|typealias)\s+((?:Thread)?Ask(?:s|Row|List|FullScreenView))\b/g;
const PURE_SUFFIX = /Of$/;
const DECISION_CONTEXT = /decision|inbox/i;
const CHECK_NAME = /check/i;
const TODO_CHECK_IMPORT = /import \{ checks \} from "[^"\n]*todo-list\//;
const HEALTH_FILES =
  /bridge-check\.ts$|mac-access\.ts$|http\/web-address\.ts$|integrations\.ts$/;
const TEST_FILE = /\.test\.tsx?$|\/Tests\/|\/test-data\/|\/test-support\//;

const ROOT = "apps/server/src/";
const SOURCE_OWNERS = ["sources/", "memory/sources.ts"];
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
  "apps/server/src/desk/moves/continue-on-mac.ts": {
    "sourceCompare:claude": 1,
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
  "apps/server/src/host/archive.ts": {
    "sourceCompare:whatsapp": 1,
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
    "sourceCompare:agent": 1,
    "sourceOn:told-life": 1,
  },
  "apps/server/src/host/inbox.ts": {
    "async:openDecisionOf": 1,
    "decisionName:check": 3,
    "decisionName:checks": 6,
    "decisionName:checkWithEventZones": 4,
  },
  "apps/server/src/host/init.ts": {
    "sourceCompare:claude": 2,
  },
  "apps/server/src/host/integrations.ts": {
    "sourceCompare:claude": 1,
    "sourceCompare:phone": 1,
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
  "apps/server/src/host/restore.ts": {
    "sourceCompare:notes": 3,
  },
  "apps/server/src/host/sign-in.ts": {
    "sourceCompare:claude": 2,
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
  "apps/server/src/memory/deletions.ts": {
    "sourceCompare:voice": 1,
  },
  "apps/server/src/memory/draft-send-parts.ts": {
    "async:pathRefusalOf": 1,
  },
  "apps/server/src/memory/extract.ts": {
    "sourceCompare:voice": 1,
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
  "apps/server/src/models/llm.ts": {
    "sourceCompare:claude": 2,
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
const COLLISION = /^(?:kind|group|store|engine)$/;
// Health checks, bridge checks, software updates and todo-backend reachability are not decisions.
const HEALTH_CHECK =
  /bridge|engine|automation|access|update|actionChecks|writeWaitChecks/i;
const propertyOf = (node: SyntaxNode) => nameOf(node.property) ?? nameOf(node);
const isNonSource = (node: SyntaxNode) =>
  COLLISION.test(propertyOf(node) ?? "") ||
  (node.type === "CallExpression" &&
    NON_SOURCE_CALL.test(nameOf(node.callee) ?? ""));

function namesOf(file: string, text: string) {
  const found: Record<string, number> = {};
  const add = (key: string) => {
    found[key] = (found[key] ?? 0) + 1;
  };
  if (file.endsWith(".swift")) {
    for (const match of swiftCodeOf(text).matchAll(OLD_SWIFT_TYPE)) {
      add(`swift:${match[1]}`);
    }
    return found;
  }
  const nodes = nodesOf(text);
  const aliases = new Map<string, string>();
  for (const node of nodes) {
    if (node.type === "ImportSpecifier") {
      aliases.set(nameOf(node.local) ?? "", nameOf(node.imported) ?? "");
    }
  }
  const canonical = (node: unknown) =>
    aliases.get(nameOf(node) ?? "") ?? nameOf(node);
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
  for (const node of nodes) {
    if (node.type === "ExportNamedDeclaration") {
      for (const specifier of node.specifiers as SyntaxNode[]) {
        const exported = nameOf(specifier.exported);
        if (
          asyncLocals.has(nameOf(specifier.local)) &&
          PURE_SUFFIX.test(exported ?? "")
        ) {
          add(`async:${exported}`);
        }
      }
      const declaration = node.declaration as SyntaxNode | null;
      if (
        declaration?.type === "FunctionDeclaration" &&
        declaration.async &&
        PURE_SUFFIX.test(nameOf(declaration.id) ?? "")
      ) {
        add(`async:${nameOf(declaration.id)}`);
      }
      for (const item of (declaration?.declarations as
        | SyntaxNode[]
        | undefined) ?? []) {
        if (
          (item.init as SyntaxNode | null)?.async &&
          PURE_SUFFIX.test(nameOf(item.id) ?? "")
        ) {
          add(`async:${nameOf(item.id)}`);
        }
      }
    }
    if (node.type === "CallExpression") {
      const args = node.arguments as SyntaxNode[];
      const first = canonical(args[0]);
      if (canonical(node.callee) === "rowsOf" && first && LEDGERS.has(first)) {
        add(`rowsOf:${first}`);
      }
      if (
        file.startsWith(ROOT) &&
        !SOURCE_OWNERS.some((owner) => file.startsWith(ROOT + owner)) &&
        canonical(node.callee) === "isSourceOn" &&
        args[0]?.type === "StringLiteral" &&
        SOURCES.has(first ?? "")
      ) {
        add(`sourceOn:${first}`);
      }
    }
    if (
      node.type === "BinaryExpression" &&
      ["===", "!=="].includes(node.operator as string)
    ) {
      const left = node.left as SyntaxNode;
      const right = node.right as SyntaxNode;
      for (const [literal, other] of [
        [left, right],
        [right, left],
      ]) {
        if (literal?.type !== "StringLiteral") {
          continue;
        }
        const value = nameOf(literal) as string;
        if (
          file.startsWith(`${ROOT}desk/door/`) &&
          propertyOf(other as SyntaxNode) === "name"
        ) {
          add(`doorName:${value}`);
        }
        if (
          file.startsWith(ROOT) &&
          !SOURCE_OWNERS.some((owner) => file.startsWith(ROOT + owner)) &&
          SOURCES.has(value) &&
          !isNonSource(other as SyntaxNode)
        ) {
          add(`sourceCompare:${value}`);
        }
      }
    }
    if (
      file.startsWith(`${ROOT}host/`) &&
      DECISION_CONTEXT.test(text) &&
      node.type === "Identifier" &&
      CHECK_NAME.test(node.name as string) &&
      !HEALTH_CHECK.test(node.name as string) &&
      !(
        node.name === "checks" &&
        TODO_CHECK_IMPORT.test(text) &&
        !fieldPositions.has(node.start)
      ) &&
      !HEALTH_FILES.test(file)
    ) {
      add(`decisionName:${node.name}`);
    }
  }
  return found;
}

test("gates-ii-ratchets: name scanner sees aliases and wrapped/reversed comparisons, ignores kinds and comments", () => {
  const found = namesOf(
    `${ROOT}host/example.ts`,
    `
    import { rowsOf as rows, isSourceOn as on } from "../memory/sources";
    import { CORRECTIONS as log } from "../memory/memory-files";
    export async function valueOf() {};
    const aliased = async () => {}; export { aliased as aliasOf };
    rows(log); on("gmail"); "gmail" === event.source;
    event.kind === "mail"; engine === "claude"; kindOf(event) === "mail";
    event.group === "agent"; event.store === "mail";
    // rowsOf(CORRECTIONS)
  `
  );
  expect(found).toEqual({
    "async:aliasOf": 1,
    "async:valueOf": 1,
    "rowsOf:CORRECTIONS": 1,
    "sourceCompare:gmail": 1,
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
