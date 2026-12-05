// The watcher's wake log (`wakes.jsonl`): what woke each session, read back for its cost and for `poc.ts summary`.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Delivery } from "./t3-send";

export interface Wake {
  at: string;
  cause:
    | "arrival"
    | "deadline"
    | "decision"
    | "matters"
    | "message"
    | "refused";
  /** Where the wake went: into the running turn ("steered") or a new turn on an idle thread ("started"). */
  delivery?: Delivery;
  events: string[];
  lagMs?: number;
  thread: string;
}

/** Every wake logged in `dir`. */
export const readWakes = (dir: string) => {
  const path = join(dir, "wakes.jsonl");
  return (existsSync(path) ? readFileSync(path, "utf8") : "")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Wake);
};

/**
 * Of `events`, those not yet woken for `thread`: the seen ledger across ticks. A wake is logged right after its send, before the
 * state saves its cursor, so a crash in between re-polls events this drops. Matters batches carry matter ids, not events.
 */
export const unwokenOf = (wakes: Wake[], thread: string, events: string[]) => {
  const woken = new Set(
    wakes
      .filter((w) => w.thread === thread && w.cause !== "matters")
      .flatMap((w) => w.events)
  );
  return events.filter((e) => !woken.has(e));
};

/** How many times events woke `thread` in the 24 hours before `now`: the cost of its net, told at each wake. */
export const wakesOfDay = (wakes: Wake[], thread: string, now: number) =>
  wakes.filter(
    (w) =>
      w.thread === thread &&
      w.cause === "message" &&
      now - Date.parse(w.at) < 24 * 3_600_000
  ).length;

/** Wakes per day, thread and cause, with the slowest and median event-to-wake time. */
export function summaryOf(wakes: Wake[]) {
  const rows = new Map<string, Wake[]>();
  for (const w of wakes) {
    const key = `${w.at.slice(0, 10)}  ${w.thread}  ${w.cause}`;
    rows.set(key, [...(rows.get(key) ?? []), w]);
  }
  return [...rows].map(([key, ws]) => {
    const lags = ws
      .map((w) => w.lagMs)
      .filter((l): l is number => l !== undefined)
      .sort((a, b) => a - b);
    const lag = lags.length
      ? `  lag median ${Math.round((lags[Math.floor(lags.length / 2)] as number) / 1000)}s, max ${Math.round((lags.at(-1) as number) / 1000)}s`
      : "";
    return `${key}  ${ws.length} wakes${lag}`;
  });
}
