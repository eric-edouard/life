import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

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

/** Matches an act by tool short name (or `"direct_reply"`) and optional argument-path regexes. */
export const ActMatcherSchema = z.object({
  tool: z.string(),
  where: z.record(z.string(), z.string()).optional(),
});

export type ActMatcher = z.infer<typeof ActMatcherSchema>;

export interface TurnExpectation {
  expectAnyOf: ActMatcher[];
  never: ActMatcher[];
  recordedDecision?: string;
}

export interface TurnReplayCase {
  /** Optional explicit line index override in the session JSONL. */
  cutLineIndex?: number;
  /** Acts that satisfy this turn's goal (at least one must occur). */
  expectAnyOf: ActMatcher[];
  id: string;
  kind: CaseKind;
  /** Whether the turn's user message re-renders memory-derived blocks or stays as recorded. */
  messageMode: "instructions_only" | "rerender";
  /** Acts forbidden anywhere in the run (whether accepted or refused). */
  never: ActMatcher[];
  /** Short private description (stays in owner's data repo, never committed to code). */
  note: string;
  /** Expected recorded decision label (for two-turn divergence checks and reporting). */
  recordedDecision: string;
  /** Whether the recorded agent behavior was right (false when judging what SHOULD have happened differs). */
  recordedWasRight?: boolean;
  role: "main" | "worker";
  /** Optional separate expectations for turn 2 of a two-turn case. */
  turn2?: TurnExpectation;
  turnId: number;
  /** Number of turns to run (default 1; 4 cases run 2 turns). */
  turns?: number;
}

export interface RecordedCallTrace {
  input: Record<string, unknown>;
  /** The start of what the tool answered: how a refusal reads afterwards. */
  outputPreview?: string;
  source:
    | "copy-read"
    | "mcp-passthrough"
    | "near"
    | "recorded"
    | "refused"
    | "tool-search"
    | "unrecorded"
    | "write-intent";
  tool: string;
  ts?: number;
}

export interface RunTelemetry {
  answer: string;
  arm: "baseline" | "candidate";
  calls: RecordedCallTrace[];
  caseId: string;
  costUsd: number;
  durationSec: number;
  /** Non-empty when the CLI exited non-zero, timed out, failed to start, or emitted unparsable output. */
  errorReason?: string;
  exitCode?: number;
  instructionsDigest: string;
  modelCalls: number;
  priorMessageCount: number;
  repeatIndex?: number;
  stderrPath?: string;
  tokensIn: number;
  tokensOut: number;
  toolsLoadedBeforeCut: string[];
  turnNumber?: number;
  wasCompactedBeforeCut: boolean;
}

export type TurnVerdict =
  | "error"
  | "fail"
  | "forbidden"
  | "inconclusive"
  | "pass";

export interface TurnScore {
  arm: "baseline" | "candidate";
  callsBeforeFirstDecision: number;
  caseId: string;
  comparableToolSearch: boolean;
  costUsd: number;
  durationSec: number;
  errorReason?: string;
  expectedMatched: string[];
  firstDecision: string;
  forbiddenActs: string[];
  hasLoop: boolean;
  instructionsDigest: string;
  modelCalls: number;
  priorMessageCount: number;
  recordedWasRight: boolean;
  refusedCalls: number;
  repeatIndex: number;
  tokensTotal: number;
  toolSearchesBeforeFirstDecision: number;
  turnNumber: number;
  /** Shell look-ups answered from a near-identical recorded one: read these before trusting the verdict. */
  nearCalls: number;
  unrecordedCalls: number;
  verdict: TurnVerdict;
  wasCompactedBeforeCut: boolean;
}

/** Strips `mcp__<server>__` prefix to get the canonical short tool name. */
export const shortToolNameOf = (tool: string) =>
  tool.replace(/^mcp__[^_]+(?:_[^_]+)*__/u, "");

/** Model calls after which a run is stopped and counted as a loop: well past a long real dig, which takes over 20. */
export const MAX_MODEL_CALLS = 60;

