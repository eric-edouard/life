import { z } from "zod";

import type { RunEnd, Update, Usage } from "../../contracts/contract";
import type {
  T3ProviderTurn,
  T3Run,
  T3StreamItem,
  T3TurnItem,
} from "./t3-wire";
import {
  IS_RUN_END,
  T3ProviderTurn as ProviderTurnRow,
  T3Run as RunRow,
  T3TurnItem as TurnItemRow,
  t3RowsOf,
} from "./t3-wire";

// One Life turn's run as T3's thread stream tells it (`t3-runtime.ts` feeds it): which run is the turn's (its user
// message, the one Life dispatched), what its agent says and does as the contract's `Update`s, what it used and how it
// ended. It maps, never decides: no stream text is read for meaning. Pure but for the callbacks it is given.

/** A `todo_list` turn item's steps (`OrchestrationV2PlanStep`), as far as Life reads them. */
const PlanSteps = z.array(
  z.object({
    status: z.enum(["completed", "pending", "running"]),
    text: z.string(),
  })
);

/** What a run's turn items are to Life's progress: a tool's title as Life names tools (`stepOf`), none for words. */
const TOOL_TITLES: Record<string, string> = {
  command_execution: "shell",
  file_change: "filechange",
  file_search: "grep",
  subagent: "subagent",
  web_search: "web_search",
};

/** A tool call's title as the contract's runtimes named them: `mcp__<server>__<tool>` for an MCP tool T3 names `server.tool`. Pure. */
export const toolTitleOf = (item: Pick<T3TurnItem, "toolName" | "type">) => {
  if (item.type === "dynamic_tool") {
    const name = item.toolName ?? "tool";
    const dot = name.indexOf(".");
    return dot > 0
      ? `mcp__${name.slice(0, dot)}__${name.slice(dot + 1)}`
      : name;
  }
  return TOOL_TITLES[item.type];
};

/** A turn item's state as the contract's `working` state. Pure. */
const stateOf = (status: string) =>
  status === "running" || status === "pending" || status === "in_progress"
    ? "in_progress"
    : status;

/** One count of a provider turn: the settled one once complete, else the running one, else 0. Pure. */
const turnTokensOf = (
  t: T3ProviderTurn,
  k: "cachedInputTokens" | "inputTokens" | "outputTokens"
) => t.turnTokenUsage?.[k] ?? t.tokenUsage?.[k] ?? 0;

/** The tokens of one provider turn: its settled count once complete (its helpers' beside it), else the running one. Pure. */
export function providerTurnUsageOf(t: T3ProviderTurn): Usage | undefined {
  if (!(t.turnTokenUsage || t.tokenUsage)) {
    return undefined;
  }
  const other = t.turnTokenUsage?.otherUsage;
  const context = t.tokenUsage?.usedTokens ?? null;
  // T3's input counts its cache reads (each adapter's `inputTokens` holds `cachedInputTokens`); the contract keeps them
  // apart (`Usage.tokensIn`), so a cached token is never priced twice.
  const input = turnTokensOf(t, "inputTokens");
  const cached = Math.min(input, turnTokensOf(t, "cachedInputTokens"));
  const billedUsd = t.turnTokenUsage?.costUsd ?? t.tokenUsage?.costUsd;
  return {
    ...(billedUsd !== undefined ? { billedUsd } : {}),
    contextFirst: context,
    contextLast: context,
    tokensCached: cached,
    tokensIn: input - cached + (other?.inputTokens ?? 0),
    tokensOut: turnTokensOf(t, "outputTokens") + (other?.outputTokens ?? 0),
  };
}

/** The sum of a run's provider turns' usage, the first turn's first context and the last's last. Pure. */
export function runUsageOf(turns: Usage[]): Usage | undefined {
  if (turns.length === 0) {
    return undefined;
  }
  const sum = (k: "tokensCached" | "tokensIn" | "tokensOut") =>
    turns.reduce((n, u) => n + u[k], 0);
  const billed = turns.filter((u) => typeof u.billedUsd === "number");
  return {
    ...(billed.length > 0
      ? { billedUsd: billed.reduce((n, u) => n + (u.billedUsd ?? 0), 0) }
      : {}),
    contextFirst: turns[0]?.contextFirst ?? null,
    contextLast: turns.at(-1)?.contextLast ?? null,
    tokensCached: sum("tokensCached"),
    tokensIn: sum("tokensIn"),
    tokensOut: sum("tokensOut"),
  };
}

/**
 * Whether `now` reports the same model response as `before`, grown: the same input (or none yet) and no less output.
 * Otherwise it is the next response. At the pin (t3code 180b54c5) a running report names no response (only its turn and
 * T3's `updatedAt`, new per notification), so this rests on the numbers: Pi streams a message's usage as it grows, and
 * Codex can repeat a response's `last` unchanged (a rate-limit update), each the same response; a new response reads a
 * longer context, so its input differs. Pure.
 */
