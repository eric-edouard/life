import { expect, test } from "bun:test";
import { join } from "node:path";

import {
  IS_COMPILED_HELPER,
  isToolsFirstOnPath,
  windowsBundledGitBashOf,
  windowsBundledPathOf,
  windowsGitBashEnvValueOf,
} from "./helper-environment";
import { LIFE_CODE_DIR, selfCommandOf } from "./paths";

test("a starting PATH has the exe's tools first only when its first entry is that folder", () => {
  const tools = "C:\\Users\\someone\\AppData\\Local\\Life\\tools\\bin";
  expect(
    isToolsFirstOnPath(
      `${tools};C:\\Users\\someone\\AppData\\Local\\Life\\tools\\git\\cmd;C:\\Windows`,
      tools
    )
  ).toBe(true);
  expect(isToolsFirstOnPath(tools.toUpperCase(), tools)).toBe(true);
  expect(isToolsFirstOnPath(`C:\\Windows;${tools}`, tools)).toBe(false);
  expect(isToolsFirstOnPath("C:\\Windows", tools)).toBe(false);
  expect(isToolsFirstOnPath("", tools)).toBe(false);
  expect(isToolsFirstOnPath(undefined, tools)).toBe(false);
});

test("bundled Windows Git Bash resolves paths with spaces, heals stale overrides, and keeps usr\\bin last on PATH", () => {
  const appDir = "C:\\Users\\Sam Example\\AppData\\Local\\Life App\\current";
  const binBash = `${appDir}\\tools\\git\\bin\\bash.exe`;
  const usrBash = `${appDir}\\tools\\git\\usr\\bin\\bash.exe`;

  // Prefers tools\git\bin\bash.exe when both exist.
  expect(
    windowsBundledGitBashOf(appDir, (f) => f === binBash || f === usrBash)
  ).toBe(binBash);
  // Falls back to tools\git\usr\bin\bash.exe.
  expect(windowsBundledGitBashOf(appDir, (f) => f === usrBash)).toBe(usrBash);
  // Returns undefined when absent.
  expect(windowsBundledGitBashOf(appDir, () => false)).toBeUndefined();

  // Preserves valid user override, heals broken/missing override to bundled bash.exe.
  const customBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  expect(
    windowsGitBashEnvValueOf(
      customBash,
      appDir,
      (f) => f === customBash || f === binBash
    )
  ).toBe(customBash);
  expect(
    windowsGitBashEnvValueOf(
      "C:\\Deleted\\bash.exe",
      appDir,
      (f) => f === binBash
    )
  ).toBe(binBash);
  expect(
    windowsGitBashEnvValueOf(undefined, appDir, (f) => f === binBash)
  ).toBe(binBash);

  // PATH puts tools\bin and tools\git\cmd first and appends tools\git\usr\bin at the end (no System32 shadowing).
  const built = windowsBundledPathOf(
    appDir,
    "C:\\Windows\\System32;C:\\Windows"
  );
  expect(built.split(";")).toEqual([
    `${appDir}\\tools\\bin`,
    `${appDir}\\tools\\git\\cmd`,
    "C:\\Windows\\System32",
    "C:\\Windows",
    `${appDir}\\tools\\git\\usr\\bin`,
  ]);
  // Never duplicates usr\bin if already present (case-insensitive).
  expect(
    windowsBundledPathOf(appDir, `${appDir}\\TOOLS\\GIT\\USR\\BIN`).split(";")
  ).toEqual([
    `${appDir}\\tools\\bin`,
    `${appDir}\\tools\\git\\cmd`,
    `${appDir}\\TOOLS\\GIT\\USR\\BIN`,
  ]);
});

test("this same program runs with its arguments: the compiled exe, or a checkout's bun and Life's entry", () => {
  const command = selfCommandOf(["voice", "status"]);
  // The program itself, always: never a second copy of Life's code.
  expect(command[0]).toBe(process.execPath);
  // A checkout names its entry; the compiled exe carries it (`IS_COMPILED_HELPER`).
  expect(command.slice(1, -2)).toEqual(
    IS_COMPILED_HELPER
      ? []
      : [join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts")]
  );
  expect(command.slice(-2)).toEqual(["voice", "status"]);
});

test("an inherited TMPDIR that is gone falls back to the system's before anything makes a temp folder (1 Dec 2026)", () => {
  const run = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `await import(${JSON.stringify(join(LIFE_CODE_DIR, "apps/server/src/core/paths.ts"))}); const os = await import("node:os"); const fs = await import("node:fs"); console.log(fs.existsSync(os.tmpdir()))`,
    ],
    { env: { ...process.env, NODE_ENV: "test", TMPDIR: "/nonexistent/gone" } }
  );
  expect(run.stdout.toString().trim()).toBe("true");
});