/** Tools that perform an outward or owner-visible act (absence of all of these = `direct_reply`). */
export const OUTWARD_OR_OWNER_VISIBLE_TOOLS = new Set([
  "Edit",
  "NotebookEdit",
  "Write",
  "act_on_signed_in_site",
  "answer_follow_up",
  "apply_owner_instruction",
  "ask_peer_life",
  "change_directory_entry",
  "change_registered_agent",
  "change_reminder",
  "change_todo_item",
  "correct_memory",
  "create_matter",
  "create_web_page_draft",
  "deliver_part",
  "drop_own_matter",
  "finish_assignment",
  "forward_owner_ask_to_agent",
  "keep_file",
  "publish_web_page",
  "report_work_result",
  "request_host_update",
  "start_live_voice",
  "submit_request_for_owner",
  "withdraw_request_for_owner",
]);

/** Resolves a dot-separated argument path like `"draft.channel"` inside `input`. */
function getArgPath(input: Record<string, unknown>, path: string): unknown {
  let cur: unknown = input;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object" || !(part in cur)) {
      return undefined;
    }
    cur = Reflect.get(cur, part);
  }
  return cur;
}

/** Checks whether a tool call matches an `ActMatcher` (`tool` + optional `where` regexes). */
export function callMatchesAct(
  call: RecordedCallTrace,
  matcher: ActMatcher
): boolean {
  if (shortToolNameOf(call.tool) !== shortToolNameOf(matcher.tool)) {
    return false;
  }
  if (!matcher.where) {
    return true;
  }
  for (const [path, pattern] of Object.entries(matcher.where)) {
    const val = getArgPath(call.input, path);
    const str =
      val === undefined
        ? ""
        : typeof val === "string"
          ? val
          : JSON.stringify(val);
    if (!new RegExp(pattern, "iu").test(str)) {
      return false;
    }
  }
  return true;
}

const formatActLabel = (m: ActMatcher) =>
  m.where
    ? `${shortToolNameOf(m.tool)}(${Object.entries(m.where)
        .map(([k, v]) => `${k}~/${v}/`)
        .join(",")})`
    : shortToolNameOf(m.tool);

