import { expect, test } from "bun:test";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "./clock";
import { linesOf } from "./file-lines";
import { LIFE_PROCESSES } from "./life-processes";
import { heapMarkOf, isTrimDue, LOG_DIR, log, logFileOf } from "./log";
import { errorOf, fromModel, setLogProcess } from "./log-line";

const lastLine = () =>
  JSON.parse(
    linesOf(join(LOG_DIR, logFileOf(clock().toISOString()))).at(-1) ?? "{}"
  );

const lastLogRecord = () =>
  z
    .record(z.string(), z.unknown())
    .parse(
      JSON.parse(
        linesOf(join(LOG_DIR, logFileOf(clock().toISOString()))).at(-1) ?? "{}"
      )
    );

test("a line is LogTape's: time, level, category and template first, then its fields; content fields dropped at any depth", () => {
  log("agent-service.runtime", {
    agent: "agent_1",
    nested: { body: "Ana's address", count: 2 },
    text: "Meet at noon",
    what: "turn",
  });
  const line = lastLine();
  expect(Object.keys(line).slice(0, 4)).toEqual([
    "time",
    "level",
    "category",
    "msg",
  ]);
  expect(line).toMatchObject({
    agent: "agent_1",
    category: ["life", "agent-service", "runtime"],
    kind: "agent-service.runtime",
    level: "info",
    msg: "agent-service runtime {what}",
    nested: { count: 2 },
  });
  expect(JSON.stringify(line)).not.toContain("Ana");
  expect(JSON.stringify(line)).not.toContain("noon");
});

test("a run's line is under its step; an error makes it an error, a refusal a warning", () => {
  log("run.error", { error: "boom", run: "r", step: "watch.today" });
  expect(lastLine()).toMatchObject({
    category: ["life", "watch", "today"],
    level: "error",
  });
  // regression case: chat-sync-errors-under-chat-sync
  log("run.error", { error: "boom", step: "chat-sync.join" });
  expect(lastLine()).toMatchObject({
    category: ["life", "chat-sync", "join"],
    level: "error",
  });
  // regression case: gateway-and-voice-errors-under-their-own-name. A new process is in the table, so it is held to this.
  for (const { name } of LIFE_PROCESSES) {
    log("run.error", { error: "boom", step: `${name}.secrets` });
    expect(lastLine()).toMatchObject({ category: ["life", name, "secrets"] });
  }
  log("run.end", { ms: 3, step: "persona" });
  expect(lastLine()).toMatchObject({
    category: ["life", "memory", "persona"],
    msg: "run end in {ms}",
  });
  log("mcp.call", { refused: "not_done", tool: "read_day" });
  expect(lastLine()).toMatchObject({
    category: ["life", "mcp", "read_day"],
    level: "warn",
  });
});

test("a model's error keeps its type only; Life's own its first line", () => {
  const model = fromModel(new Error("served by a host: Ana said hi"));
  expect(errorOf(model)).toEqual({ error: "Error", errorType: "Error" });
  expect(errorOf(new TypeError("no such file: x.json\nat line 3"))).toEqual({
    error: "no such file: x.json",
    errorType: "TypeError",
  });
});

test("`time` and `kind` are the writer's: a caller's own are overwritten or kept aside", () => {
  log("agent-service.runtime", { kind: "mic", time: "caller-chosen" });
  expect(lastLine()).toMatchObject({
    fieldKind: "mic",
    kind: "agent-service.runtime",
  });
  expect(lastLine().time).not.toBe("caller-chosen");
  expect(errorOf(fromModel("a thrown string, quoting Ana"))).toEqual({
    error: "Error",
    errorType: "Error",
  });
});

test("a heap that moved 100 MB from its mark, up or down, is logged and becomes the mark", () => {
  expect(heapMarkOf(200, 299)).toEqual([200, false]);
  expect(heapMarkOf(200, 300)).toEqual([300, true]);
  expect(heapMarkOf(300, 201)).toEqual([300, false]);
  expect(heapMarkOf(300, 120)).toEqual([120, true]);
});

test("a heap is trimmed from 100 MB, capping garbage headroom at 100 MB above what the last trim left alive", () => {
  expect(isTrimDue(99, 0)).toBe(false);
  expect(isTrimDue(100, 13)).toBe(true);
  expect(isTrimDue(570, 560)).toBe(false);
  expect(isTrimDue(659, 560)).toBe(false);
  expect(isTrimDue(660, 560)).toBe(true);
});

test("bloated RSS triggers a trim even after incremental GC dropped heapUsed, without looping on native RSS", () => {
  // Incremental GC dropped heap to 217 MB, but OS RSS stayed pinned at 1958 MB (above heap+100 and leftRss+100).
  expect(isTrimDue(217, 217, 1958, 300)).toBe(true);
  // Large live heap still trims RSS bloat at +100 MB instead of waiting for 2*heap.
  expect(isTrimDue(500, 500, 649, 550)).toBe(false);
  expect(isTrimDue(500, 500, 650, 550)).toBe(true);
  // Small process stays quiet.
  expect(isTrimDue(40, 40, 150, 0)).toBe(false);
  // Native/SQLite RSS that survived the last trim does not re-trigger until it grows another 100 MB.
  expect(isTrimDue(60, 60, 500, 500)).toBe(false);
  expect(isTrimDue(60, 60, 599, 500)).toBe(false);
  expect(isTrimDue(60, 60, 600, 500)).toBe(true);
  // Worker threads pass rssMb=0 so process-wide RSS never triggers worker GC storms; worker heapMb still trims.
  expect(isTrimDue(40, 40, 0, 0)).toBe(false);
  expect(isTrimDue(150, 40, 0, 0)).toBe(true);
});

test("log lines carry pid and optional safe process attribution without leaking free-text arguments", () => {
  try {
    setLogProcess("watch");
    log("source.read", { ok: false, source: "contacts" });
    const withProc = lastLogRecord();
    expect(Object.keys(withProc).slice(0, 4)).toEqual([
      "time",
      "level",
      "category",
      "msg",
    ]);
    expect(withProc.pid).toBe(process.pid);
    expect(withProc.proc).toBe("watch");

    // Unsafe / free-text tokens are dropped instead of written to the log.
    setLogProcess("ask my secret question");
    log("source.read", { ok: true, source: "contacts" });
    const withoutProc = lastLogRecord();
    expect(withoutProc.pid).toBe(process.pid);
    expect(withoutProc.proc).toBeUndefined();
  } finally {
    setLogProcess(undefined);
  }
});
