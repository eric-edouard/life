import { sliceWellFormedOf } from "./clip-words";
// A pi session file's exchanges (`piExchangesOf`), read by code for Rakazo's replay logs (`scripts/evals/replay-log.ts`);
// `changesOf` reads a tool call for the send guard.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isTextBlock = (value: unknown): value is { text: string } =>
  isRecord(value) && typeof value.text === "string";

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

/** An exchange's text past this is cut. */
const EXCHANGE_MAX = 600;

const cut = (s: string) =>
  s.length > EXCHANGE_MAX ? `${sliceWellFormedOf(s, EXCHANGE_MAX)}…` : s;

const parsed = (line: string): Record<string, unknown> | undefined => {
  try {
    const raw: unknown = JSON.parse(line);
    return isRecord(raw) ? raw : undefined;
  } catch {
    return undefined; // a torn last line
  }
};

const argsOf = (args: unknown) =>
  typeof args === "string" ? args : JSON.stringify(args ?? {});

/** Tool names that change files or run a command; any other tool is neither. */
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
  const a = isRecord(args) ? args : {};
  const at = (k: string) => a[k];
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
  return Array.isArray(content) && content.every(isTextBlock)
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

/** A command's exit status as pi writes it: `Command exited with code N`. */
const EXIT = /^Command exited with code (-?\d+)\b/m;
/** A failing test's path in a runner's output: a `FAIL <path>` line, or a test file's path (Cindy's `extractFailedPathHints`). */
const FAILING = /\bFAIL\s+([^\s"']+)|([^\s"']+\.(?:test|spec)\.\w+)/;
const FAILING_MAX = 3;

/** What a command's result says of it: `ok` on the runtime's clean flag, else `exit N` from its status line, else `failed` on its error flag; when it failed, the first test paths its output names. */
function outcomeOf(r: ToolResult): Pick<Exchange, "failing" | "outcome"> {
  // A runtime's clean flag is its word: its output, whatever it prints, is never read for a failure.
  if (r.isError === false) {
    return { outcome: "ok" };
  }
  const exit = EXIT.exec(r.text);
  const code = exit?.[1];
  const outcome =
    code === undefined
      ? r.isError === true
        ? "failed"
        : undefined
      : `exit ${code}`;
  if (outcome === undefined) {
    return {};
  }
  const failing =
    outcome === "ok" || outcome === "exit 0"
      ? []
      : [
          ...new Set(
            r.text.split("\n").flatMap((l) => {
              const m = FAILING.exec(l);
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
    const r =
      typeof id === "string" &&
      id !== "" &&
      typeof e.command === "string" &&
      e.command !== ""
        ? results.get(id)
        : undefined;
    return [r ? { ...e, ...outcomeOf(r) } : e];
  });
}

/** One exchange, none when it holds no words. */
const one = (at: unknown, kind: Exchange["kind"], text: string): Exchange[] =>
  typeof at === "string" && text.trim()
    ? [{ at, kind, text: cut(text.trim()) }]
    : [];

/** The text and tool calls of a message's `content` (a string, or blocks of `text` and pi's `toolCall`). */
function blocksOf(at: unknown, isAgent: boolean, content: unknown): Parsed[] {
  if (typeof content === "string") {
    return one(at, isAgent ? "said" : "told", content);
  }
  if (!Array.isArray(content)) {
    return [];
  }
  return content.flatMap((b: unknown): Parsed[] => {
    if (!isRecord(b)) {
      return [];
    }
    if (b.type === "text") {
      return one(
        at,
        isAgent ? "said" : "told",
        typeof b.text === "string" ? b.text : ""
      );
    }
    if (b.type === "toolCall") {
      return didOf(
        at,
        typeof b.name === "string" ? b.name : undefined,
        b.arguments ?? b.input,
        b.id
      );
    }
    return [];
  });
}

/** pi's session lines: its `message` entries of role `user` and `assistant` (tool results carry no words, only a command's outcome). */
export const piExchangesOf = (lines: string[]) =>
  withOutcomes(
    lines.flatMap((l): Parsed[] => {
      const e = parsed(l);
      const m = isRecord(e?.message) ? e.message : undefined;
      if (e?.type === "message" && m?.role === "toolResult") {
        return resultOf(
          m.toolCallId,
          m.content,
          typeof m.isError === "boolean" ? m.isError : false
        );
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
