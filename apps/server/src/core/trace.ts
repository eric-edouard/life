import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

import { log } from "./log";

// Ephemeral trace/span timing for latency investigation and regression detection.
// Carries only opaque random IDs, operation names, millisecond durations, and numeric counters:
// never credentials, never owner content, never used for authentication or authorization.

const TRACE_ID = /^[0-9a-f]{8,32}$/u;
const TRACE_BYTES = 8;
const MS_PRECISION = 100;

const TRACE_HEADER = "x-life-trace-id";

/** Generates an ephemeral 16-hex-character trace or span identifier. */
const newTraceId = (): string => randomBytes(TRACE_BYTES).toString("hex");

/** Validates an untrusted trace header value; returns undefined if absent or malformed. */
const parseTraceId = (raw: string | null | undefined): string | undefined =>
  typeof raw === "string" && TRACE_ID.test(raw) ? raw : undefined;

/** Records a completed timing span with metadata-only fields (durations and counters only). */
const recordSpan = (
  op: string,
  ms: number,
  meta: {
    counters?: Record<string, number | boolean>;
    ok?: boolean;
    parentSpanId?: string;
    spanId?: string;
    traceId?: string;
  } = {}
): void => {
  const hasTrace = typeof meta.traceId === "string" && meta.traceId !== "";
  const hasSpan = typeof meta.spanId === "string" && meta.spanId !== "";
  const hasParent =
    typeof meta.parentSpanId === "string" && meta.parentSpanId !== "";
  log("perf.span", {
    ms: Math.round(ms * MS_PRECISION) / MS_PRECISION,
    ok: meta.ok ?? true,
    op,
    ...(hasTrace ? { traceId: meta.traceId } : {}),
    ...(hasSpan ? { spanId: meta.spanId } : {}),
    ...(hasParent ? { parentSpanId: meta.parentSpanId } : {}),
    ...meta.counters,
  });
};

/** What a measured run did, in turn (`lap`): how long each part took and how many of it there were. */
interface Laps {
  counts: Map<string, number>;
  last: number;
  ms: Map<string, number>;
}
const runLaps = new AsyncLocalStorage<Laps>();

/** Ends one part of the measured run around it: the time since the lap before is `name`'s. Outside one, nothing. */
const lap = (name: string, count?: number): void => {
  const laps = runLaps.getStore();
  if (!laps) {
    return;
  }
  const at = performance.now();
  laps.ms.set(name, (laps.ms.get(name) ?? 0) + at - laps.last);
  laps.last = at;
  if (count !== undefined) {
    laps.counts.set(name, (laps.counts.get(name) ?? 0) + count);
  }
};

/** A measured run: `run` gives its laps a place to land; `counters` are those of `minMs` or more, as a span's (`ms.<name>`, `n.<name>`). */
const measureLaps = (minMs: number) => {
  const laps: Laps = {
    counts: new Map(),
    last: performance.now(),
    ms: new Map(),
  };
  return {
    counters: () => {
      const counters: Record<string, number> = {};
      for (const [name, ms] of laps.ms) {
        if (ms >= minMs) {
          counters[`ms.${name}`] = Math.round(ms);
          const count = laps.counts.get(name);
          if (count !== undefined) {
            counters[`n.${name}`] = count;
          }
        }
      }
      return counters;
    },
    run: <T>(work: () => T): T => runLaps.run(laps, work),
  };
};

export { lap, measureLaps, newTraceId, parseTraceId, recordSpan, TRACE_HEADER };
