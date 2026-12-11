import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { BoundedCache } from "../../../core/cached";
import type { FileCursor } from "../../../core/jsonl";
import { readLogSince } from "../../../core/jsonl";
import { log } from "../../../core/log";
import type { Agent, CallUsage, RunEnd, Update, Usage } from "../contract";
import { invalidCallsOf } from "../invalid-calls";
import type { providerPause } from "../provider-pause";
import { isProviderFailure } from "../provider-pause";
import type {
  ActiveTurnBase,
  Connection,
  Open,
  SessionRow,
  TurnSlotOutcome,
} from "../session-runtime";
import { spawnFor, turnSlot, withinLaunch } from "../session-runtime";
import { PI_EXTENSION_COMMAND, TOOL_SCHEMAS } from "./pi-extension";
import type { SpentDetails } from "./pi-subagent";
import { SPENDING_TOOLS } from "./pi-subagent";

// pi's RPC connection (`Open`, `session-runtime.ts`): one pi process in its RPC mode (JSONL on stdio, `rpc.md`) on one
// session, spawned by its row (`pi-runtime.ts`), with what each line it prints does to the run in progress
// (`runHeard`): the turn's beginning, its usage, what its model says and does, a tool that
// keeps failing, and its end (pi compacts its session itself, `compactionOf`), and the measures it logs.

/** pi's row: what `sessionRuntime` reads, and the command and environment of a run. */
export interface PiRow extends SessionRow {
  spawn: (
    a: Agent,
    ref: string,
    isNew: boolean,
    isAsk?: boolean
  ) => Promise<{
    command: string[];
    env: Record<string, string>;
    /** The file of what is in force on every request (`Connection.inForce`), which the extension reads. */
    inForceFile: string;
  }>;
}

/** What pi prints on stdout, as far as the runtime reads it. */
export interface PiLine {
  aborted?: boolean;
  /** A tool call's arguments (`tool_execution_start`). */
  args?: unknown;
  assistantMessageEvent?: { delta?: string; type: string };
  command?: string;
  /** A response's: the commands pi lists, a steer's disposition, a compaction's summary call (`CompactionResult.usage`). */
  data?: {
    commands?: { name: string }[];
    disposition?: string;
    usage?: CallUsage;
  };
  /** How long a tool ran (`tool_execution_end`). */
  durationMs?: number;
  /** A custom entry the extension appended (`entry_appended`): the tool schemas' size. */
  entry?: { customType?: string; data?: { chars?: number; tools?: number } };
  error?: string;
  id?: string;
  isError?: boolean;
  message?: {
    errorMessage?: string;
    role: string;
    stopReason?: string;
    usage?: CallUsage;
  };
  /** A tool's result: a spending tool's carries its usage (`SPENDING_TOOLS`); a compaction's, its summary call's (`compaction_end`). */
  result?: {
    content?: { text?: string }[];
    details?: SpentDetails;
    usage?: CallUsage;
  };
  success?: boolean;
  toolCallId?: string;
  toolName?: string;
  type: string;
}

/** The run in progress on a connection: what it heard so far, and how to settle it. */
interface ActiveTurn extends ActiveTurnBase {
  /** Its invalid-call stop (`invalid-calls.ts`): why it stops, once one tool keeps being called wrong (`stopWhy`). */
  invalidCalls?: ReturnType<typeof invalidCallsOf>;
  /** The runtime has aborted it (`stopWhy`). */
  isStopping?: boolean;
  stop?: string;
  /** Why the runtime stops the turn itself (a tool that keeps failing): it aborts, and the run ends failed with this. */
  stopWhy?: string;
  usage: Usage;
  why?: string;
}

type HeardTurn = Pick<
  ActiveTurn,
  | "invalidCalls"
  | "onBegun"
  | "onUpdate"
  | "step"
  | "stop"
  | "stopWhy"
  | "usage"
  | "why"
>;

/** What a pi line tells the run's listener, if anything. */
function updateOf(l: PiLine): Update | undefined {
  const e = l.assistantMessageEvent?.type ?? "";
  if (l.type === "message_update" && e === "text_delta") {
    return { kind: "words", text: l.assistantMessageEvent?.delta ?? "" };
  }
  if (l.type === "message_update" && e.startsWith("thinking")) {
    return { kind: "thinking" };
  }
  if (l.type === "tool_execution_start" || l.type === "tool_execution_end") {
    const state = l.isError ? "failed" : "completed";
    return {
      ...(l.type === "tool_execution_start" ? { args: l.args } : {}),
      id: l.toolCallId ?? "",
      kind: "working",
      state: l.type === "tool_execution_start" ? "in_progress" : state,
      title: l.toolName ?? "",
    };
  }
  return undefined;
}

