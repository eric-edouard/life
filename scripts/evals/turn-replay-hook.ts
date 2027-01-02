import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { realTime } from "@life/server/src/core/clock";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";

// PreToolUse hook for turn evaluation (`scripts/evals/replay-turns.ts`):
// - Shell (`Bash`): swaps `updatedInput.command` to `printf '%s' <quoted>` of the recorded output
//   or `UNAVAILABLE` so no real shell command ever runs.
// - File read (`Read`): writes the recorded output (or `UNAVAILABLE`) into
//   `<runDir>/files/f-<seq>.txt` and swaps `updatedInput.file_path` to that file.
// - `ToolSearch`: allowed so Claude can load deferred schemas from the local MCP server.
// - `mcp__life_connector__*` / `mcp__agent_service__*`: allowed so calls reach the local MCP server.
// - Every other tool: denied with the recorded output or `UNAVAILABLE`.
// Every call is appended to `state.logPath` with a millisecond timestamp `ts`.

export const UNAVAILABLE = "This result is unavailable right now.";

export interface RecordedToolCall {
  input: Record<string, unknown>;
  output: string;
  tool: string;
}

export interface HookState {
  logPath: string;
  mockReadsDir: string;
  recorded: RecordedToolCall[];
  usedIndicesPath: string;
}

export interface ToolCallLogEntry {
  input: Record<string, unknown>;
  outputPreview: string;
  seq: number;
  source:
    | "mcp-passthrough"
    | "near"
    | "recorded"
    | "tool-search"
    | "unrecorded";
  tool: string;
  ts: number;
}

