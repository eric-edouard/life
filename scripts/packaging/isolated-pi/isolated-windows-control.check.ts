import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";

// Fixture content only. Never invoke this from a Life turn.
export function unrestricted(
  work: string,
  runtime: string,
  selection: string[] = []
) {
  const exe = join(runtime, "node.exe");
  assert.ok(fs.statSync(exe).isFile());
  const env: NodeJS.ProcessEnv = {
    SystemRoot: process.env.SystemRoot ?? "",
    SystemDrive: process.env.SystemDrive,
    windir: process.env.SystemRoot ?? "",
    PI_OFFLINE: "1",
    NODE_DISABLE_COMPILE_CACHE: "1",
  };
  for (const k of [
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "TMP",
    "TEMP",
    "PI_CODING_AGENT_DIR",
  ])
    env[k] = work;
  return spawn(
    exe,
    [
      "--preserve-symlinks",
      "--preserve-symlinks-main",
      join(
        runtime,
        "node_modules",
        "@earendil-works",
        "pi-coding-agent",
        "dist",
        "bundle",
        "cli.js"
      ),
      ...selection,
      "--mode",
      "rpc",
      "--offline",
      "--no-session",
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--no-approve",
      "--no-builtin-tools",
      "--extension",
      join(runtime, "extension.mjs"),
    ],
    {
      cwd: work,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe", "overlapped"],
      timeout: 30000,
    }
  ) as import("node:child_process").ChildProcessWithoutNullStreams;
}
