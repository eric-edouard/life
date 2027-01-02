import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

// PreToolUse hook for turn replays (`scripts/evals/replay-turns.ts`):
// - Shell (`Bash`): swaps `updatedInput.command` to `printf '%s' <quoted>` of the recorded output
//   or "not recorded in this replay" so no real shell command ever runs.
// - File read (`Read`): writes the recorded output (or "not recorded in this replay") into
//   `<runDir>/mock-reads/<seq>.txt` and swaps `updatedInput.file_path` to that file.
// - `ToolSearch`: allowed so Claude can load deferred schemas from the replay MCP server.
// - `mcp__life__*`: allowed so calls reach the local replay MCP server (which enforces the
//   recorded -> copy-read -> write-intent -> unrecorded order).
// - Every other tool: denied with the recorded output or "not recorded in this replay".
// Every call is appended to `<runDir>/tool-calls.jsonl`.

export const NOT_RECORDED = "not recorded in this replay";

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
  source: "mcp-passthrough" | "recorded" | "tool-search" | "unrecorded";
  tool: string;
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

/** Finds the next unused recorded call matching `(tool, input)` (exact match first, then primary key for Bash/Read). */
export function matchRecordedCall(
  recorded: readonly RecordedToolCall[],
  used: Set<number>,
  tool: string,
  input: Record<string, unknown>
): { index: number; output: string } | undefined {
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
  return undefined;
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
    logEntry("mcp-passthrough", "forwarded to replay MCP");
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
  const output = matched ? matched.output : NOT_RECORDED;
  const source: ToolCallLogEntry["source"] = matched
    ? "recorded"
    : "unrecorded";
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
    const mockFile = join(state.mockReadsDir, `read-${seq}.txt`);
    writeFileSync(mockFile, output, "utf8");
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: {
          ...input,
          file_path: mockFile,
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

/** Builds the Claude `--settings` JSON object wiring this hook for a replay run. */
export function buildHookSettings(statePath: string): Record<string, unknown> {
  const hookScript = join(import.meta.dir, "turn-replay-hook.ts");
  return {
    hooks: {
      PreToolUse: [
        {
          hooks: [
            {
              command: `bun ${shellQuote(hookScript)} ${shellQuote(statePath)}`,
              type: "command",
            },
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
  const statePath = process.argv[2];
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
