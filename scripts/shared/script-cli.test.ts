import { describe, expect, test as it } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  execSyncResult,
  firstScriptLine,
  parseScriptArgs,
  startScriptProcess,
  timedStep,
  withScratchDir,
} from "./script-cli";

describe("script-cli 1", () => {
  it("parseScriptArgs parses flags and positionals strictly", () => {
    const parsed = parseScriptArgs(
      {
        allowPositionals: true,
        options: {
          dry: { type: "boolean" },
          notes: { type: "string" },
        },
      },
      ["--dry", "--notes", "hello", "pos1"]
    );
    expect(parsed.values).toStrictEqual({ dry: true, notes: "hello" });
    expect(parsed.positionals).toStrictEqual(["pos1"]);
    expect(() =>
      parseScriptArgs({ options: { dry: { type: "boolean" } } }, ["--bogus"])
    ).toThrow();
  });
});

describe("script-cli 2", () => {
  it("withScratchDir creates and cleans up its temp directory even on throw", async () => {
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
});

describe("script-cli 3", () => {
  it("timedStep returns the step result and execSyncResult runs a command", async () => {
    const v = await timedStep("noop", () => Promise.resolve("done"));
    expect(v).toBe("done");
    const r = execSyncResult(["echo", "hi"]);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("hi");
  });
});

describe("script-cli 4", () => {
  it("script-process-lifecycle: readiness timeout kills its child; exit codes propagate", async () => {
    const child = startScriptProcess(
      ["bun", "-e", ["setInterval", "(()=>{}, 1000)"].join("")],
      {
        stdout: "pipe",
      }
    );
    await expect(firstScriptLine(child, 15)).rejects.toThrow("timed out");
    await child.exited;
    expect(child.killed).toBe(true);
    const ready = startScriptProcess(
      ["bun", "-e", "console.log('1234'); process.exit(3)"],
      { stdout: "pipe" }
    );
    expect(await firstScriptLine(ready)).toBe("1234");
    expect(await ready.exited).toBe(3);
  });
});