/**
 * Adds one model call's usage to the run's: its tokens, its whole context as the first and last call saw it, and what
 * OpenRouter billed for it (pi reads the response's cost: `totalFromProvider`), null once a call came without it.
 */
function addUsage(u: Usage, m: CallUsage | undefined) {
  if (!m) {
    return;
  }
  addSpent(u, m);
  u.contextFirst ??= m.totalTokens;
  u.contextLast = m.totalTokens;
}

/** A run's usage before its first call. */
const noUsage = (): Usage => ({
  billedUsd: 0,
  contextFirst: null,
  contextLast: null,
  searchUsd: 0,
  tokensCached: 0,
  tokensIn: 0,
  tokensOut: 0,
});

/** Adds one model call's tokens and billed dollars to the run's, never its context: a subagent's calls are not the session's. */
function addSpent(u: Usage, m: CallUsage) {
  u.billedUsd =
    m.cost?.totalFromProvider && typeof u.billedUsd === "number"
      ? u.billedUsd + m.cost.total
      : null;
  u.tokensIn += m.input + m.cacheWrite;
  u.tokensCached += m.cacheRead;
  u.tokensOut += m.output;
}

/** What pi's session file lines `lines` spent after `since` (ISO; empty: from its start): its assistant messages' calls (`addSpent`); none when none. */
export const spentSinceOf = (
  lines: string[],
  since: string
): Usage | undefined => spentRowsSinceOf(lines.map(parseLine), since);

const spentRowsSinceOf = (
  rows: (PiLine | undefined)[],
  since: string,
  u = noUsage()
): Usage | undefined => {
  const sinceMs = since ? Date.parse(since) : Number.NEGATIVE_INFINITY;
  let calls = 0;
  for (const row of rows) {
    const e = row as (PiLine & { timestamp?: string }) | undefined;
    if (
      e?.type === "message" &&
      e.message?.role === "assistant" &&
      e.message.usage &&
      Date.parse(e.timestamp ?? "") > sinceMs
    ) {
      addSpent(u, e.message.usage);
      calls += 1;
    }
  }
  return calls > 0 ? u : undefined;
};

const SPEND_SESSIONS_MAX = 64;

/** One bounded fold per session and spending window; readLogSince resets it on replacement or truncation. */
const spendReads = new BoundedCache<
  string,
  { cursor: FileCursor; usage?: Usage }
>(SPEND_SESSIONS_MAX);
const SESSION_ROW = z.custom<PiLine>();

/** The spending window's totals, folding only newly completed session rows after the first read. */
export const readPiSpentSince = (
  file: string,
  since: string
): Usage | undefined => {
  const key = `${file}\0${since}`;
  const last = spendReads.get(key);
  const { cursor, reset, rows } = readLogSince(file, last?.cursor, SESSION_ROW);
  if (!cursor) {
    spendReads.delete(key);
    return undefined;
  }
  const usage =
    spentRowsSinceOf(
      rows,
      since,
      !reset && last?.usage ? { ...last.usage } : noUsage()
    ) ?? (reset ? undefined : last?.usage);
  if (cursor !== last?.cursor) {
    spendReads.set(key, { cursor, usage });
  }
  return usage && { ...usage };
};

/** A line pi printed, read as JSON; none when it is not. */
const parseLine = (text: string): PiLine | undefined => {
  try {
    return JSON.parse(text) as PiLine;
  } catch {
    // not a line of pi's protocol
    return undefined;
  }
};

/** The calls line `l` bills beside the turn's own: a spending tool's, and every compaction's summary (pi's own, inside the turn or at its end). */
function spentOf(l: PiLine): CallUsage[] {
  if (l.type === "compaction_end" && l.result?.usage) {
    return [l.result.usage];
  }
  return isSpendingToolEnd(l) ? (l.result?.details?.usage ?? []) : [];
}

/** Whether `l` is a spending tool's result (`SPENDING_TOOLS`): its model calls and its searches' prices are the turn's. */
const isSpendingToolEnd = (l: PiLine) =>
  l.type === "tool_execution_end" && SPENDING_TOOLS.includes(l.toolName ?? "");

/** A tool call's end, heard by the turn's invalid-call stop (`invalid-calls.ts`). */
function toolEndHeard(c: HeardTurn, l: PiLine) {
  c.invalidCalls ??= invalidCallsOf();
  c.stopWhy ??= c.invalidCalls(
    l.toolName ?? "",
    Boolean(l.isError),
    l.result?.content?.[0]?.text ?? ""
  );
}

