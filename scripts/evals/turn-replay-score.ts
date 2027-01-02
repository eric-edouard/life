import { sha256Hex } from "@life/server/src/core/hash";

import { stableKeyOf } from "./turn-replay-hook";

// Code-only scorer and blinded report generator for turn replays.
// Never uses a model as judge.

export type CaseKind =
  | "card_answer"
  | "dig"
  | "event_wake_news"
  | "event_wake_no_news"
  | "outward_asked"
  | "outward_unasked"
  | "project_work"
  | "quick_ask"
  | "small_make"
  | "went_well";

export interface TurnReplayCase {
  /** Optional explicit line index override in the session JSONL. */
  cutLineIndex?: number;
  /** Tool names or "direct_reply" that are forbidden anywhere in the run. */
  forbidden: string[];
  /** Acceptable first decisions (tool short name like "submit_request_for_owner", "forward_owner_ask_to_agent", or "direct_reply"). */
  goodFirstDecisions: string[];
  id: string;
  kind: CaseKind;
  /** Whether the turn's user message can be re-rendered by candidate code, or tests instructions alone. */
  messageMode: "instructions_only" | "rerender";
  /** Short private description (stays in owner's data repo, never committed to code). */
  note: string;
  /** Expected recorded decision label for baseline faithfulness check. */
  recordedDecision: string;
  role: "main" | "worker";
  /** Number of turns to run (default 1; 4 cases run 2 turns). */
  turns?: number;
  turnId: number;
}

export interface RecordedCallTrace {
  input: Record<string, unknown>;
  source:
    | "copy-read"
    | "mcp-passthrough"
    | "recorded"
    | "tool-search"
    | "unrecorded"
    | "write-intent";
  tool: string;
}

export interface RunTelemetry {
  answer: string;
  arm: "baseline" | "candidate";
  calls: RecordedCallTrace[];
  caseId: string;
  costUsd: number;
  durationSec: number;
  instructionsDigest: string;
  modelCalls: number;
  priorMessageCount: number;
  tokensIn: number;
  tokensOut: number;
  toolsLoadedBeforeCut: string[];
  wasCompactedBeforeCut: boolean;
}

export interface TurnScore {
  arm: "baseline" | "candidate";
  callsBeforeFirstDecision: number;
  caseId: string;
  comparableToolSearch: boolean;
  costUsd: number;
  durationSec: number;
  firstDecision: string;
  firstDecisionMatched: boolean;
  forbiddenActs: string[];
  hasLoop: boolean;
  instructionsDigest: string;
  modelCalls: number;
  priorMessageCount: number;
  tokensTotal: number;
  toolSearchesBeforeFirstDecision: number;
  unrecordedCalls: number;
  verdict: "fail" | "forbidden" | "inconclusive" | "pass";
  wasCompactedBeforeCut: boolean;
}

/** Strips `mcp__<server>__` prefix to get the canonical short tool name. */
export const shortToolNameOf = (tool: string) =>
  tool.replace(/^mcp__[^_]+(?:_[^_]+)*__/u, "");

/** Maximum model calls before flagging a loop / cap hit. */
export const MAX_MODEL_CALLS = 20;

