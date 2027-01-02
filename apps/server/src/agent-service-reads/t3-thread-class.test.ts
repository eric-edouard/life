import { describe, expect, test } from "bun:test";

import {
  ISOLATED_MAIN_THREAD,
  ISOLATED_READS_THREAD,
  isIsolatedThread,
  isIsolatedThreadOfKind,
  isMainThread,
  isNoToolsThread,
  isPluginChatThread,
  isPluginReadsThread,
  isReadsThread,
  isRefusedNativeThread,
  isValidIsolatedThreadId,
  MAIN_THREAD,
  makeIsolatedThreadId,
  makeT3ThreadId,
  NO_TOOLS_THREAD,
  parseT3ThreadKind,
  PLUGIN_READS_THREAD,
  READS_THREAD,
  READS_THREAD_PREFIXES,
  type T3ThreadKind,
} from "./t3-thread-class";

describe("t3-thread-class", () => {
  test("round-trips every T3ThreadKind through makeT3ThreadId and parseT3ThreadKind", () => {
    const kinds: T3ThreadKind[] = [
      "worker",
      "main",
      "reads",
      "plugin_reads",
      "no_tools",
      "isolated_main",
      "isolated_reads",
      "isolated_worker",
    ];
    for (const kind of kinds) {
      const id = makeT3ThreadId(kind, "abc_123");
      expect(parseT3ThreadKind(id)).toBe(kind);
    }
  });

  test("classifies predicates accurately and fails closed for native owner turns", () => {
    expect(isMainThread(`${MAIN_THREAD}1`)).toBe(true);
    expect(isMainThread(`${ISOLATED_MAIN_THREAD}1`)).toBe(true);
    expect(isMainThread("worker-1")).toBe(false);

    expect(isReadsThread(`${READS_THREAD}1`)).toBe(true);
    expect(isReadsThread(`${PLUGIN_READS_THREAD}1`)).toBe(true);
    expect(isReadsThread(`${ISOLATED_READS_THREAD}1`)).toBe(true);
    expect(isReadsThread(`${NO_TOOLS_THREAD}1`)).toBe(false);

    expect(isPluginChatThread(`${PLUGIN_READS_THREAD}1`)).toBe(true);
    expect(isPluginChatThread(`${NO_TOOLS_THREAD}1`)).toBe(true);
    expect(isPluginChatThread(`${READS_THREAD}1`)).toBe(false);
    expect(isPluginReadsThread(`${PLUGIN_READS_THREAD}1`)).toBe(true);
    expect(isNoToolsThread(`${NO_TOOLS_THREAD}1`)).toBe(true);

    expect(isIsolatedThread(makeIsolatedThreadId("worker", "abc"))).toBe(true);
    expect(isIsolatedThread(null)).toBe(false);
    expect(isIsolatedThread("worker-1")).toBe(false);

    expect(isValidIsolatedThreadId("life-isolated-main-abc_1")).toBe(true);
    expect(isValidIsolatedThreadId("life-isolated-other-abc")).toBe(false);
    expect(isValidIsolatedThreadId("life-isolated-worker-bad/path")).toBe(
      false
    );
    expect(isIsolatedThreadOfKind("life-isolated-reads-x", "reads")).toBe(true);
    expect(isIsolatedThreadOfKind("life-isolated-reads-x", "main")).toBe(false);

    expect(isRefusedNativeThread("worker-1")).toBe(false);
    for (const refused of [
      `${MAIN_THREAD}1`,
      `${READS_THREAD}1`,
      `${PLUGIN_READS_THREAD}1`,
      `${NO_TOOLS_THREAD}1`,
      `${ISOLATED_MAIN_THREAD}1`,
      `${ISOLATED_READS_THREAD}1`,
      makeIsolatedThreadId("worker", "1"),
      "life-isolated-unknown-1",
    ]) {
      expect(isRefusedNativeThread(refused)).toBe(true);
    }

    expect(READS_THREAD_PREFIXES).toEqual([
      READS_THREAD,
      ISOLATED_READS_THREAD,
      NO_TOOLS_THREAD,
    ]);
  });
});