/** Stable JSON serialization with sorted keys for matching recorded tool calls. */
export function stableKeyOf(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableKeyOf).join(",")}]`;
  }
  const entries = Object.entries(value).toSorted(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableKeyOf(v)}`).join(",")}}`;
}

/** Single-quote shell escaping safe for POSIX `sh` / `bash` `printf '%s'`. */
export const shellQuote = (text: string) =>
  `'${text.replaceAll("'", "'\\''")}'`;

/** `isNear`: the output of a command typed a little differently, counted apart so a reader can check it. */
interface RecordedMatch {
  index: number;
  isNear?: true;
  output: string;
}

/** Finds the next unused recorded call matching `(tool, input)` (exact match first, then primary key for Bash/Read). */
export function matchRecordedCall(
  recorded: readonly RecordedToolCall[],
  used: Set<number>,
  tool: string,
  input: Record<string, unknown>
): RecordedMatch | undefined {
  const targetKey = stableKeyOf(input);
  for (let i = 0; i < recorded.length; i++) {
    const rec = recorded[i];
    if (!rec || used.has(i) || rec.tool !== tool) {
      continue;
    }
    if (stableKeyOf(rec.input) === targetKey) {
      return { index: i, output: rec.output };
    }
  }
  // Secondary match for Bash (same command string) or Read (same file_path).
  for (let i = 0; i < recorded.length; i++) {
    const rec = recorded[i];
    if (!rec || used.has(i) || rec.tool !== tool) {
      continue;
    }
    if (
      tool === "Bash" &&
      typeof input.command === "string" &&
      rec.input.command === input.command
    ) {
      return { index: i, output: rec.output };
    }
    if (
      tool === "Read" &&
      typeof input.file_path === "string" &&
      rec.input.file_path === input.file_path
    ) {
      return { index: i, output: rec.output };
    }
  }
  return tool === "Bash" && typeof input.command === "string"
    ? nearestShellCallOf(recorded, used, input.command)
    : undefined;
}

const wordsOf = (command: string) =>
  new Set(command.toLowerCase().match(/[a-z0-9_]{2,}/gu));

/** What a command asks about: its words holding a digit (ids, dates, numbers), a line limit aside. */
const numbersOf = (command: string) =>
  new Set(
    command
      .toLowerCase()
      .replaceAll(/\b(?:head|tail|limit)\s+(?:-n\s*|-)?\d+/gu, "")
      .match(/[a-z_]*\d[a-z0-9_]*/gu)
  );

/** The unused recorded command with the same ids and numbers and at least half the words of `command`: the same look-up is rarely typed twice alike. */
function nearestShellCallOf(
  recorded: readonly RecordedToolCall[],
  used: Set<number>,
  command: string
): RecordedMatch | undefined {
  const words = wordsOf(command);
  const numbers = numbersOf(command);
  let best: (RecordedMatch & { shared: number }) | undefined;
  for (const [index, rec] of recorded.entries()) {
    if (
      rec.tool !== "Bash" ||
      used.has(index) ||
      typeof rec.input.command !== "string"
    ) {
      continue;
    }
    if (numbers.symmetricDifference(numbersOf(rec.input.command)).size > 0) {
      continue;
    }
    const theirs = wordsOf(rec.input.command);
    const shared = words.intersection(theirs).size / words.union(theirs).size;
    if (shared >= 0.5 && shared > (best?.shared ?? 0)) {
      best = { index, isNear: true, output: rec.output, shared };
    }
  }
  return best;
}

export interface HookDecision {
  hookSpecificOutput: {
    hookEventName: "PreToolUse";
    permissionDecision: "allow" | "deny";
    permissionDecisionReason?: string;
    updatedInput?: Record<string, unknown>;
  };
}

/** Evaluates one PreToolUse event against `state`, updating `usedIndicesPath` and appending to `logPath`. */
export function evaluatePreToolUse(
  event: { tool_input?: Record<string, unknown>; tool_name?: string },
  state: HookState
): HookDecision {
  const tool = event.tool_name ?? "";
  const input = event.tool_input ?? {};

  const parsedUsed: unknown = existsSync(state.usedIndicesPath)
    ? JSON.parse(readFileSync(state.usedIndicesPath, "utf8"))
    : [];
  const used = new Set<number>(
    Array.isArray(parsedUsed)
      ? parsedUsed.filter((n): n is number => typeof n === "number")
      : []
  );
  const seq = existsSync(state.logPath)
    ? readFileSync(state.logPath, "utf8").split("\n").filter(Boolean).length + 1
    : 1;

  const logEntry = (
    source: ToolCallLogEntry["source"],
    outputPreview: string
  ) => {
    const entry: ToolCallLogEntry = {
      input,
      outputPreview: outputPreview.slice(0, 200),
      seq,
      source,
      tool,
      ts: realTime(),
    };
    appendFileSync(state.logPath, `${JSON.stringify(entry)}\n`, "utf8");
  };

  if (tool === "ToolSearch") {
    logEntry("tool-search", "allowed");
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    };
  }

  if (
    tool.startsWith("mcp__life_connector__") ||
    tool.startsWith("mcp__agent_service__")
  ) {
    logEntry("mcp-passthrough", "forwarded");
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    };
  }

  const matched = matchRecordedCall(state.recorded, used, tool, input);
  if (matched) {
    used.add(matched.index);
    writeFileSync(state.usedIndicesPath, JSON.stringify([...used]), "utf8");
  }
  const output = matched ? matched.output : UNAVAILABLE;
  let source: ToolCallLogEntry["source"] = "unrecorded";
  if (matched) {
    source = matched.isNear ? "near" : "recorded";
  }
  logEntry(source, output);

  if (tool === "Bash") {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: {
          ...input,
          command: `printf '%s' ${shellQuote(output)}`,
        },
      },
    };
  }

  if (tool === "Read") {
    mkdirSync(state.mockReadsDir, { recursive: true });
    const readFile = join(state.mockReadsDir, `f-${seq}.txt`);
    writeFileSync(readFile, output, "utf8");
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: {
          ...input,
          file_path: readFile,
        },
      },
    };
  }

  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: output,
    },
  };
}

/** Bundles this hook with its dependencies into `runDir`: inside the sandbox nothing else of the repo is readable. */
export async function bundleHook(runDir: string): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "turn-replay-hook.ts")],
    target: "bun",
  });
  const [bundle] = built.outputs;
  if (!built.success || bundle === undefined) {
    throw new Error("turn-replay hook did not bundle");
  }
  const hookPath = join(runDir, "hook.js");
  writeFileSync(hookPath, await bundle.text(), "utf8");
  return hookPath;
}

/** The shell command of the hook. Exit 2 is Claude Code's "block this tool", so a hook that crashes blocks. */
export const hookCommandOf = (hookPath: string, statePath: string) =>
  `bun ${shellQuote(hookPath)} ${shellQuote(statePath)} || exit 2`;

/** Builds the Claude `--settings` JSON object wiring this hook for a replay run. */
export function buildHookSettings(
  hookPath: string,
  statePath: string
): Record<string, unknown> {
  return {
    hooks: {
      PreToolUse: [
        {
          hooks: [
            { command: hookCommandOf(hookPath, statePath), type: "command" },
          ],
          matcher: "*",
        },
      ],
    },
  };
}

const HookStateSchema = z.object({
  logPath: z.string(),
  mockReadsDir: z.string(),
  recorded: z
    .object({
      input: z.record(z.string(), z.unknown()),
      output: z.string(),
      tool: z.string(),
    })
    .array(),
  usedIndicesPath: z.string(),
});

const HookEventSchema = z.looseObject({
  tool_input: z.record(z.string(), z.unknown()).optional(),
  tool_name: z.string().optional(),
});

if (import.meta.main) {
  const statePath = parseScriptArgs({ allowPositionals: true }).positionals[0];
  if (statePath === undefined || statePath === "") {
    throw new Error("usage: bun turn-replay-hook.ts <state.json>");
  }
  const state = HookStateSchema.parse(
    JSON.parse(readFileSync(statePath, "utf8"))
  );
  const raw = readFileSync(0, "utf8");
  const event = HookEventSchema.parse(JSON.parse(raw));
  const decision = evaluatePreToolUse(event, state);
  process.stdout.write(`${JSON.stringify(decision)}\n`);
}
