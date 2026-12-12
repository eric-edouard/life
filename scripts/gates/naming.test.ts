import { describe, expect, test as it } from "bun:test";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { readCode } from "./gate-source.test";

const RETIRED =
  /\b(?:answerCheck|answer_check|read_checks|request_check)\b|\b(?:ask|request)[-_ ](?:card|decision)[-_ ]for[-_ ]owner\b/giu;
const RETIRED_SYMBOL =
  /\b(?:REQUEST_DECISION|DECISION_TOOLS|ASKS_CARD|DecisionPreview|askCard|askCardAtConnector|askCardOf|readContestedDecision|TestDesk|DeskRead|DoorRole|LifeDeskConfig|DeskHealthFacts|askDesk|reconcileDesk|isDeskOn|runDeskDaemon|doorRoles|DESK_STORE|DOOR_TOOL|DecisionRequest|DecisionOwnerLookup|askDecision|requestDecision|readDecisionPreview|LIFE_DECISIONS|readPacket|isIntegrationWorking)\b/u;
const JOINED = /(?<lower>[a-z])(?<upper>[A-Z])/gu;
const STALE_LAYER = /`(?:(?:desk|decisions|door)\/|desk-tests)`/u;
// Prose can name the service without referencing a tool. Stored settings, CLI names and case IDs stay stable.
const STALE_RECEIPT = /\breached["']?\s*:\s*["']desk["']/u;
const STALE_SERVICE_PROSE =
  /\b(?:the|this|its|life['’]s|whose|running|signed-out|owner['’]s) desk\b(?!-)|\bdesk-(?:polled|opened|started|reads|turn packets)\b|(?<!B-)\bdesk\s+(?!report-line\b|runtime \{what\})[a-z]+\b|archive\/watch\/desk\b|phone, desk, or host|`desk\/`/iu;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/u;
const QUOTED_DESK = /[`'"]desk[`'"]/iu;
// Still-active M19 contracts in code comments: setting key, stored actor/opened_by literal, MCP server name, CLI verb.
const ACTIVE_COMMENT_DESK_CONTRACT =
  /\bwhile `desk` is set\b|(?:asks?|asking|as|or) `desk`|\(`desk`, the hand-out\)|built-in agent `desk`|MCP server `desk`|agent tool server is `desk`|options on `desk` itself/u;
// Quoted stale parameter or service prose in docs or comments without relying on a trailing verb list.
const STALE_QUOTED_PROSE =
  /\b(?:the|this|its|life['’]s|whose|running|signed-out|owner['’]s)\s+`desk`(?!\s+(?:setting|agent tool server|MCP server)\b)|\b(?:on|for|from|into|through|under|using|given)\s+`desk`(?!\s+itself\b)(?:\s*[,:;.]|\s+[a-z])|`desk`\s*['’]s\b|`desk`\s+(?!(?:is\s+(?:set|off)\b|setting\b|agent tool server\b|MCP server\b|says\b|and\s+`helper`|or\s+`owner`|itself\b|unset\b))[a-z]+\b|@param\s+(?:\{[^}]*\}\s+)?`?desk`?\b/iu;
const STALE_SUBSYSTEM = /(?:^|\/)desk-store\//u;

const isStaleQuotedDesk = (line: string): boolean =>
  (COMMENT_LINE.test(line) &&
    QUOTED_DESK.test(line) &&
    !ACTIVE_COMMENT_DESK_CONTRACT.test(line)) ||
  STALE_QUOTED_PROSE.test(line);

const retiredUses = (path: string, text: string): string[] => {
  const result = STALE_SUBSYSTEM.test(path) ? [path] : [];
  for (const [i, line] of text.split("\n").entries()) {
    const words = line.replace(JOINED, "$<lower> $<upper>");
    if (
      STALE_RECEIPT.test(line) ||
      STALE_SERVICE_PROSE.test(line) ||
      isStaleQuotedDesk(line) ||
      RETIRED_SYMBOL.test(line) ||
      line.match(RETIRED) ||
      words.match(RETIRED)
    ) {
      result.push(`${path}:${i + 1}`);
    }
  }
  return result;
};

describe("retired request vocabulary", () => {
  it("keeps the service layer current in the architecture and helper guides", (): void => {
    for (const file of [
      "docs/architecture.md",
      "docs/helpers.md",
      ".claude/rules/agent-service.md",
    ]) {
      expect(readCode(file)).not.toMatch(STALE_LAYER);
    }
  });
  it("agent-service-prose-retirement: detects obsolete symbols and paths without banning ordinary words", () => {
    const path = "desk-store/db.ts";
    const text = [
      "TestDesk",
      "Desk is off",
      "Every desk-polled archive reader",
      "Read the desk’s answer",
      'reached: "desk"',
      "answerCheck()",
      "request_decision_for_owner",
      "type AskCardForOwner = unknown",
    ].join("\n");
    expect(retiredUses(path, text)).toStrictEqual([
      path,
      `${path}:1`,
      `${path}:2`,
      `${path}:3`,
      `${path}:4`,
      `${path}:5`,
      `${path}:6`,
      `${path}:7`,
      `${path}:8`,
    ]);
    expect(
      retiredUses(
        "payments.ts",
        "Check a payment card. Ask Life for a fact check. Keep `desk.sqlite`, desk_off, Run agents is off (settings: desk) and life desk report-line."
      )
    ).toStrictEqual([]);
  });
});

describe("quoted parameter prose", (): void => {
  it("catches quoted stale parameter prose without rejecting active M19 contract comments", (): void => {
    const stale = [
      "/** The runtime `desk` drives for `name`, if registered. */",
      "/** On `desk`, agent `id` sends one MCP request. */",
      "// Pass `desk` to the helper.",
      '/** Stops "desk" cleanly. */',
      "Read `desk`'s answer.",
      "/** @param desk the service */",
    ].join("\n");
    expect(retiredUses("runtime.ts", stale)).toStrictEqual([
      "runtime.ts:1",
      "runtime.ts:2",
      "runtime.ts:3",
      "runtime.ts:4",
      "runtime.ts:5",
      "runtime.ts:6",
    ]);
    const activeContracts = [
      "// kept while `desk` is set",
      "/** Every registered agent asks as `desk`, its own `agent` tells them apart. */",
      "// the agent tool server as MCP server `desk`;",
      "// The agent tool server is `desk`.",
      "* Zero options on `desk` itself.",
      "/** Who opened it: (`desk`, the hand-out). */",
      "Off until his `desk` setting.",
      "On any server but its own `desk` agent tool server.",
    ].join("\n");
    expect(retiredUses("active.ts", activeContracts)).toStrictEqual([]);
  });
});

describe("active naming guidance", (): void => {
  it("rejects every retired request name in active sources, tests and agent instructions", () => {
    const paths = repoFiles(
      LIFE_CODE_DIR,
      [
        "AGENTS.md",
        ".claude/rules",
        ".claude/skills",
        ":(glob)docs/*.md",
        "docs/use",
        "scripts/e2e",
        "SECURITY.md",
        "openspec/specs",
        "apps",
        "prompts",
      ],
      [".md", ".swift", ".kt", ".ts", ".js"]
    );
    expect(paths).toContain("docs/glossary.md");
    expect(paths).toContain(".claude/rules/sources.md");
    expect(
      paths.flatMap((path) => retiredUses(path, readCode(path)))
    ).toStrictEqual([]);
  });
});
