import { join } from "node:path";
import { LIFE_STATE_DIR } from "../../core/paths";
import { resultTextOf } from "./tool-results";

// Claude's outside results (the shell, the web, MCP servers, a read of a kept result) as `claude-sdk-runtime.ts`'s
// `PostToolUse` hook rewrites them, in each tool's own shape.

/** Where Claude's long outside results are kept (`tool-results.ts`), a day each. */
export const CLAUDE_RESULTS = join(LIFE_STATE_DIR, "desk", "claude-results");

/** The tools whose output `resultHookOf` rewrites: the shell, the web, MCP servers, and `Read` (of a kept result only). */
export const OUTSIDE_MATCHER = "Bash|WebFetch|WebSearch|Read|mcp__.*";

/** A WebSearch result as Claude gives it: summaries, and each search's titles and links. */
type SearchResult = string | { content?: { title?: string; url?: string }[] };

/**
 * `output` of Claude's `tool` with its text rewritten, in the tool's own shape (Claude ignores any other, the spike of
 * 3 Dec 2026), or none when `rewrite` leaves it as it is.
 */
export function claudeOutputOf(
  tool: string,
  output: unknown,
  rewrite: (text: string, path?: string) => string | undefined
): unknown {
  if (tool === "Bash") {
    const o = output as { isImage?: boolean; stderr?: string; stdout?: string };
    const text =
      !o.isImage && rewrite([o.stdout, o.stderr].filter(Boolean).join("\n"));
    return text ? { ...o, stderr: "", stdout: text } : undefined;
  }
  if (tool === "Read") {
    const o = output as { file?: { content?: string; filePath?: string } };
    const text =
      o.file?.content !== undefined && rewrite(o.file.content, o.file.filePath);
    return text ? { ...o, file: { ...o.file, content: text } } : undefined;
  }
  if (tool === "WebFetch") {
    const o = output as { result?: string };
    const text = rewrite(o.result ?? "");
    return text ? { ...o, result: text } : undefined;
  }
  if (tool === "WebSearch") {
    const o = output as { results?: SearchResult[] };
    const text = rewrite(
      (o.results ?? [])
        .map((r) =>
          typeof r === "string"
            ? r
            : (r.content ?? []).map((c) => `${c.title} ${c.url}`).join("\n")
        )
        .join("\n\n")
    );
    return text ? { ...o, results: [text] } : undefined;
  }
  if (Array.isArray(output)) {
    const parts = output as { text?: string; type: string }[];
    const text = rewrite(
      parts
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("\n")
    );
    return text
      ? [{ text, type: "text" }, ...parts.filter((p) => p.type !== "text")]
      : undefined;
  }
}

/** What `resultHookOf` reads of Claude's hook input (the SDK's `PostToolUseHookInput`; this file stays off the SDK, `MODEL_SPAWN`). */
interface ResultHeard {
  hook_event_name: string;
  tool_name?: string;
  tool_response?: unknown;
  tool_use_id?: string;
}

/**
 * The `PostToolUse` hook passing outside results through `tool-results.ts`: data with its notice, a long one (past its
 * share of the running model's window, `windowOf`, in tokens) kept in `dir`.
 */
export function resultHookOf(
  dir: string,
  windowOf: () => Promise<number | undefined> = async () => undefined
) {
  return async (input: ResultHeard) => {
    const tool = input.tool_name ?? "";
    const window =
      input.hook_event_name === "PostToolUse" ? await windowOf() : undefined;
    const output =
      input.hook_event_name === "PostToolUse"
        ? claudeOutputOf(tool, input.tool_response, (text, path) =>
            resultTextOf(
              {
                ...(path === undefined ? {} : { path }),
                text,
                toolCallId: input.tool_use_id ?? "",
                toolName: tool,
              },
              dir,
              window
            )
          )
        : undefined;
    return output === undefined
      ? {}
      : {
          hookSpecificOutput: {
            hookEventName: "PostToolUse" as const,
            updatedToolOutput: output,
          },
        };
  };
}
