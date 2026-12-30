import { access, constants, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { LIFE_SKILLS, lifeSkillFileOf } from "../../core/paths";
import { embeddedT3Dir, WINDOWS, WINDOWS_SYSTEM } from "../../core/platform";
import { exec } from "../../core/proc";
import type { BrowserReadiness } from "../browser/browser-probe";
import { checkBrowserReadiness } from "../browser/browser-probe";
import { bundledBunPath } from "./host-platform";

export type { BrowserReadiness } from "../browser/browser-probe";

export type ToolHealth = "ok" | "unknown" | "project" | "desktop" | "skills";

interface ToolSpec {
  readonly bundledTool?: boolean;
  readonly name: string;
  readonly problem: ToolHealth;
  readonly script?: boolean;
}

const tools: readonly ToolSpec[] = [
  { bundledTool: true, name: "git", problem: "project" },
  { name: "node", problem: "project" },
  { name: "bun", problem: "project", script: true },
  { name: "npm", problem: "project", script: true },
  { name: "npx", problem: "project", script: true },
  { name: "pnpm", problem: "project", script: true },
  { name: "agent-desktop", problem: "desktop" },
];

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
    ...tools.map(
      async ({
        bundledTool = false,
        name,
        problem,
        script = false,
      }): Promise<ToolHealth> => {
        const file = bundledTool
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

export function installedBrowserReadiness():
  | Promise<BrowserReadiness>
  | BrowserReadiness {
  if (!IS_COMPILED_HELPER) {
    return "idle";
  }
  return checkBrowserReadiness();
}
