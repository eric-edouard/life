import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  execSyncResult,
  parseArgsOrThrow,
  timedStep,
  withScratchDir,
} from "./script-cli";

test("parseArgsOrThrow parses flags and positionals strictly", () => {
  const parsed = parseArgsOrThrow(
    {
      allowPositionals: true,
      options: {
        dry: { type: "boolean" },
        notes: { type: "string" },
      },
    },
    ["--dry", "--notes", "hello", "pos1"]
  );
  expect(parsed.values).toEqual({ dry: true, notes: "hello" });
  expect(parsed.positionals).toEqual(["pos1"]);
  expect(() =>
    parseArgsOrThrow({ options: { dry: { type: "boolean" } } }, ["--bogus"])
  ).toThrow();
});

test("withScratchDir creates and cleans up its temp directory even on throw", async () => {
  let seen = "";
  const result = await withScratchDir("life-script-cli-", (dir) => {
    seen = dir;
    writeFileSync(join(dir, "x.txt"), "ok");
    expect(existsSync(join(dir, "x.txt"))).toBe(true);
    return 42;
  });
  expect(result).toBe(42);
  expect(existsSync(seen)).toBe(false);

  let thrownDir = "";
  await expect(
    withScratchDir("life-script-cli-err-", (dir) => {
      thrownDir = dir;
      throw new Error("boom");
    })
  ).rejects.toThrow("boom");
  expect(existsSync(thrownDir)).toBe(false);
});

test("timedStep returns the step result and execSyncResult runs a command", async () => {
  const v = await timedStep("noop", async () => "done");
  expect(v).toBe("done");
  const r = execSyncResult(["echo", "hi"]);
  expect(r.code).toBe(0);
  expect(r.stdout.trim()).toBe("hi");
});
