// The watcher's wake log (`wakes.jsonl`): what woke each session, read back for its cost and for `poc.ts summary`.

import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Delivery } from "./t3-send";

export interface Wake {
  at: string;
  cause: "arrival" | "deadline" | "decision" | "message" | "refused";
  /** Where the wake went: into the running turn ("steered") or a new turn on an idle thread ("started"). */
  delivery?: Delivery;
  events: string[];
  lagMs?: number;
  thread: string;
}

/**
 * The wakes logged in `dir`: every one, or with `tailBytes` only the newest that fit in it (the tick's, whose poll cursors
 * make older wakes moot), so a tick's read stays the same size however long the log grows.
 */
export const readWakes = (
  dir: string,
  tailBytes = Number.POSITIVE_INFINITY
) => {
  const path = join(dir, "wakes.jsonl");
  if (!existsSync(path)) {
    return [];
  }
  const size = statSync(path).size;
  const start = Math.max(0, size - tailBytes);
  const fd = openSync(path, "r");
  const bytes = Buffer.alloc(size - start);
  readSync(fd, bytes, 0, bytes.length, start);
  closeSync(fd);
  const lines = bytes.toString("utf8").split("\n");
  return (start > 0 ? lines.slice(1) : lines)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Wake);
};

/**
 * Of `events`, those not yet woken for `thread`: the seen ledger across ticks. A wake is logged right after its send, before the
 * state saves its cursor, so a crash in between re-polls events this drops.
 */
export const unwokenOf = (wakes: Wake[], thread: string, events: string[]) => {
  const woken = new Set(
    wakes.filter((w) => w.thread === thread).flatMap((w) => w.events)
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