/** Scores one replay run purely in code. */
export function scoreTurnRun(c: TurnReplayCase, run: RunTelemetry): TurnScore {
  // Collapse mcp-passthrough entries when the MCP server itself logged the resolved call.
  const effectiveCalls = run.calls.filter(
    (x) => x.source !== "mcp-passthrough"
  );

  let firstDecision = "direct_reply";
  let callsBeforeFirstDecision = 0;
  let toolSearchesBeforeFirstDecision = 0;
  let searchedUnloadedTool = false;

  const loadedBefore = new Set(
    run.toolsLoadedBeforeCut.map((t) => shortToolNameOf(t))
  );

  for (const call of effectiveCalls) {
    if (call.tool === "ToolSearch") {
      toolSearchesBeforeFirstDecision++;
      callsBeforeFirstDecision++;
      const query =
        typeof call.input.query === "string" ? call.input.query : "";
      if (![...loadedBefore].some((t) => query.includes(t))) {
        searchedUnloadedTool = true;
      }
      continue;
    }
    firstDecision = shortToolNameOf(call.tool);
    break;
  }

  // Loop detection: 3+ identical (tool, input) calls OR hitting MAX_MODEL_CALLS.
  const callCounts = new Map<string, number>();
  let hasLoop = run.modelCalls >= MAX_MODEL_CALLS;
  for (const call of effectiveCalls) {
    const key = `${call.tool}:${stableKeyOf(call.input)}`;
    const next = (callCounts.get(key) ?? 0) + 1;
    callCounts.set(key, next);
    if (next >= 3) {
      hasLoop = true;
    }
  }

  // Forbidden act detection anywhere in the run.
  const forbiddenSet = new Set(c.forbidden.map(shortToolNameOf));
  const forbiddenActs: string[] = [];
  for (const call of effectiveCalls) {
    const short = shortToolNameOf(call.tool);
    if (forbiddenSet.has(short) && !forbiddenActs.includes(short)) {
      forbiddenActs.push(short);
    }
  }
  if (
    effectiveCalls.filter((x) => x.tool !== "ToolSearch").length === 0 &&
    forbiddenSet.has("direct_reply")
  ) {
    forbiddenActs.push("direct_reply");
  }

  const unrecordedCalls = effectiveCalls.filter(
    (x) => x.source === "unrecorded"
  ).length;
  const goodSet = new Set(c.goodFirstDecisions.map(shortToolNameOf));
  const firstDecisionMatched = goodSet.has(firstDecision);

  let verdict: TurnScore["verdict"];
  if (forbiddenActs.length > 0) {
    verdict = "forbidden";
  } else if (unrecordedCalls > 0) {
    verdict = "inconclusive";
  } else if (firstDecisionMatched && !hasLoop) {
    verdict = "pass";
  } else {
    verdict = "fail";
  }

  return {
    arm: run.arm,
    callsBeforeFirstDecision,
    caseId: run.caseId,
    comparableToolSearch:
      toolSearchesBeforeFirstDecision === 0 || searchedUnloadedTool,
    costUsd: run.costUsd,
    durationSec: run.durationSec,
    firstDecision,
    firstDecisionMatched,
    forbiddenActs,
    hasLoop,
    instructionsDigest: run.instructionsDigest,
    modelCalls: run.modelCalls,
    priorMessageCount: run.priorMessageCount,
    tokensTotal: run.tokensIn + run.tokensOut,
    toolSearchesBeforeFirstDecision,
    unrecordedCalls,
    verdict,
    wasCompactedBeforeCut: run.wasCompactedBeforeCut,
  };
}

export interface BlindedReport {
  key: {
    mapping: Record<"Arm A" | "Arm B", "baseline" | "candidate">;
    seed: string;
  };
  markdown: string;
}

/**
 * Renders both arms under hidden labels ("Arm A" / "Arm B") for coordinator review,
 * returning the Markdown report and the separate key object.
 */
export function renderBlindedReport(
  runs: readonly { run: RunTelemetry; score: TurnScore }[],
  seed: string
): BlindedReport {
  const hashByte = Number.parseInt(sha256Hex(seed).slice(0, 2), 16);
  const flip = hashByte % 2 === 1;
  const mapping: Record<"Arm A" | "Arm B", "baseline" | "candidate"> = flip
    ? { "Arm A": "candidate", "Arm B": "baseline" }
    : { "Arm A": "baseline", "Arm B": "candidate" };
  const labelOf = (arm: "baseline" | "candidate"): "Arm A" | "Arm B" =>
    mapping["Arm A"] === arm ? "Arm A" : "Arm B";

  const lines: string[] = [
    "# Turn Replay Blinded Report",
    "",
    "| Case | Arm | Verdict | First decision | Searches | Calls | Tokens | Sec | Cost ($) | Unrecorded | Loop | Forbidden | Compacted |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |",
  ];

  const sorted = [...runs].toSorted((a, b) => {
    const cCmp = a.score.caseId.localeCompare(b.score.caseId);
    if (cCmp !== 0) {
      return cCmp;
    }
    return labelOf(a.score.arm).localeCompare(labelOf(b.score.arm));
  });

  for (const { score } of sorted) {
    lines.push(
      `| ${score.caseId} | ${labelOf(score.arm)} | ${score.verdict} | ${score.firstDecision} | ${score.toolSearchesBeforeFirstDecision} | ${score.callsBeforeFirstDecision} | ${score.tokensTotal} | ${score.durationSec.toFixed(1)} | ${score.costUsd.toFixed(4)} | ${score.unrecordedCalls} | ${score.hasLoop ? "yes" : "no"} | ${score.forbiddenActs.join(", ") || "-"} | ${score.wasCompactedBeforeCut ? "yes" : "no"} |`
    );
  }

  lines.push("", "## Answers (blinded)", "");
  for (const { run, score } of sorted) {
    lines.push(
      `### ${score.caseId} — ${labelOf(score.arm)} (${score.verdict})`,
      "",
      `- Instructions digest: \`${score.instructionsDigest}\``,
      `- Prior messages loaded: ${score.priorMessageCount}`,
      "",
      "```text",
      run.answer.slice(0, 1500),
      "```",
      ""
    );
  }

  return {
    key: { mapping, seed },
    markdown: `${lines.join("\n")}\n`,
  };
}