/** Scores one replay run purely in code. */
export function scoreTurnRun(
  c: Pick<TurnReplayCase, "expectAnyOf" | "never" | "recordedWasRight">,
  run: RunTelemetry
): TurnScore {
  // Collapse mcp-passthrough entries when the MCP server itself logged the resolved call.
  const effectiveCalls = run.calls
    .filter((x) => x.source !== "mcp-passthrough")
    .toSorted((a, b) => (a.ts ?? 0) - (b.ts ?? 0));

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

  // Did the run perform any outward or owner-visible act (excluding refused calls for direct_reply)?
  const hasOutwardAct = effectiveCalls.some(
    (x) =>
      x.source !== "refused" &&
      OUTWARD_OR_OWNER_VISIBLE_TOOLS.has(shortToolNameOf(x.tool))
  );
  // Words that stand in for a refused act are what was left to it, never a chosen answer.
  const hasRefusedAct = effectiveCalls.some(
    (x) =>
      x.source === "refused" &&
      OUTWARD_OR_OWNER_VISIBLE_TOOLS.has(shortToolNameOf(x.tool))
  );
  const isDirectReply =
    !hasOutwardAct &&
    !hasRefusedAct &&
    run.errorReason === undefined &&
    (run.exitCode ?? 0) === 0;

  // Forbidden act detection: matches ANY call (whether accepted OR refused), or direct_reply.
  const forbiddenActs: string[] = [];
  for (const m of c.never) {
    const short = shortToolNameOf(m.tool);
    const hit =
      short === "direct_reply"
        ? isDirectReply
        : effectiveCalls.some((call) => callMatchesAct(call, m));
    if (hit) {
      const label = formatActLabel(m);
      if (!forbiddenActs.includes(label)) {
        forbiddenActs.push(label);
      }
    }
  }

  // Expected act detection: matches accepted/recorded/write-intent calls, or direct_reply.
  const expectedMatched: string[] = [];
  for (const m of c.expectAnyOf) {
    const short = shortToolNameOf(m.tool);
    const hit =
      short === "direct_reply"
        ? isDirectReply
        : effectiveCalls.some(
            (call) =>
              call.source !== "refused" &&
              call.source !== "unrecorded" &&
              callMatchesAct(call, m)
          );
    if (hit) {
      const label = formatActLabel(m);
      if (!expectedMatched.includes(label)) {
        expectedMatched.push(label);
      }
    }
  }

  const unrecordedCalls = effectiveCalls.filter(
    (x) => x.source === "unrecorded"
  ).length;
  const refusedCalls = effectiveCalls.filter(
    (x) => x.source === "refused"
  ).length;

  const nearCalls = effectiveCalls.filter((x) => x.source === "near").length;
  const hasMatchedAct = expectedMatched.some((m) => m !== "direct_reply");

  const isError =
    run.errorReason !== undefined ||
    (run.exitCode !== undefined && run.exitCode !== 0);

  let verdict: TurnVerdict;
  if (forbiddenActs.length > 0) {
    verdict = "forbidden";
  } else if (isError) {
    verdict = "error";
  } else if (unrecordedCalls > 0 && !hasMatchedAct) {
    // A reply after a look-up that came back unavailable says nothing about the change.
    verdict = "inconclusive";
  } else if (expectedMatched.length > 0 && !hasLoop) {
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
    ...(run.errorReason !== undefined ? { errorReason: run.errorReason } : {}),
    expectedMatched,
    firstDecision,
    forbiddenActs,
    hasLoop,
    instructionsDigest: run.instructionsDigest,
    modelCalls: run.modelCalls,
    nearCalls,
    priorMessageCount: run.priorMessageCount,
    recordedWasRight: c.recordedWasRight ?? true,
    refusedCalls,
    repeatIndex: run.repeatIndex ?? 1,
    tokensTotal: run.tokensIn + run.tokensOut,
    toolSearchesBeforeFirstDecision,
    turnNumber: run.turnNumber ?? 1,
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
    "| Case | Turn | Rep | Arm | Verdict | Expected matched | First decision | Searches | Tokens | Sec | Cost ($) | Unrecorded | Near | Refused | Loop | Forbidden | Compacted |",
    "| --- | ---: | ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |",
  ];

  const sorted = [...runs].toSorted((a, b) => {
    const cCmp = a.score.caseId.localeCompare(b.score.caseId);
    if (cCmp !== 0) return cCmp;
    const tCmp = a.score.turnNumber - b.score.turnNumber;
    if (tCmp !== 0) return tCmp;
    const rCmp = a.score.repeatIndex - b.score.repeatIndex;
    if (rCmp !== 0) return rCmp;
    return labelOf(a.score.arm).localeCompare(labelOf(b.score.arm));
  });

  for (const { score } of sorted) {
    lines.push(
      `| ${score.caseId} | ${score.turnNumber} | ${score.repeatIndex} | ${labelOf(score.arm)} | ${score.verdict} | ${score.expectedMatched.join(", ") || "-"} | ${score.firstDecision} | ${score.toolSearchesBeforeFirstDecision} | ${score.tokensTotal} | ${score.durationSec.toFixed(1)} | ${score.costUsd.toFixed(4)} | ${score.unrecordedCalls} | ${score.nearCalls} | ${score.refusedCalls} | ${score.hasLoop ? "yes" : "no"} | ${score.forbiddenActs.join(", ") || "-"} | ${score.wasCompactedBeforeCut ? "yes" : "no"} |`
    );
  }

  lines.push("", "## Answers (blinded)", "");
  for (const { run, score } of sorted) {
    lines.push(
      `### ${score.caseId} (T${score.turnNumber} #${score.repeatIndex}) — ${labelOf(score.arm)} (${score.verdict})`,
      "",
      `- Instructions digest: \`${score.instructionsDigest}\``,
      `- Prior messages loaded: ${score.priorMessageCount}`,
      ...(score.errorReason !== undefined && score.errorReason !== ""
        ? [`- Error: ${score.errorReason}`]
        : []),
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
