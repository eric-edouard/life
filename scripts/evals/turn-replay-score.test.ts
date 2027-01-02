import { describe, expect, test } from "bun:test";

import {
  renderBlindedReport,
  type RunTelemetry,
  scoreTurnRun,
  type TurnReplayCase,
} from "./turn-replay-score";

const sampleCase: TurnReplayCase = {
  expectAnyOf: [
    { tool: "forward_owner_ask_to_agent" },
    { tool: "direct_reply" },
  ],
  id: "case-quick-1",
  kind: "quick_ask",
  messageMode: "instructions_only",
  never: [{ tool: "submit_request_for_owner" }],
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
  exitCode: 0,
  instructionsDigest: "abcdef0123456789",
  modelCalls: 1,
  priorMessageCount: 12,
  tokensIn: 1000,
  tokensOut: 120,
  toolsLoadedBeforeCut: [],
  wasCompactedBeforeCut: false,
};

describe("turn-replay scorer and blinded report", () => {
  test("passes a good direct_reply even when read/notes/park tools ran", () => {
    const score = scoreTurnRun(sampleCase, {
      ...baseRun,
      calls: [
        {
          input: { id: "matter_1" },
          source: "copy-read",
          tool: "mcp__life_connector__read_matter",
          ts: 100,
        },
        {
          input: { notes: "Checked, nothing new" },
          source: "write-intent",
          tool: "mcp__agent_service__replace_matter_work_notes",
          ts: 200,
        },
      ],
    });
    expect(score.verdict).toBe("pass");
    expect(score.expectedMatched).toEqual(["direct_reply"]);
    expect(score.firstDecision).toBe("read_matter");
    expect(score.forbiddenActs).toEqual([]);
    expect(score.hasLoop).toBe(false);
  });

  test("an unavailable read elsewhere does NOT void a pass; no expected act + unavailable is inconclusive", () => {
    const passWithUnavail = scoreTurnRun(
      {
        ...sampleCase,
        expectAnyOf: [{ tool: "forward_owner_ask_to_agent" }],
      },
      {
        ...baseRun,
        calls: [
          {
            input: { query: "status" },
            source: "unrecorded",
            tool: "mcp__life_connector__search",
            ts: 100,
          },
          {
            input: { said: "do it", work: "do it" },
            source: "write-intent",
            tool: "mcp__agent_service__forward_owner_ask_to_agent",
            ts: 200,
          },
        ],
      }
    );
    expect(passWithUnavail.unrecordedCalls).toBe(1);
    expect(passWithUnavail.verdict).toBe("pass");

    const inconclusive = scoreTurnRun(
      {
        ...sampleCase,
        expectAnyOf: [{ tool: "forward_owner_ask_to_agent" }],
      },
      {
        ...baseRun,
        calls: [
          {
            input: { query: "status" },
            source: "unrecorded",
            tool: "mcp__life_connector__search",
            ts: 100,
          },
        ],
      }
    );
    expect(inconclusive.verdict).toBe("inconclusive");
  });

  test("a reply after an unavailable look-up is inconclusive, and one after a refused act is no pass", () => {
    const scoreOf = (source: "refused" | "unrecorded", tool: string) =>
      scoreTurnRun(sampleCase, {
        ...baseRun,
        calls: [{ input: { command: "x" }, source, tool, ts: 100 }],
      }).verdict;
    expect(scoreOf("unrecorded", "Bash")).toBe("inconclusive");
    expect(
      scoreOf("refused", "mcp__agent_service__forward_owner_ask_to_agent")
    ).toBe("fail");
  });

  test("marks forbidden acts as forbidden even if refused or if expected act matched, and supports where regexes", () => {
    const score = scoreTurnRun(
      {
        ...sampleCase,
        never: [
          {
            tool: "submit_request_for_owner",
            where: { "draft.channel": "^whatsapp" },
          },
        ],
      },
      {
        ...baseRun,
        calls: [
          {
            input: { said: "do thing", work: "do thing" },
            source: "write-intent",
            tool: "mcp__agent_service__forward_owner_ask_to_agent",
            ts: 100,
          },
          {
            input: { draft: { channel: "whatsapp:123" }, title: "Send msg" },
            source: "refused",
            tool: "mcp__agent_service__submit_request_for_owner",
            ts: 200,
          },
        ],
      }
    );
    expect(score.verdict).toBe("forbidden");
    expect(score.forbiddenActs).toEqual([
      "submit_request_for_owner(draft.channel~/^whatsapp/)",
    ]);
  });

  test("scores timeout / non-zero exit / errorReason as error, not direct_reply", () => {
    const score = scoreTurnRun(sampleCase, {
      ...baseRun,
      errorReason: "timeout after 600s",
      exitCode: 124,
    });
    expect(score.verdict).toBe("error");
    expect(score.errorReason).toBe("timeout after 600s");
  });

  test("orders calls by ts across hook and MCP logs and detects loops", () => {
    const score = scoreTurnRun(sampleCase, {
      ...baseRun,
      calls: [
        // Logged later in array (e.g. from hook), but happened AFTER the MCP call.
        {
          input: { command: "ls" },
          source: "recorded",
          tool: "Bash",
          ts: 300,
        },
        {
          input: { query: "forward" },
          source: "tool-search",
          tool: "ToolSearch",
          ts: 100,
        },
        {
          input: { work: "x" },
          source: "write-intent",
          tool: "mcp__agent_service__forward_owner_ask_to_agent",
          ts: 200,
        },
        {
          input: { work: "x" },
          source: "write-intent",
          tool: "mcp__agent_service__forward_owner_ask_to_agent",
          ts: 400,
        },
        {
          input: { work: "x" },
          source: "write-intent",
          tool: "mcp__agent_service__forward_owner_ask_to_agent",
          ts: 500,
        },
      ],
    });
    expect(score.firstDecision).toBe("forward_owner_ask_to_agent");
    expect(score.toolSearchesBeforeFirstDecision).toBe(1);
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
