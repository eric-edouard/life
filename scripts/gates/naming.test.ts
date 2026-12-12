import { describe, expect, test as it } from "bun:test";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { readCode } from "./gate-source.test";

const RETIRED =
  /\b(?:answerCheck|answer_check|read_checks|request_check)\b|\b(?:ask|request)[-_ ](?:card|decision)[-_ ]for[-_ ]owner\b/giu;
const JOINED = /(?<lower>[a-z])(?<upper>[A-Z])/gu;
const STALE_SUBSYSTEM = /(?:^|\/)desk-store\//u;

const retiredUses = (path: string, text: string): string[] => {
  const result = STALE_SUBSYSTEM.test(path) ? [path] : [];
  for (const [i, line] of text.split("\n").entries()) {
    const words = line.replace(JOINED, "$<lower> $<upper>");
    if (line.match(RETIRED) || words.match(RETIRED)) {
      result.push(`${path}:${i + 1}`);
    }
  }
  return result;
};

describe("retired request vocabulary", () => {
  it("detects obsolete symbols and paths without banning ordinary words", () => {
    const path = "desk-store/db.ts";
    const text = [
      "answerCheck()",
      "request_decision_for_owner",
      "type AskCardForOwner = unknown",
    ].join("\n");
    expect(retiredUses(path, text)).toStrictEqual([
      path,
      `${path}:1`,
      `${path}:2`,
      `${path}:3`,
    ]);
    expect(
      retiredUses(
        "payments.ts",
        "Check a payment card. Ask Life for a fact check."
      )
    ).toStrictEqual([]);
  });

  it("keeps the remaining references confined to the two tests awaiting conversion", () => {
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
    const remaining = new Map<string, number>();
    for (const path of paths) {
      const hits = retiredUses(path, readCode(path));
      if (hits.length > 0) {
        remaining.set(path, hits.length);
      }
    }
    expect(Object.fromEntries(remaining)).toStrictEqual({
      "apps/ios/Kit/Tests/LifeConnectorTests/DecisionNotificationPairingTests.swift": 1,
      "apps/server/src/memory/decisions/answer-decision.test.ts": 44,
    });
  });
});
