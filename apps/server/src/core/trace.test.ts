import { describe, expect, spyOn, test } from "bun:test";

import { newTraceId, parseTraceId, recordSpan, TRACE_HEADER } from "./trace";

const TRACE_HEX = /^[0-9a-f]{16}$/u;
const OVER_MAX_LEN = 33;
const TOO_LONG_HEX = "a".repeat(OVER_MAX_LEN);
const RAW_MS = 12.346;
const ROUNDED_MS = 12.35;
const ITEM_COUNT = 3;

describe("trace", (): void => {
  test("newTraceId generates 16 lowercase hex chars and parseTraceId validates header bounds", (): void => {
    const id = newTraceId();
    expect(TRACE_HEADER).toBe("x-life-trace-id");
    expect(id).toMatch(TRACE_HEX);
    expect(parseTraceId(id)).toBe(id);
    expect(parseTraceId("01234567")).toBe("01234567");
    expect(parseTraceId("0123456")).toBeUndefined();
    expect(parseTraceId(TOO_LONG_HEX)).toBeUndefined();
    expect(parseTraceId("01234567ZZZZ")).toBeUndefined();
    expect(parseTraceId(undefined)).toBeUndefined();
  });

  test("recordSpan logs rounded perf.span metadata without empty ids", async (): Promise<void> => {
    const logs = await import("./log");
    const logged = spyOn(logs, "log").mockImplementation(() => undefined);
    try {
      recordSpan("synthetic.op", RAW_MS, {
        counters: { count: ITEM_COUNT },
        ok: false,
        parentSpanId: "",
        spanId: "abcd1234",
        traceId: "12345678",
      });
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith("perf.span", {
        count: ITEM_COUNT,
        ms: ROUNDED_MS,
        ok: false,
        op: "synthetic.op",
        spanId: "abcd1234",
        traceId: "12345678",
      });
    } finally {
      logged.mockRestore();
    }
  });
});