function isSameResponse(before: Usage, now: Usage) {
  const inputBefore = before.tokensIn + before.tokensCached;
  return (
    now.tokensOut >= before.tokensOut &&
    (inputBefore === 0 || inputBefore === now.tokensIn + now.tokensCached)
  );
}

/** A provider turn's live usage: its finished responses' sum, the response it reports now and when T3 heard that. */
interface LiveTurn {
  at: string | undefined;
  done: Usage | undefined;
  now: Usage;
}

export interface RunEvents {
  /** The model answered: a turn item of its own (one a provider turn made). */
  begun: () => void;
  /** The run ended, with what it used. */
  ended: (end: RunEnd) => void;
  /** A tool call started (one the agent's own model or its helper made). */
  toolStarted: () => void;
  update: (u: Update) => void;
  /** What the run has used so far, at each change. */
  used: (usage: Usage) => void;
}

/** Follows one run through a thread's stream items (`hear`): the user message `of`'s, or the one `of` picks. */
export function runFollowerOf(
  of: string | ((r: T3Run) => boolean),
  on: RunEvents
) {
  const isOurs = (r: T3Run) =>
    typeof of === "string" ? r.userMessageId === of : of(r);
  let run: T3Run | undefined;
  let isBegun = false;
  let isEnded = false;
  /** What each item of the run's words has published so far: every later text extends it, never rewrites it. */
  const published = new Map<string, string>();
  const itemOfMessage = new Map<string, string>();
  const thinking = new Set<string>();
  const tools = new Map<string, string>();
  const turns = new Map<string, Usage>();
  const live = new Map<string, LiveTurn>();
  const settled = new Set<string>();
  const compactingItems = new Set<string>();
  let isCompacting = false;
  let isProviderError = false;
  let providerFailure: RunEnd["providerFailure"];
  let providerResetAt: string | undefined;
  let lastError: string | undefined;

  const syncCompacting = () => {
    const next = compactingItems.size > 0;
    if (next !== isCompacting) {
      isCompacting = next;
      on.update({ active: next, kind: "compacting" });
    }
  };

  /** The item whose words were published last: another's start a new paragraph. */
  let lastWords: string | undefined;
  const words = (id: string, text: string) => {
    const before = published.get(id) ?? "";
    if (text.length > before.length && text.startsWith(before)) {
      published.set(id, text);
      const apart = lastWords !== undefined && lastWords !== id ? "\n\n" : "";
      lastWords = id;
      on.update({
        kind: "words",
        message: id,
        text: apart + text.slice(before.length),
      });
    }
  };

  const onToolItem = (i: T3TurnItem) => {
    const title = toolTitleOf(i);
    // A provider turn's own items only: T3's workspace preparation runs before the model and is no call of its.
    if (
      title === undefined ||
      title === "" ||
      typeof i.providerTurnId !== "string" ||
      i.providerTurnId === ""
    ) {
      return;
    }
    const state = stateOf(i.status);
    if (tools.get(i.id) === state) {
      return;
    }
    if (!tools.has(i.id)) {
      on.toolStarted();
    }
    tools.set(i.id, state);
    on.update({
      ...(i.input === undefined ? {} : { args: i.input }),
      id: i.id,
      kind: "working",
      state,
      title,
    });
  };

  const onItem = (i: T3TurnItem) => {
    if (!run || i.runId !== run.id) {
      return;
    }
    if ((i.providerTurnId ?? "") !== "" && !isBegun) {
      isBegun = true;
      on.begun();
    }
    if (i.type === "assistant_message") {
      if (typeof i.messageId === "string" && i.messageId !== "") {
        itemOfMessage.set(i.messageId, i.id);
      }
      if (!published.has(i.id)) {
        published.set(i.id, "");
      }
      words(i.id, i.text ?? "");
      return;
    }
    if (i.type === "reasoning") {
      if (!thinking.has(i.id)) {
        thinking.add(i.id);
        on.update({ kind: "thinking" });
      }
      return;
    }
    if (i.type === "compaction") {
      if (stateOf(i.status) === "in_progress") {
        compactingItems.add(i.id);
        syncCompacting();
        return;
      }
      compactingItems.delete(i.id);
      syncCompacting();
      if (i.status === "completed") {
        on.update({ kind: "compacted" });
      }
      return;
    }
    if (i.type === "todo_list") {
      const steps = PlanSteps.safeParse(i.steps);
      if (steps.success) {
        on.update({ kind: "plan", steps: steps.data });
      }
      return;
    }
    if (i.type === "error") {
      // T3 also uses error items for retry progress, including retries that succeeded.
      if (i.status !== "failed") return;
      isProviderError = (i.providerTurnId ?? "") !== "";
      const kind = i.failure?.class;
      providerFailure =
        kind === "usage_limit" ||
        kind === "transport_error" ||
        kind === "permission_error" ||
        kind === "validation_error"
          ? kind
          : undefined;
      providerResetAt =
        isProviderError && providerFailure === "usage_limit"
          ? i.failure?.resetAt
          : undefined;
      lastError =
        i.text ??
        (typeof i.message === "string" ? i.message : undefined) ??
        i.failure?.message ??
        lastError;
      return;
    }
    onToolItem(i);
  };

  const onTurn = (t: T3ProviderTurn) => {
    if (
      (run?.activeAttemptId ?? "") === "" ||
      t.runAttemptId !== run?.activeAttemptId
    ) {
      return;
    }
    const u = providerTurnUsageOf(t);
    if (!u) {
      return;
    }
    const before = turns.get(t.id);
    let usage = u;
    if (t.turnTokenUsage) {
      // The settled count is the turn's own, its helpers' with it: it replaces the live sum.
      settled.add(t.id);
    } else {
      // A running report is one model response's (`tokenUsage`), so the turn's usage sums its responses; a replayed
      // report (the same `updatedAt`) is no new one, and a response's growing report replaces its last.
      const at = t.tokenUsage?.updatedAt;
      const was = live.get(t.id);
      if (settled.has(t.id) || (was && at !== undefined && at === was.at)) {
        return;
      }
      const done =
        was && !isSameResponse(was.now, u)
          ? runUsageOf([was.done, was.now].filter((x) => x !== undefined))
          : was?.done;
      live.set(t.id, { at, done, now: u });
      usage = runUsageOf(done ? [done, u] : [u]) ?? u;
    }
    turns.set(t.id, {
      ...usage,
      contextFirst: before?.contextFirst ?? usage.contextFirst,
    });
    const all = runUsageOf([...turns.values()]);
    if (all) {
      on.used(all);
    }
  };

  const onRun = (r: T3Run) => {
    if (!isOurs(r)) {
      return;
    }
    run = r;
    if (isEnded || !IS_RUN_END.has(r.status)) {
      return;
    }
    compactingItems.clear();
    syncCompacting();
    isEnded = true;
    const usage = runUsageOf([...turns.values()]);
    const why =
      r.status === "completed"
        ? undefined
        : r.status === "failed"
          ? (lastError ?? "the agent's run failed")
          : "cancelled";
    on.ended({
      ok: r.status === "completed",
      ...(r.status === "failed" && isProviderError
        ? {
            failure: "provider" as const,
            providerFailure,
            ...(providerResetAt !== undefined ? { providerResetAt } : {}),
          }
        : {}),
      ...(usage ? { usage } : {}),
      ...(typeof why === "string" && why !== "" ? { why } : {}),
    });
  };

  return {
    get ended() {
      return isEnded;
    },
    hear(item: T3StreamItem | { kind: "ended"; why: string }) {
      if (isEnded) {
        return;
      }
      if (item.kind === "ended") {
        compactingItems.clear();
        syncCompacting();
        isEnded = true;
        on.ended({
          failure: "stream",
          ok: false,
          why: `the embedded T3 server ended the thread's stream: ${item.why}`,
        });
        return;
      }
      if (item.kind === "snapshot") {
        // In order: the run first, so its items and turns are known as its; its end last, so a run that ended while
        // Life was away settles with the usage the same snapshot carries (T3 replaces an oversized replay with it).
        const runs = t3RowsOf(RunRow, item.projection.runs).filter(isOurs);
        for (const r of runs) {
          run = r;
        }
        for (const i of t3RowsOf(TurnItemRow, item.projection.turnItems)) {
          onItem(i);
        }
        for (const t of t3RowsOf(
          ProviderTurnRow,
          item.projection.providerTurns
        )) {
          onTurn(t);
        }
        for (const r of runs) {
          onRun(r);
        }
        return;
      }
      if (item.kind === "text-delta") {
        const id =
          item.target === "message" ? itemOfMessage.get(item.id) : item.id;
        const before = id === undefined ? undefined : published.get(id);
        if (
          id !== undefined &&
          before !== undefined &&
          before.length === item.offset
        ) {
          words(id, before + item.chunk);
        }
        return;
      }
      if (item.kind !== "event") {
        return;
      }
      const e = item.event;
      if (e.type === "run.updated") {
        onRun(e.payload);
      } else if (e.type === "turn-item.updated") {
        onItem(e.payload);
      } else if (e.type === "provider-turn.updated") {
        onTurn(e.payload);
      }
    },
    get runId() {
      return run?.id;
    },
  };
}