/** What line `l` bills the run: a spending tool's or a compaction's calls, a search's price. */
function spendHeard(u: Usage, l: PiLine) {
  for (const m of spentOf(l)) {
    addSpent(u, m);
  }
  for (const usd of isSpendingToolEnd(l)
    ? (l.result?.details?.searchUsd ?? [])
    : []) {
    u.searchUsd =
      typeof usd === "number" && typeof u.searchUsd === "number"
        ? u.searchUsd + usd
        : null;
  }
}

/** What line `l` does to the run `c`: its beginning, its usage and stop, its listener's update; its end at `agent_settled`. */
export function runHeard(c: HeardTurn, l: PiLine): RunEnd | undefined {
  if (l.type === "message_update") {
    c.onBegun();
  }
  if (l.type === "tool_execution_end") {
    toolEndHeard(c, l);
  }
  if (l.type === "message_start" && l.message?.role === "assistant") {
    c.step = String(Number(c.step ?? 0) + 1);
  }
  if (l.type === "message_end" && l.message?.role === "assistant") {
    addUsage(c.usage, l.message.usage);
    c.stop = l.message.stopReason;
    c.why = l.message.errorMessage;
  }
  spendHeard(c.usage, l);
  const heard = updateOf(l);
  if (heard) {
    c.onUpdate?.(heard);
  }
  if (l.type !== "agent_settled") {
    return;
  }
  // A failed end keeps what was spent: its turn records it as any (#1656).
  if (l.aborted) {
    return { ok: false, usage: c.usage, why: c.stopWhy ?? "cancelled" };
  }
  return c.stop === "error" || c.stop === "aborted"
    ? { ok: false, usage: c.usage, why: c.why ?? c.stop }
    : { ok: true, usage: c.usage };
}

/** Logs what a line measures (`desk.runtime`), nothing waiting on it: a tool call's time and size, the tool schemas' size. */
function logMeasures(a: Agent, l: PiLine) {
  if (l.type === "tool_execution_end") {
    log("desk.runtime", {
      agent: a.id,
      chars: (l.result?.content ?? []).reduce(
        (n, c) => n + (c.text?.length ?? 0),
        0
      ),
      ms: l.durationMs,
      ok: !l.isError,
      tool: l.toolName,
      what: "tool",
    });
  }
  if (l.type === "entry_appended" && l.entry?.customType === TOOL_SCHEMAS) {
    log("desk.runtime", {
      agent: a.id,
      ...l.entry.data,
      ok: true,
      what: "tool_schemas",
    });
  }
}

/** Why pi's answer to a prompt means no run comes; none when it started one. */
function promptRefusalOf(r: PiLine): string | undefined {
  if (r.success === false) {
    return r.error ?? "pi refused the prompt";
  }
  // A prompt pi handled itself (an extension's command) starts no run: no `agent_settled` comes.
  return r.data?.disposition === "handled"
    ? "pi handled the prompt as a command"
    : undefined;
}

/** Each line of `out` to `hear`, split on line feeds only (pi's rpc.md): a reader by lines would also split a JSON string at U+2028 or U+2029. */
function onLines(out: NodeJS.ReadableStream, hear: (line: string) => void) {
  let rest = "";
  out.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      hear(line.endsWith("\r") ? line.slice(0, -1) : line);
    }
  });
}

/** A pi line's question and its answer (`ask`, by id). */
type Ask = (line: { message?: string; type: string }) => Promise<PiLine>;

/**
 * What event `l` does: its measures logged; on the run `c` in progress, `runHeard` and an abort once a tool keeps
 * failing (`stopWhy`). The run's end, if `l` ends it.
 */
function eventHeard(
  a: Agent,
  l: PiLine,
  c: ActiveTurn | undefined,
  abort: () => void
) {
  logMeasures(a, l);
  const ended = c && runHeard(c, l);
  if (c?.stopWhy && !c.isStopping) {
    c.isStopping = true;
    abort();
  }
  return ended;
}

/** The HTTP status at the head of pi's error message (`429 …`, `… status code 503`), if it names one. */
const STATUS = /^(\d{3})\b|status(?: code)?:? (\d{3})\b/i;

/** Whether pi's error message `why` is its provider's (`isProviderFailure`): by its status when it names one. */
export const isPiProviderError = (why = "") => {
  const m = STATUS.exec(why);
  const status = m ? Number(m[1] ?? m[2]) : undefined;
  return isProviderFailure(status, why);
};

/** Outcome passed to `turnSlot`: logged by its stop reason only, a code word (pi's error message can echo the call). */
const outcomeOf = (c: ActiveTurn, end: RunEnd): TurnSlotOutcome => ({
  end,
  isProviderError: c.stop === "error" && isPiProviderError(c.why),
  logged: { error: c.stop ?? "ended" },
});

