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
const STALE_SUBSYSTEM = /(?:^|\/)desk-store\//u;

const retiredUses = (path: string, text: string): string[] => {
  const result = STALE_SUBSYSTEM.test(path) ? [path] : [];
  for (const [i, line] of text.split("\n").entries()) {
    const words = line.replace(JOINED, "$<lower> $<upper>");
    if (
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
  it("detects obsolete symbols and paths without banning ordinary words", () => {
    const path = "desk-store/db.ts";
    const text = [
      "TestDesk",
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
    ]);
    expect(
      retiredUses(
        "payments.ts",
        "Check a payment card. Ask Life for a fact check."
      )
    ).toStrictEqual([]);
  });

  it("rejects every retired request name in active sources, tests and agent instructions", () => {
    const paths = repoFiles(
      LIFE_CODE_DIR,
      [
        "AGENTS.md",
        ".claude/rules",
        "openspec/specs",
        "apps",
        "prompts",
        "docs/glossary.md",
      ],
      [".md", ".swift", ".kt", ".ts", ".js"]
    );
    expect(paths).toContain("docs/glossary.md");
    expect(
      paths.flatMap((path) => retiredUses(path, readCode(path)))
    ).toStrictEqual([]);
  });
});
