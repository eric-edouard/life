import { sliceWellFormedOf } from "./clip-words";
// A session's exchanges as its runtime's own file holds them (Claude's transcript, Codex's rollout, pi's session file),
// read by code for a move's delta (`moveDeltaOf`, `agent-service/moves/moved-lines.ts`; after Cindy's delta handoff): what the session was told, what
// its model said and each tool it called, with when. No model reads or summarizes them here.

/**
 * One exchange of a session: `told` (a message it was sent), `said` (its model's words), `did` (a tool call: its name
 * and arguments, with the `files` it changed and the `command` it ran, when it did; a command's `outcome` from its
 * result, `exit N`, `failed` or `ok`, and the test paths its failing output names, `failing`).
 */
export interface Exchange {
  at: string;
  command?: string;
  failing?: string[];
  files?: string[];
  kind: "did" | "said" | "told";
  outcome?: string;
  text: string;
}

/** A tool call's result as a runtime wrote it, read only for its command's outcome (`withOutcomes`). */
interface ToolResult {
  id: string;
  isError?: boolean;
  kind: "result";
  text: string;
}

/** A parsed line: an exchange (a `did` keeping its call's `id` until its result is matched) or a tool result. */
type Parsed = (Exchange & { id?: string }) | ToolResult;

/** An exchange's text past this is cut: one long paste or file write never fills the delta. */
const EXCHANGE_MAX = 600;

const cut = (s: string) =>
  s.length > EXCHANGE_MAX ? `${sliceWellFormedOf(s, EXCHANGE_MAX)}…` : s;

const parsed = (line: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined; // a torn last line
  }
};

const argsOf = (args: unknown) =>
  typeof args === "string" ? args : JSON.stringify(args ?? {});

/** Each runtime's own tools that change files or run a command (Claude's, Codex's, pi's); any other tool is neither. */
const TOOL_KINDS: Record<string, "changes_files" | "runs_command"> = {
  apply_patch: "changes_files",
  Bash: "runs_command",
  bash: "runs_command",
  Edit: "changes_files",
  edit: "changes_files",
  exec_command: "runs_command",
  local_shell_call: "runs_command",
  MultiEdit: "changes_files",
  NotebookEdit: "changes_files",
  shell: "runs_command",
  Write: "changes_files",
  write: "changes_files",
};
/** The files Codex's `apply_patch` text names. */
const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;

/** What tool call `name` changed and ran, read from its arguments' shape (`file_path`, `path`, `notebook_path`; a patch's text; `command` or `cmd`, a string or an argv). */
export function changesOf(
  name: string,
  args: unknown
): Pick<Exchange, "command" | "files"> {
  const a = (typeof args === "object" && args) || {};
  const at = (k: string) => (a as Record<string, unknown>)[k];
  const patch = typeof args === "string" ? args : at("input");
  const kind = Object.hasOwn(TOOL_KINDS, name) ? TOOL_KINDS[name] : undefined;
  const files =
    kind === "changes_files"
      ? [
          ...["file_path", "path", "notebook_path"].map(at),
          ...(typeof patch === "string"
            ? [...patch.matchAll(PATCH_FILE)].map((m) => m[1])
            : []),
        ].filter((f): f is string => typeof f === "string" && f.length > 0)
      : [];
  const run =
    kind === "runs_command" ? (at("command") ?? at("cmd")) : undefined;
  const command = Array.isArray(run) ? run.join(" ") : run;
  return {
    ...(files.length ? { files } : {}),
    ...(typeof command === "string" && command.trim()
      ? { command: cut(command.trim()) }
      : {}),
  };
}

/** A tool call's exchange: its name and arguments as text, with what it changed and ran (`changesOf`) and its call `id`; `args` as the runtime wrote them (an object, or JSON or a patch's text). */
const didOf = (
  at: unknown,
  name: string | undefined,
  args: unknown,
  id: unknown
): (Exchange & { id?: string })[] => {
  const parsedArgs = typeof args === "string" ? (parsed(args) ?? args) : args;
  return one(at, "did", `${name} ${argsOf(args)}`).map((e) => ({
    ...e,
    ...changesOf(name ?? "", parsedArgs),
    ...(typeof id === "string" ? { id } : {}),
  }));
};

/** A tool result's content as text: a string, text blocks joined, anything else as JSON. */
function resultTextOf(content: unknown) {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content) &&
    content.every((c) => typeof c?.text === "string")
    ? content.map((c) => c.text).join("\n")
    : JSON.stringify(content ?? "");
}

