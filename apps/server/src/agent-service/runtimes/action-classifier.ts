import { changesOf } from "../../core/session-exchanges";
import type { GuardedCall } from "./tool-guard";
import { AGENT_TOOL_PREFIX, CONNECTOR_TOOL } from "./tool-results";

// Shell and tool action-log classification: turns a completed tool call into a short, argument-free record of what it
// touched (`core/agent-acts.ts`). Kept separate from security refusals (`tool-guard.ts`).

/** Programs that only read: a shell call running nothing else is no act. */
const READ_PROGRAMS = new Set([
  "[",
  "cat",
  "cd",
  "date",
  "diff",
  "echo",
  "file",
  "git diff",
  "git log",
  "git show",
  "git status",
  "grep",
  "head",
  "jq",
  "ls",
  "printf",
  "pwd",
  "rg",
  "sleep",
  "sort",
  "stat",
  "tail",
  "test",
  "tree",
  "true",
  "wc",
  "which",
]);
/** A subcommand (`push` of `git push`): a short lowercase word, never a path, a flag, or a value with digits. */
const SUBCOMMAND = /^[a-z][a-z-]{0,19}$/;
const PROGRAM = /^[\w.+-]+$/;
const SETS_ENV = /^\w+=/;
/** What separates the commands of one shell line; the `&` of a redirection (`2>&1`, `&>`) separates none. */
const COMMANDS = /&&|\|\||[;|\n()`]|(?<!>)&(?!>)/;
const SPACES = /\s+/;
/** A write to a file by redirection (`>`, `>>`), never an fd duplication (`2>&1`) or `/dev/null`; quoted text is one word, never shell. */
const FILE_REDIRECT = /(^|[^<>\d-])\d*>>?\s*(?!&|\/dev\/null\b)[^\s|;&]/;
const QUOTED = /'[^']*'|"[^"]*"/g;
/** How a redirection's write is named in the action log: never its path. */
const REDIRECT_WRITE = "> file";
const SHELL_TOOLS = new Set(["Bash", "bash"]);
/** An outside tool that only reads, by its name's start. */
const READ_TOOL =
  /^(read|get|list|search|find|fetch|query|describe|show|view)/i;

/** The programs `command` runs, each with its subcommand (`git push`), the read-only ones left out, and `> file` when it writes a file by redirection; never an argument. */
export function programsOf(command: string) {
  const programs = command.split(COMMANDS).flatMap((part) => {
    const words = part.trim().split(SPACES);
    const at = words.findIndex((w) => !SETS_ENV.test(w));
    const program = words[at]?.split("/").at(-1) ?? "";
    if (at === -1 || !PROGRAM.test(program)) {
      return [];
    }
    const sub = words[at + 1] ?? "";
    const run = SUBCOMMAND.test(sub) ? `${program} ${sub}` : program;
    return READ_PROGRAMS.has(run) || READ_PROGRAMS.has(program) ? [] : [run];
  });
  if (FILE_REDIRECT.test(command.replace(QUOTED, "q"))) {
    programs.push(REDIRECT_WRITE);
  }
  return [...new Set(programs)];
}

/**
 * What a call that ran did beyond reading (`core/agent-acts.ts`): a shell's programs, the files a writer changed, an
 * outside tool's name; none for a read, the agent tool server's or the connector's. Never a command's arguments or a tool's input.
 */
export function agentActOf(
  c: GuardedCall
): { target: string; tool: string } | undefined {
  const tool = c.tool_name;
  if (tool.startsWith(AGENT_TOOL_PREFIX) || tool.startsWith(CONNECTOR_TOOL)) {
    return undefined;
  }
  const input = (c.tool_input ?? {}) as { command?: unknown };
  if (tool.toLowerCase() === "powershell") {
    // A cmdlet's next word can be private data, not a subcommand. Record only its name.
    const name =
      typeof input.command === "string"
        ? /^\s*([a-z]+-[a-z]+)(?=\s|$)/i.exec(input.command)?.[1]
        : undefined;
    return { target: name ?? "", tool };
  }
  if (SHELL_TOOLS.has(tool)) {
    const programs =
      typeof input.command === "string" ? programsOf(input.command) : [];
    return programs.length > 0
      ? { target: programs.join(", "), tool }
      : undefined;
  }
  // Codex's `apply_patch` hands its patch as `command` (its hook's shape, which T3 passes as is).
  const { files } = changesOf(
    tool,
    tool === "apply_patch" ? input.command : c.tool_input
  );
  if (files) {
    return { target: files.join(", "), tool };
  }
  if (
    tool.startsWith("mcp__") &&
    !READ_TOOL.test(tool.split("__").at(-1) ?? "")
  ) {
    return { target: "", tool };
  }
  return undefined;
}
