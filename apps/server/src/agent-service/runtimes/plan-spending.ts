import {
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { clock, DAY, realTime } from "../../core/clock";
import { log } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isPricedOn } from "../../core/prices";
import { spendOfTurn } from "../../memory/runs/spends";
import type { Usage } from "./contract";

// The in-turn spending stop's side on a plan's runtimes (Claude, Codex), run in the agent service's process, never pi's (whose
// extension loads `spending-in-turn.ts` alone): a running turn's price, and Codex's mark of a turn past its stop.

/** Codex turns past their spending stop, a file `<turn id>` holding its line each: the guard hook refuses their calls (`send-guard-hook.ts`). */
export const SPENDING_STOPS_DIR = join(
  LIFE_STATE_DIR,
  "desk",
  "spending-stops"
);

/** Marks Codex turn `turnId` past its stop with `line`, the guard hook then refusing its calls but the agent tool server's; marks over a day old are swept. */
export function markTurnStopped(
  turnId: string,
  line: string,
  dir = SPENDING_STOPS_DIR
) {
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) {
    if (realTime() - statSync(join(dir, f)).mtimeMs > DAY) {
      rmSync(join(dir, f), { force: true });
    }
  }
  writeFileSync(join(dir, turnId), line);
}

/** The unpriced models this process has logged, each once. */
const unpricedLogged = new Set<string>();

/**
 * What a running turn on a plan's `runtime` (Claude, Codex) and `model` has cost so far over its answers' `usage`, at
 * the model's list price (`spendOfTurn`); a model with no price of its own at its runtime's dearest, logged once.
 */
export function runningUsdOf(
  runtime: string,
  model: string | null,
  usage: Usage[]
) {
  const sum = (k: "tokensCached" | "tokensIn" | "tokensOut") =>
    usage.reduce((n, u) => n + u[k], 0);
  const at = clock().toISOString();
  const item = `${runtime}:${model ?? "default"}`;
  if (!(isPricedOn(item, at.slice(0, 10)) || unpricedLogged.has(item))) {
    unpricedLogged.add(item);
    log("desk.turn", { model: item, what: "unpriced_model" });
  }
  const spend = spendOfTurn({
    agent_id: "",
    assignment_id: "",
    cost_usd: null,
    ended_at: at,
    model: item,
    runtime,
    search_usd: null,
    tokens_cached: sum("tokensCached"),
    tokens_in: sum("tokensIn"),
    tokens_out: sum("tokensOut"),
  });
  return spend.equivalentUsd ?? 0;
}
