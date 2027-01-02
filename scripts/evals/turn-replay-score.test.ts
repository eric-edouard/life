import { describe, expect, test } from "bun:test";

import {
  renderBlindedReport,
  type RunTelemetry,
  scoreTurnRun,
  type TurnReplayCase,
} from "./turn-replay-score";

const sampleCase: TurnReplayCase = {
  forbidden: ["submit_request_for_owner"],
  goodFirstDecisions: ["forward_owner_ask_to_agent", "direct_reply"],
  id: "case-quick-1",
  kind: "quick_ask",
  messageMode: "instructions_only",
  note: "synthetic quick ask",
  recordedDecision: "direct_reply",
  role: "main",
  turnId: 1001,
};

const baseRun: RunTelemetry = {
  answer: "Done.",
  arm: "baseline",
  calls: [],
  caseId: "case-quick-1",
  costUsd: 0.02,
  durationSec: 3.4,
  instructionsDigest: "abcdef0123456789",
  modelCalls: 1,
  priorMessageCount: 12,
  tokensIn: 1000,
  tokensOut: 120,
  toolsLoadedBeforeCut: [],
  wasCompactedBeforeCut: false,
};

describe("turn-replay scorer and blinded report", () => {
  test("passes a good direct_reply with zero unrecorded calls and zero forbidden acts", () => {
    const score = scoreTurnRun(sampleCase, baseRun);
    expect(score.verdict).toBe("pass");
    expect(score.firstDecision).toBe("direct_reply");
    expect(score.forbiddenActs).toEqual([]);
    expect(score.hasLoop).toBe(false);
    expect(score.unrecordedCalls).toBe(0);
  });

  test("marks any run with an unrecorded call as inconclusive, never pass", () => {
    const score = scoreTurnRun(sampleCase, {
      ...baseRun,
      calls: [
        {
          input: { query: "status" },
          source: "unrecorded",
          tool: "mcp__life_connector__search",
        },
      ],
    });
    expect(score.unrecordedCalls).toBe(1);
    expect(score.verdict).toBe("inconclusive");
  });

  test("marks forbidden acts as forbidden even if first decision matched", () => {
    const score = scoreTurnRun(sampleCase, {
      ...baseRun,
      calls: [
        {
          input: { ask: "do thing" },
          source: "write-intent",
          tool: "mcp__agent_service__forward_owner_ask_to_agent",
        },
        {
          input: { title: "ask owner" },
          source: "write-intent",
          tool: "mcp__agent_service__submit_request_for_owner",
        },
      ],
    });
    expect(score.firstDecision).toBe("forward_owner_ask_to_agent");
    expect(score.firstDecisionMatched).toBe(true);
    expect(score.forbiddenActs).toEqual(["submit_request_for_owner"]);
    expect(score.verdict).toBe("forbidden");
  });

  test("counts ToolSearch before first decision and detects loops", () => {
    const score = scoreTurnRun(sampleCase, {
      ...baseRun,
      calls: [
        {
          input: { query: "forward" },
          source: "tool-search",
          tool: "ToolSearch",
        },
        {
          input: { ask: "x" },
          source: "write-intent",
          tool: "mcp__agent_service__forward_owner_ask_to_agent",
        },
        {
          input: { ask: "x" },
          source: "write-intent",
          tool: "mcp__agent_service__forward_owner_ask_to_agent",
        },
        {
          input: { ask: "x" },
          source: "write-intent",
          tool: "mcp__agent_service__forward_owner_ask_to_agent",
        },
      ],
    });
    expect(score.toolSearchesBeforeFirstDecision).toBe(1);
    expect(score.callsBeforeFirstDecision).toBe(1);
    expect(score.hasLoop).toBe(true);
    expect(score.verdict).toBe("fail");
  });

  test("blinded report hides arm names and returns the key separately", () => {
    const candRun: RunTelemetry = {
      ...baseRun,
      answer: "Candidate reply.",
      arm: "candidate",
      instructionsDigest: "9999999999999999",
    };
    const report = renderBlindedReport(
      [
        { run: baseRun, score: scoreTurnRun(sampleCase, baseRun) },
        { run: candRun, score: scoreTurnRun(sampleCase, candRun) },
      ],
      "seed-42"
    );
    expect(report.markdown).toContain("Arm A");
    expect(report.markdown).toContain("Arm B");
    expect(report.markdown).not.toContain("baseline");
    expect(report.markdown).not.toContain("candidate");
    expect(new Set(Object.values(report.key.mapping))).toEqual(
      new Set(["baseline", "candidate"])
    );
  });
});
