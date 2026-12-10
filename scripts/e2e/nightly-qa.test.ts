import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastPassedDemoSha, readNightlyLog, shouldRunDemo } from "./nightly-qa";

const dir = mkdtempSync(join(tmpdir(), "nightly-qa-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

test("e2e:demo runs on first nightly or when phone, desk, or host code changed since last green demo", () => {
  expect(shouldRunDemo(null, [])).toBe(true);
  expect(
    shouldRunDemo("abc123", [
      "apps/server/src/memory/reads/words.ts",
      "docs/operations.md",
    ])
  ).toBe(false);
  expect(shouldRunDemo("abc123", ["apps/voice/apps/ios/Life/App.swift"])).toBe(
    true
  );
  expect(shouldRunDemo("abc123", ["apps/server/src/desk/life-entry.ts"])).toBe(
    true
  );
  expect(shouldRunDemo("abc123", ["apps/server/src/host/http/server.ts"])).toBe(
    true
  );
});

test("readNightlyLog and lastPassedDemoSha ignore malformed lines and find latest demo SHA", () => {
  const file = join(dir, "nightly.jsonl");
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
