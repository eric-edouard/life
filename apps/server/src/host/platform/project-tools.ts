import { access, constants, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { findChrome } from "../../core/chrome";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { LIFE_SKILLS, lifeSkillFileOf } from "../../core/paths";
import { embeddedT3Dir, WINDOWS, WINDOWS_SYSTEM } from "../../core/platform";
import { exec } from "../../core/proc";
import { bundledBunPath } from "./host-platform";

export type ToolHealth =
  | "ok"
  | "unknown"
  | "project"
  | "web"
  | "desktop"
  | "skills";

const tools = {
  git: "project",
  node: "project",
  bun: "project",
  npm: "project",
  npx: "project",
  pnpm: "project",
  playwriter: "web",
  "agent-desktop": "desktop",
} as const;

// Probe only the installed files. Never pick up the owner's shell, project config, tokens or global tools.
export async function checkProjectTools(
  dir: string,
  helper: string,
  skillFile = lifeSkillFileOf,
  timeout = 2000
): Promise<ToolHealth> {
  const bin = join(dir, "bin");
  const env = {
    DO_NOT_TRACK: "1",
    LIFE_BUN: helper,
    PATH: WINDOWS ? `${bin};${WINDOWS_SYSTEM}` : `${bin}:/usr/bin:/bin`,
    PLAYWRITER_TELEMETRY: "0",
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
    ...(WINDOWS && { SystemRoot: process.env.SystemRoot }),
  };
  const checks = await Promise.all([
    ...LIFE_SKILLS.map(async ([name]): Promise<ToolHealth> => {
      const file = await readFile(skillFile(name), "utf8").catch(() => "");
      return file.split(/\r?\n/u).includes(`name: ${name}`) &&
        /\n---\r?\n\s*\S/u.test(file)
        ? "ok"
        : "skills";
    }),
    ...Object.entries(tools).map(
      async ([name, problem]): Promise<ToolHealth> => {
        const script =
          name !== "node" && name !== "agent-desktop" && name !== "git";
        const file =
          name === "git"
            ? join(dirname(helper), "tools", WINDOWS ? "git/cmd" : "bin", name)
            : join(bin, name);
        if (WINDOWS && script) {
          try {
            await access(file, constants.R_OK);
          } catch {
            return problem;
          }
        }
        if (!WINDOWS && name === "agent-desktop") {
          try {
            await access(
              join(bin, "agent-desktop-macos-helper"),
              constants.X_OK
            );
          } catch {
            return problem;
          }
        }
        const cmd =
          WINDOWS && script
            ? [
                join(WINDOWS_SYSTEM, "cmd.exe"),
                "/d",
                "/c",
                `${name}.cmd`,
                "--version",
              ]
            : [WINDOWS ? `${file}.exe` : file, "--version"];
        const result = await exec(cmd, { cwd: bin, env, timeout });
        if (result.timedOut) {
          return "unknown";
        }
        return result.code === 0 && /\d+\.\d+\.\d+/u.test(result.stdout)
          ? "ok"
          : problem;
      }
    ),
  ]);
  return (
    checks.find((v) => v !== "ok" && v !== "unknown") ??
    (checks.includes("unknown") ? "unknown" : "ok")
  );
}

export function installedToolHealth(): Promise<ToolHealth> | ToolHealth {
  if (!IS_COMPILED_HELPER) {
    return "ok";
  }
  const dir = embeddedT3Dir();
  return dir !== undefined
    ? checkProjectTools(dir, bundledBunPath())
    : "project";
}

export type BrowserConnection =
  | "connected"
  | "disconnected"
  | "not_applicable"
  | "unknown";

/** Layer 4 check: whether Chrome is attached to Life's Playwriter relay (distinct from Playwriter being installed). */
export async function checkBrowserConnection(
  dir: string,
  helper: string,
  timeout = 1500
): Promise<BrowserConnection> {
  if (findChrome() === undefined) {
    return "not_applicable";
  }
  const bin = join(dir, "bin");
  const env = {
    DO_NOT_TRACK: "1",
    LIFE_BUN: helper,
    PATH: WINDOWS ? `${bin};${WINDOWS_SYSTEM}` : `${bin}:/usr/bin:/bin`,
    PLAYWRITER_TELEMETRY: "0",
    ...(WINDOWS && { SystemRoot: process.env.SystemRoot }),
  };
  const cmd = WINDOWS
    ? [
        join(WINDOWS_SYSTEM, "cmd.exe"),
        "/d",
        "/c",
        "playwriter.cmd",
        "browser",
        "list",
      ]
    : [join(bin, "playwriter"), "browser", "list"];
  const result = await exec(cmd, { cwd: bin, env, timeout });
  if (result.timedOut) {
    return "unknown";
  }
  if (result.code !== 0) {
    return "disconnected";
  }
  const out = result.stdout.trim();
  return out === "" || /\bno\b.*(?:browser|connected)/iu.test(out)
    ? "disconnected"
    : "connected";
}

export function installedBrowserConnection():
  | Promise<BrowserConnection>
  | BrowserConnection {
  if (!IS_COMPILED_HELPER) {
    return "not_applicable";
  }
  const dir = embeddedT3Dir();
  return dir !== undefined
    ? checkBrowserConnection(dir, process.execPath)
    : "not_applicable";
}