/** A tool result of call `id` (`isError`: the runtime's error flag, when it writes one). */
const resultOf = (
  id: unknown,
  content: unknown,
  isError?: boolean
): Parsed[] =>
  typeof id === "string"
    ? [
        {
          id,
          kind: "result",
          text: resultTextOf(content),
          ...(isError === undefined ? {} : { isError }),
        },
      ]
    : [];

/** A command's exit status as each runtime writes it: Claude's `Exit code N`, Codex's `Process exited with code N` (or its old shell's JSON `exit_code`), pi's `Command exited with code N`. */
const EXIT =
  /^(?:Exit code|Process exited with code|Command exited with code) (-?\d+)\b|"exit_code"\s*:\s*(-?\d+)/m;
/** A failing test's path in a runner's output: a `FAIL <path>` line, or a test file's path (Cindy's `extractFailedPathHints`). */
const FAILING = /\bFAIL\s+([^\s"']+)|([^\s"']+\.(?:test|spec)\.\w+)/;
const FAILING_MAX = 3;

/** What a command's result says of it: `ok` on the runtime's clean flag, else `exit N` from its status line, else `failed` on its error flag; when it failed, the first test paths its output names. */
function outcomeOf(r: ToolResult): Pick<Exchange, "failing" | "outcome"> {
  // A runtime's clean flag is its word: its output, whatever it prints, is never read for a failure.
  if (r.isError === false) {
    return { outcome: "ok" };
  }
  const exit = r.text.match(EXIT);
  const code = exit?.[1] ?? exit?.[2];
  const outcome =
    code === undefined ? r.isError === true && "failed" : `exit ${code}`;
  if (!outcome) {
    return {};
  }
  const failing =
    outcome === "ok" || outcome === "exit 0"
      ? []
      : [
          ...new Set(
            r.text.split("\n").flatMap((l) => {
              const m = l.match(FAILING);
              return m ? [m[1] ?? m[2] ?? ""] : [];
            })
          ),
        ].slice(0, FAILING_MAX);
  return { outcome, ...(failing.length ? { failing } : {}) };
}

/** A session's parsed lines as exchanges: each command call given its result's outcome (`outcomeOf`), the results and call ids dropped. Pure. */
function withOutcomes(items: readonly Parsed[]): Exchange[] {
  const results = new Map(
    items.flatMap((i) => (i.kind === "result" ? [[i.id, i] as const] : []))
  );
  return items.flatMap((i) => {
    if (i.kind === "result") {
      return [];
    }
    const { id, ...e } = i;
    const r = id && e.command ? results.get(id) : undefined;
    return [r ? { ...e, ...outcomeOf(r) } : e];
  });
}

/** One exchange, none when it holds no words. */
const one = (at: unknown, kind: Exchange["kind"], text: string): Exchange[] =>
  typeof at === "string" && text.trim()
    ? [{ at, kind, text: cut(text.trim()) }]
    : [];

interface Block {
  arguments?: unknown;
  content?: unknown;
  id?: string;
  input?: unknown;
  is_error?: boolean;
  name?: string;
  text?: string;
  tool_use_id?: string;
  type: string;
}

/** The text, tool calls and tool results of a message's `content` (a string, or blocks of `text`, Claude's `tool_use` and `tool_result`, pi's `toolCall`). */
function blocksOf(at: unknown, isAgent: boolean, content: unknown): Parsed[] {
  if (typeof content === "string") {
    return one(at, isAgent ? "said" : "told", content);
  }
  if (!Array.isArray(content)) {
    return [];
  }
  return (content as Block[]).flatMap((b): Parsed[] => {
    if (b.type === "text") {
      return one(at, isAgent ? "said" : "told", b.text ?? "");
    }
    if (b.type === "tool_use" || b.type === "toolCall") {
      return didOf(at, b.name, b.input ?? b.arguments, b.id);
    }
    if (b.type === "tool_result") {
      return resultOf(b.tool_use_id, b.content, b.is_error ?? false);
    }
    return [];
  });
}

/** Claude's transcript lines: its top-level `user` and `assistant` messages (a sidechain's skipped; tool results carry no words, only a command's outcome). */
export const claudeExchangesOf = (lines: string[]) =>
  withOutcomes(
    lines.flatMap((l) => {
      const e = parsed(l);
      if (
        !(e && (e.type === "user" || e.type === "assistant")) ||
        e.isSidechain
      ) {
        return [];
      }
      const m = e.message as { content?: unknown } | undefined;
      return blocksOf(e.timestamp, e.type === "assistant", m?.content);
    })
  );

/** What Codex adds to a thread as a user message that no one told it (its environment, his instructions). */
const CODEX_CONTEXT = /^<(environment_context|user_instructions|permissions)/;

/** A Codex rollout item. */
type CodexItem = Omit<Block, "content"> & {
  action?: unknown;
  call_id?: string;
  content?: Block[];
  output?: unknown;
  role?: string;
};

const ESCAPED: Record<string, string> = { n: "\n", r: "\r", t: "\t" };

/** The JavaScript string literal opening at `src[i]` (`"`, `'` or a backquote; a template's `${…}` kept as written): its value and closing index. */
function literalAt(src: string, i: number) {
  const quote = src[i];
  if (!(quote === '"' || quote === "'" || quote === "`")) {
    return;
  }
  let value = "";
  let j = i + 1;
  while (j < src.length && src[j] !== quote) {
    const isEscape = src[j] === "\\";
    const c = src[isEscape ? j + 1 : j] ?? "";
    value += isEscape ? (ESCAPED[c] ?? c) : c;
    j += isEscape ? 2 : 1;
  }
  return j < src.length ? { end: j, value } : undefined;
}

/** A JavaScript comment at the start: a line comment to its end, or a block comment to its close. */
const COMMENT = /^(?:\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))/;
const COMMENT_OPEN = /^\/[/*]/;

/** `src` with every comment and string literal's contents blanked, same length: what is left is code. */
function codeOnlyOf(src: string) {
  let code = "";
  while (code.length < src.length) {
    const i = code.length;
    const rest = src.slice(i);
    const comment = COMMENT_OPEN.test(rest)
      ? COMMENT.exec(rest)?.[0]
      : undefined;
    const quoted = comment ? undefined : literalAt(src, i);
    if (comment) {
      code += " ".repeat(comment.length);
    } else if (quoted) {
      code += `${src[i]}${" ".repeat(quoted.end - i - 1)}${src[quoted.end]}`;
    } else {
      code += src[i];
    }
  }
  return code;
}

/** The index of the `)` closing the parenthesis open just before `from` in `code` (string literals blanked). */
function closingOf(code: string, from: number) {
  let depth = 1;
  let i = from;
  while (i < code.length) {
    depth += Number(code[i] === "(") - Number(code[i] === ")");
    if (depth === 0) {
      return i;
    }
    i += 1;
  }
  return i;
}

/** A key of an object literal followed by a string literal (`cmd:"…"`, `'path': '…'`), matched on code (`codeOnlyOf`): a quoted key's name is blanked there, read from the source at the same span. */
const LITERAL_KEY = /(\w+|["'][^"'\n]*["'])\s*:\s*(?=["'`])/g;
/** A tool call in code mode's script: `tools.<name>(`. */
const TOOL_CALL = /(?<![\w.$])tools\.(\w+)\s*\(/g;

/** A call's arguments as `changesOf` reads them, from its `source` and the same span of `code` (`codeOnlyOf`): a first string argument (a patch's text), else each key given a string literal (its first). */
function literalArgsOf(source: string, code: string) {
  const first = literalAt(source, code.search(NOT_SPACE));
  if (first) {
    return first.value;
  }
  const args: Record<string, string> = {};
  for (const k of code.matchAll(LITERAL_KEY)) {
    const at = k.index ?? 0;
    const key = source.slice(at, at + (k[1] ?? "").length).replace(QUOTES, "");
    const v = literalAt(source, at + k[0].length);
    if (key && v && !Object.hasOwn(args, key)) {
      args[key] = v.value;
    }
  }
  return args;
}
const NOT_SPACE = /\S/;
const QUOTES = /["']/g;

/**
 * The tool calls a Codex code mode script makes (0.173: one `exec` call, its input JavaScript calling
 * `tools.<name>(…)`), read from its source with comments and string literals blanked, so a command's text never reads
 * as a call: each one's name, its arguments' source, and those arguments as `changesOf` reads them (`literalArgsOf`).
 */
function scriptCallsOf(script: string) {
  const code = codeOnlyOf(script);
  return [...code.matchAll(TOOL_CALL)].map((m) => {
    const from = (m.index ?? 0) + m[0].length;
    const to = closingOf(code, from);
    return {
      args: literalArgsOf(script.slice(from, to), code.slice(from, to)),
      name: m[1] ?? "",
      source: script.slice(from, to).trim(),
    };
  });
}

/** A code mode `exec`'s exchanges: one per tool call its script makes (`scriptCallsOf`), the call id kept only by a lone command (its output can't say whose outcome it holds); the script whole when it calls none. */
function codeModeOf(at: unknown, script: string, id: unknown): Parsed[] {
  const calls = scriptCallsOf(script);
  if (!calls.length) {
    return didOf(at, "exec", script, id);
  }
  const dids = calls.flatMap((c) =>
    didOf(at, c.name, c.args, undefined).map((d) => ({
      ...d,
      text: cut(`${c.name} ${c.source}`),
    }))
  );
  const commands = dids.filter((d) => d.command);
  return commands.length === 1 && typeof id === "string"
    ? dids.map((d) => (d === commands[0] ? { ...d, id } : d))
    : dids;
}

/** A Codex tool item: a call (`local_shell_call`'s command its `action`'s; code mode's `exec` read by `codeModeOf`) or its output (code mode's `Script failed` its error flag); none for anything else. */
function codexToolOf(at: unknown, p: CodexItem): Parsed[] | undefined {
  if (p.type === "custom_tool_call" && p.name === "exec") {
    return codeModeOf(
      at,
      typeof p.input === "string" ? p.input : "",
      p.call_id
    );
  }
  if (p.type === "function_call" || p.type === "custom_tool_call") {
    return didOf(at, p.name, p.arguments ?? p.input, p.call_id);
  }
  if (p.type === "local_shell_call") {
    return didOf(at, p.type, p.action, p.call_id);
  }
  if (p.type === "function_call_output") {
    return resultOf(p.call_id, p.output);
  }
  if (p.type === "custom_tool_call_output") {
    const failed = resultTextOf(p.output).startsWith("Script failed");
    return resultOf(p.call_id, p.output, failed || undefined);
  }
  return undefined;
}

/** Codex's rollout lines: its `response_item` messages (the developer's skipped), tool calls and their outputs (`codexToolOf`). */
export const codexExchangesOf = (lines: string[]) =>
  withOutcomes(
    lines.flatMap((l): Parsed[] => {
      const e = parsed(l);
      const p = e?.payload as CodexItem | undefined;
      if (!(e?.type === "response_item" && p)) {
        return [];
      }
      const tool = codexToolOf(e.timestamp, p);
      if (tool) {
        return tool;
      }
      if (
        !(p.type === "message" && (p.role === "user" || p.role === "assistant"))
      ) {
        return [];
      }
      const text = (p.content ?? []).map((c) => c.text ?? "").join("\n");
      return CODEX_CONTEXT.test(text.trim())
        ? []
        : one(e.timestamp, p.role === "assistant" ? "said" : "told", text);
    })
  );

/** pi's session lines: its `message` entries of role `user` and `assistant` (tool results carry no words, only a command's outcome). */
export const piExchangesOf = (lines: string[]) =>
  withOutcomes(
    lines.flatMap((l): Parsed[] => {
      const e = parsed(l);
      const m = e?.message as
        | {
            content?: unknown;
            isError?: boolean;
            role?: string;
            toolCallId?: string;
          }
        | undefined;
      if (e?.type === "message" && m?.role === "toolResult") {
        return resultOf(m.toolCallId, m.content, m.isError ?? false);
      }
      if (
        !(
          e?.type === "message" &&
          (m?.role === "user" || m?.role === "assistant")
        )
      ) {
        return [];
      }
      return blocksOf(e.timestamp, m.role === "assistant", m.content);
    })
  );

/** One turn of a session: each tool it called (its `did` text: name, then arguments) and its last words. */
export interface SessionTurn {
  calls: string[];
  said: string;
}

/** A session's turns: its exchanges cut at each message it was told (`told`), so each call keeps its own turn's last words. Pure. */
export const turnsOf = (exchanges: readonly Exchange[]) =>
  exchanges.reduce<SessionTurn[]>((turns, e) => {
    const turn =
      e.kind === "told" || turns.length === 0
        ? turns[turns.push({ calls: [], said: "" }) - 1]
        : turns.at(-1);
    if (turn && e.kind === "did") {
      turn.calls.push(e.text);
    }
    if (turn && e.kind === "said") {
      turn.said = e.text;
    }
    return turns;
  }, []);
