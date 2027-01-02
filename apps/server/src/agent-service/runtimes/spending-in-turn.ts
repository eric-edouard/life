import {
  agentToolUrlsAt,
  parseSpendingAnswer,
} from "../../core/agent-tool-wire";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isPricedOn, listUsdOf } from "../../core/prices";
import { dayNow } from "../../memory/time/zone-store";
import type { Usage } from "../contracts/contract";

// The spending stop inside a turn (the v4.1 plan, owed before live admission on the embedded T3): as a turn runs, what
// it has cost so far, at its model's list price, goes to the agent tool server (`POST /spending/<agent>`, the agent
// service's `spendingStopInTurn`) under the turn's own credential; once the agent service answers a stop, the runtime
// tells the agent the stop's line and ends the turn if it keeps working past his `callsPastSpendingStop` (`t3-runtime.ts`). An agent tool server that
// cannot answer stops nothing.

/** The unpriced models this process has logged, each once. */
const unpricedLogged = new Set<string>();

/**
 * What a running turn on `runtime`'s `model` has cost so far over `usage` (its helpers' tokens included), at the
 * model's list price; a model with no price of its own at its runtime's dearest, logged once.
 */
export function runningUsdOf(
  runtime: string,
  model: string | null,
  usage: Usage
) {
  const day = dayNow();
  const item = `${runtime}:${model ?? "default"}`;
  if (!(isPricedOn(item, day) || unpricedLogged.has(item))) {
    unpricedLogged.add(item);
    log("agent-service.turn", { model: item, what: "unpriced_model" });
  }
  return (
    // A price's input counts its cached part (`listUsdOf`, like a stored turn's in `spendOfTurn`); `tokensIn` never does.
    listUsdOf(item, day, {
      cached: usage.tokensCached,
      input: usage.tokensIn + usage.tokensCached,
      output: usage.tokensOut,
    }) ?? 0
  );
}

/** The agent service's answer for a running turn that cost `usd` so far: the line that stops it, none while under it or when it can't answer. */
export async function askSpendingStop(
  agentToolConnection: { key: string; url: string },
  usd: number
) {
  const url = agentToolUrlsAt(agentToolConnection.url)?.spending;
  const r =
    url === undefined
      ? undefined
      : await fetch(url, {
          body: JSON.stringify({ usd }),
          headers: {
            authorization: `Bearer ${agentToolConnection.key}`,
            "content-type": "application/json",
          },
          method: "POST",
          signal: AbortSignal.timeout(10_000),
        }).catch((error: unknown) => {
          // Unanswered: the turn runs on, and the stop between turns still holds.
          log("agent-service.runtime", {
            what: "spending.unasked",
            ...errorOf(error),
          });
        });
  const answer =
    r?.status === 200 ? parseSpendingAnswer(await r.json()) : undefined;
  return answer?.stop ?? undefined;
}

/**
 * One turn's spending stop: `heard` at each usage update, asked one at a time; `stop` once answered, kept. A higher amount
 * heard while a check is out is checked next, before an under-the-line answer: T3 can deliver several reports at once.
 */
export function inTurnSpendingStop(
  agentToolConnection: { key: string; url: string },
  ask: typeof askSpendingStop = askSpendingStop
) {
  let stop: string | undefined;
  let asking: Promise<string | undefined> | undefined;
  let latest = 0;
  const check = async () => {
    try {
      let line: string | undefined;
      let checked: number | undefined;
      while (
        line === undefined &&
        (checked === undefined || latest > checked)
      ) {
        checked = latest;
        line = await ask(agentToolConnection, checked);
      }
      stop ??= line;
      return stop;
    } finally {
      asking = undefined;
    }
  };
  return {
    /** The turn has cost `usd` so far: the stop's line, once the agent service answers one. */
    heard(usd: number): Promise<string | undefined> {
      if (typeof stop === "string" && stop !== "") {
        return Promise.resolve(stop);
      }
      latest = Math.max(latest, usd);
      asking ??= check();
      return asking;
    },
    get stop() {
      return stop;
    },
  };
}