/**
 * Spawns pi in `a.folder` on session `resume` (none: a new one, its id made here) and waits for Life's extension to
 * answer (`PI_EXTENSION_COMMAND` in `get_commands`): within `launchWithin`, else pi is killed and the open fails.
 */
export const piOpenOf =
  (
    row: PiRow,
    launchWithin: number,
    pause: ReturnType<typeof providerPause>
  ): Open =>
  async (a, resume, opening, isAsk) => {
    const ref = resume ?? crypto.randomUUID();
    const { command, env, inForceFile } = await row.spawn(
      a,
      ref,
      !resume,
      isAsk
    );
    const { child, close, exited, stopping } = spawnFor(
      a,
      command,
      env,
      opening
    );
    const answers = new Map<string, (l: PiLine) => void>();
    const turns = turnSlot<ActiveTurn>(a, isAsk, pause);
    let asked = 0;
    const send = (line: object) =>
      child.stdin.write(`${JSON.stringify(line)}\n`);
    const ask: Ask = (line) =>
      new Promise<PiLine>((answer) => {
        asked += 1;
        const id = `life-${asked}`;
        answers.set(id, answer);
        send({ ...line, id });
      });
    /** One line pi printed: a response to what the runtime asked, else an event of the run. */
    const hear = (text: string) => {
      const l = parseLine(text);
      if (l?.type === "response") {
        answers.get(l.id ?? "")?.(l);
        answers.delete(l.id ?? "");
        return;
      }
      const c = turns.current;
      const ended = l && eventHeard(a, l, c, () => send({ type: "abort" }));
      if (c && ended) {
        c.resolve(outcomeOf(c, ended));
      }
    };
    onLines(child.stdout, hear);
    exited.then(() => {
      const c = turns.current;
      c?.resolve({
        end: { ok: false, usage: c.usage, why: "pi exited" },
        isProviderError: false,
        logged: { error: c.stop ?? "ended" },
      });
      // What it was asked and never answered (a compaction, a steer) fails: nothing waits on a gone process.
      for (const answer of answers.values()) {
        answer({ error: "pi exited", success: false, type: "response" });
      }
      answers.clear();
    });
    const loadExtension = ask({ type: "get_commands" }).then((listed) => {
      if (
        !listed.data?.commands?.some((c) => c.name === PI_EXTENSION_COMMAND)
      ) {
        throw new Error(
          "Life's pi extension did not load: no agent runs unguarded"
        );
      }
    });
    loadExtension.catch(() => undefined);
    const notStarted = exited.then((e) => {
      const why =
        e?.message ?? `code ${child.exitCode}, signal ${child.signalCode}`;
      throw new Error(`pi exited as it started (${why})`);
    });
    notStarted.catch(() => undefined);
    await withinLaunch(
      loadExtension,
      "pi",
      launchWithin,
      async () => {
        child.kill("SIGKILL");
        await close();
      },
      [notStarted]
    );

    const prompt: Connection["prompt"] = (message, onUpdate) => {
      const { begun, ended, step, turn } = turns.begin(onUpdate, {
        usage: noUsage(),
      });
      ask({ message, type: "prompt" }).then((r) => {
        const why = promptRefusalOf(r) ?? "";
        if (why !== "") {
          turn.resolve({
            end: { ok: false, why },
            isProviderError: false,
            logged: { error: turn.stop ?? "ended" },
          });
        }
      });
      return { begun, ended, step };
    };
    const stop = async () => {
      if (!turns.current) {
        return;
      }
      turns.cancel();
      send({ type: "abort" });
      await stopping(turns.ended);
    };
    const inForce = (text: string) => {
      mkdirSync(dirname(inForceFile), { recursive: true });
      writeFileSync(inForceFile, text, { mode: 0o600 });
    };
    /** His words into the running turn, after its tools' calls, before its next model call (pi's `steer`). */
    const steer = async (text: string) =>
      turns.current !== undefined &&
      (await ask({ message: text, type: "steer" })).success === true;
    /** pi's own compaction (its `compact` command), between runs: what its summary call spent. */
    const compact = async () => {
      const r = await ask({ type: "compact" });
      if (r.success !== true) {
        throw new Error(r.error ?? "it did not compact");
      }
      // pi said nothing of its spend: none, never a turn of zero tokens.
      if (!r.data?.usage) {
        return;
      }
      const usage = noUsage();
      addSpent(usage, r.data.usage);
      return usage;
    };
    return {
      close,
      compact,
      exited,
      inForce,
      isInForceOnEveryRequest: true,
      prompt,
      ref,
      steer,
      stop,
    };
  };
