import { describe, expect, test as it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { testWorkspace } from "../shared/test-workspace";
import {
  hasNightlyFailedAt,
  lastPassedDemoSha,
  readNightlyLog,
  shouldRunDemo,
} from "./nightly-qa";

describe("nightly-qa 1", () => {
  it("e2e:demo runs on first nightly or when phone, desk, or host code changed since last green demo", () => {
    expect(shouldRunDemo(null, [])).toBe(true);
    expect(
      shouldRunDemo("abc123", [
        "apps/server/src/memory/reads/words.ts",
        "docs/operations.md",
      ])
    ).toBe(false);
    expect(shouldRunDemo("abc123", ["apps/ios/Life/App.swift"])).toBe(true);
    expect(
      shouldRunDemo("abc123", ["apps/server/src/desk/life-entry.ts"])
    ).toBe(true);
    expect(
      shouldRunDemo("abc123", ["apps/server/src/host/http/server.ts"])
    ).toBe(true);
  });
});

describe("nightly-qa 2", () => {
  it("readNightlyLog and lastPassedDemoSha ignore malformed lines and find latest demo SHA", () => {
    using ws = testWorkspace();
    const file = join(ws.path, "nightly.jsonl");
    writeFileSync(
      file,
      [
        JSON.stringify({
          at: "2026-12-08T03:30:00Z",
          demoSha: "aaa111",
          ok: true,
          sha: "aaa111",
          steps: {},
        }),
        "not-json",
        JSON.stringify({
          at: "2026-12-09T03:30:00Z",
          ok: true,
          sha: "bbb222",
          steps: {},
        }),
      ].join("\n")
    );
    const records = readNightlyLog(file);
    expect(records).toHaveLength(2);
    expect(lastPassedDemoSha(records)).toBe("aaa111");
  });
});

describe("nightly-qa 3", () => {
  it("release-exact-sha-e2e-required: only the latest same-SHA nightly failure vetoes release", () => {
    const record = (sha: string, isOk: boolean) => ({
      sha,
      ok: isOk,
      at: "2030-01-01",
      steps: {},
    });
    expect(hasNightlyFailedAt([], "a")).toBe(false);
    expect(hasNightlyFailedAt([record("b", false)], "a")).toBe(false);
    expect(
      hasNightlyFailedAt([record("a", true), record("a", false)], "a")
    ).toBe(true);
    expect(
      hasNightlyFailedAt([record("a", false), record("a", true)], "a")
    ).toBe(false);
  });
});
