import { clock } from "../../core/clock";
import { spendOfTurn } from "../../memory/spends";
import type { Usage } from "./contract";
import { DOOR_TOOL } from "./tool-results";

// The spending stop inside a turn (the v4.1 plan), on every runtime: as the turn runs, what it has cost so far goes to
// the door (`POST /spending/<agent>`, the desk's `spendingStopInTurn`); once the desk answers a stop, every later call
// but the door's (its notes, its card, its wait) is refused with the desk's line, so the turn ends there; at the
// `REFUSALS_AT_STOP`th refusal the turn is ended. A door that cannot answer stops nothing. pi's extension refuses in
// its `tool_call`, Claude in its `PreToolUse` hook; Codex, whose hooks are commands, hears the line in the turn and is
// interrupted at the count.

/** How many calls past the spending stop are refused before the turn is ended. */
const REFUSALS_AT_STOP = 5;

/** The desk's answer for a running turn that cost `usd` so far: the line that stops it, none while under its stop or when the door can't answer. */
async function askSpendingStop(
  door: { key: string; url: string },
  usd: number
) {
  const r = await fetch(door.url.replace("/mcp/", "/spending/"), {
    body: JSON.stringify({ usd }),
    headers: {
      authorization: `Bearer ${door.key}`,
      "content-type": "application/json",
    },
    method: "POST",
  }).catch(() => undefined);
  const answer =
    r?.status === 200
      ? ((await r.json()) as { stop: string | null })
      : undefined;
  return answer?.stop ?? undefined;
}

/** One turn's spending stop at a time, on the door `door`; `begin` at each turn. */
export function inTurnSpendingStop(door: { key: string; url: string }) {
  let stop: string | undefined;
  let refused = 0;
  /** The ask in flight: parallel calls wait on it rather than ask again (the desk answers a stop once). */
  let asking: Promise<string | undefined> | undefined;
  /** Which turn an answer belongs to: one landing after `begin` is the last turn's, dropped. */
  let turn = 0;
  return {
    begin() {
      stop = undefined;
      refused = 0;
      asking = undefined;
      turn += 1;
    },
    /** A call to `tool` now: refused with the stop's line past it (the door's never), and whether the turn is to end. */
    callOf(tool: string): { isEnd: boolean; why?: string } {
      if (!stop || tool.startsWith(DOOR_TOOL)) {
        return { isEnd: false };
      }
      refused += 1;
      return { isEnd: refused >= REFUSALS_AT_STOP, why: stop };
    },
    /** The turn has cost `usd` so far: the stop's line, once the desk answers one (asked again only until then, one ask at a time). */
    heard(usd: number): Promise<string | undefined> {
      if (stop) {
        return Promise.resolve(stop);
      }
      const asked = turn;
      asking ??= askSpendingStop(door, usd).then((line) => {
        if (asked === turn) {
          stop ??= line;
          asking = undefined;
        }
        return asked === turn ? stop : undefined;
      });
      return asking;
    },
  };
}

/** What a running turn on a plan's `runtime` (Claude, Codex) and `model` has cost so far over its answers' `usage`, at the model's list price (`spendOfTurn`). */
export function runningUsdOf(
  runtime: string,
  model: string | null,
  usage: Usage[]
) {
  const sum = (k: "tokensCached" | "tokensIn" | "tokensOut") =>
    usage.reduce((n, u) => n + u[k], 0);
  const spend = spendOfTurn({
    agent_id: "",
    assignment_id: "",
    cost_usd: null,
    ended_at: clock().toISOString(),
    model: `${runtime}:${model ?? "default"}`,
    runtime,
    search_usd: null,
    tokens_cached: sum("tokensCached"),
    tokens_in: sum("tokensIn"),
    tokens_out: sum("tokensOut"),
  });
  return spend.equivalentUsd ?? 0;
}
