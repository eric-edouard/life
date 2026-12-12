import {
  agentToolUrlsAt,
  parseSpendingAnswer,
} from "../../../../claude-plugin/agent-tool-wire";
import { AGENT_TOOL_PREFIX } from "./tool-results";

// The spending stop inside a turn (the v4.1 plan), on every runtime: as the turn runs, what it has cost so far goes to
// the agent tool server (`POST /spending/<agent>`, the agent service's `spendingStopInTurn`); once the agent service answers a stop, every later call
// but the agent tool server's (its notes, its card, its wait) is refused with the agent service's line, so the turn ends there; at the
// `REFUSALS_AT_STOP`th refusal the turn is ended. An agent tool server that cannot answer stops nothing. pi's extension refuses in
// its `tool_call`, Claude in its `PreToolUse` hook; Codex, whose hooks are commands run by one shared server, by its
// guard hook on the turn's mark (`markTurnStopped`, `plan-spending.ts`), the line also steered into the turn, and is interrupted at the count.

/** How many calls past the spending stop are refused before the turn is ended. */
const REFUSALS_AT_STOP = 5;

/** The agent service's answer for a running turn that cost `usd` so far: the line that stops it, none while under its stop or when the agent tool server can't answer. */
async function askSpendingStop(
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
        }).catch(() => undefined);
  const answer =
    r?.status === 200 ? parseSpendingAnswer(await r.json()) : undefined;
  return answer?.stop ?? undefined;
}

/** One turn's spending stop at a time, on the agent tool server `door`; `begin` at each turn. `ask` is the agent service's answer (a test's stub). */
export function inTurnSpendingStop(
  agentToolConnection: { key: string; url: string },
  ask: typeof askSpendingStop = askSpendingStop
) {
  let stop: string | undefined;
  let refused = 0;
  /** The ask in flight: parallel calls wait on it rather than ask again (the agent service answers a stop once). */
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
    /** A call to `tool` now: refused with the stop's line past it (the agent tool server's never), and whether the turn is to end. */
    callOf(tool: string): { isEnd: boolean; why?: string } {
      if (!stop || tool.startsWith(AGENT_TOOL_PREFIX)) {
        return { isEnd: false };
      }
      refused += 1;
      return { isEnd: refused >= REFUSALS_AT_STOP, why: stop };
    },
    /** The turn has cost `usd` so far: the stop's line, once the agent service answers one (asked again only until then, one ask at a time). */
    heard(usd: number): Promise<string | undefined> {
      if (stop) {
        return Promise.resolve(stop);
      }
      const asked = turn;
      asking ??= ask(agentToolConnection, usd).then((line) => {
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
