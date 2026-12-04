// A session's exchanges as its runtime's own file holds them (Claude's transcript, Codex's rollout, pi's session file),
// read by code for a move's delta (`moveDeltaOf`, `desk/agent-moves.ts`; after Cindy's delta handoff): what the session was told, what
// its model said and each tool it called, with when. No model reads or summarizes them here.

/** One exchange of a session: `told` (a message it was sent), `said` (its model's words), `did` (a tool call: its name and arguments). */
export interface Exchange {
  at: string;
  kind: "did" | "said" | "told";
  text: string;
}

/** An exchange's text past this is cut: one long paste or file write never fills the delta. */
const EXCHANGE_MAX = 600;

const cut = (s: string) =>
  s.length > EXCHANGE_MAX ? `${s.slice(0, EXCHANGE_MAX)}…` : s;

const parsed = (line: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined; // a torn last line
  }
};

const argsOf = (args: unknown) =>
  typeof args === "string" ? args : JSON.stringify(args ?? {});

/** One exchange, none when it holds no words. */
const one = (at: unknown, kind: Exchange["kind"], text: string): Exchange[] =>
  typeof at === "string" && text.trim()
    ? [{ at, kind, text: cut(text.trim()) }]
    : [];

interface Block {
  arguments?: unknown;
  input?: unknown;
  name?: string;
  text?: string;
  type: string;
}

/** The text and tool calls of a message's `content` (a string, or blocks of `text`, Claude's `tool_use`, pi's `toolCall`). */
function blocksOf(at: unknown, isAgent: boolean, content: unknown) {
  if (typeof content === "string") {
    return one(at, isAgent ? "said" : "told", content);
  }
  if (!Array.isArray(content)) {
    return [];
  }
  return (content as Block[]).flatMap((b) => {
    if (b.type === "text") {
      return one(at, isAgent ? "said" : "told", b.text ?? "");
    }
    if (b.type === "tool_use" || b.type === "toolCall") {
      return one(at, "did", `${b.name} ${argsOf(b.input ?? b.arguments)}`);
    }
    return [];
  });
}

/** Claude's transcript lines: its top-level `user` and `assistant` messages (a sidechain's skipped; tool results carry no words). */
export const claudeExchangesOf = (lines: string[]) =>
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
  });

/** What Codex adds to a thread as a user message that no one told it (its environment, his instructions). */
const CODEX_CONTEXT = /^<(environment_context|user_instructions|permissions)/;

/** Codex's rollout lines: its `response_item` messages (the developer's skipped) and tool calls. */
export const codexExchangesOf = (lines: string[]) =>
  lines.flatMap((l) => {
    const e = parsed(l);
    const p = e?.payload as
      | (Block & { content?: Block[]; role?: string })
      | undefined;
    if (!(e?.type === "response_item" && p)) {
      return [];
    }
    if (p.type === "function_call" || p.type === "custom_tool_call") {
      return one(
        e.timestamp,
        "did",
        `${p.name} ${argsOf(p.arguments ?? p.input)}`
      );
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
  });

/** pi's session lines: its `message` entries of role `user` and `assistant` (tool results carry no words). */
export const piExchangesOf = (lines: string[]) =>
  lines.flatMap((l) => {
    const e = parsed(l);
    const m = e?.message as { content?: unknown; role?: string } | undefined;
    if (
      !(
        e?.type === "message" &&
        (m?.role === "user" || m?.role === "assistant")
      )
    ) {
      return [];
    }
    return blocksOf(e.timestamp, m.role === "assistant", m.content);
  });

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
