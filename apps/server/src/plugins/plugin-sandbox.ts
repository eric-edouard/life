import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parentPort } from "node:worker_threads";
import type { Worker } from "node:worker_threads";

import { MODEL_ENV } from "../core/cli-env";
import { pathInside } from "../core/path-inside";
import { allowlistEnv, forceStopGroup } from "../core/proc";
import type { PluginManifest } from "./contract";

// Include children still initializing and groups whose leader closed stdout.
export const groupedChildren = new Map<number, Worker | undefined>();
const activeRunDirs = new Map<string, Worker | undefined>();

export function cleanupRunDir(dir: string | undefined) {
  if (dir === undefined) return;
  if (activeRunDirs.delete(dir))
    parentPort?.postMessage({ runDir: dir, started: false }, []);
  try {
    rmSync(dir, { force: true, maxRetries: 3, recursive: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

export function forgetChild(pid: number) {
  if (groupedChildren.delete(pid))
    parentPort?.postMessage({ groupedChild: pid, started: false }, []);
}

function forceStop(pid: number) {
  forceStopGroup(pid);
  forgetChild(pid);
}

process.once("exit", () => {
  for (const pid of groupedChildren.keys()) forceStop(pid);
  for (const dir of [...activeRunDirs.keys()]) cleanupRunDir(dir);
});

// Worker teardown can skip its exit hook and any pending kill timer.
export function trackWorkerChildren(worker: Worker) {
  worker.on(
    "message",
    (message: {
      groupedChild?: number;
      runDir?: string;
      started?: boolean;
    }) => {
      const pid = message.groupedChild;
      if (pid !== undefined) {
        if (message.started === true) groupedChildren.set(pid, worker);
        else if (groupedChildren.get(pid) === worker) forgetChild(pid);
      }
      const dir = message.runDir;
      if (dir !== undefined) {
        if (message.started === true) activeRunDirs.set(dir, worker);
        else if (activeRunDirs.get(dir) === worker) activeRunDirs.delete(dir);
      }
    }
  );
  worker.once("exit", () => {
    for (const [pid, owner] of groupedChildren)
      if (owner === worker) forceStop(pid);
    for (const [dir, owner] of activeRunDirs)
      if (owner === worker) cleanupRunDir(dir);
  });
}

export function resolveCommand(
  command: readonly string[],
  realPluginDir: string
): string[] {
  const [cmd0, ...rest] = command;
  if (cmd0 === undefined) {
    throw new Error("plugin command must not be empty");
  }
  if (isAbsolute(cmd0) || /[/\\:]/.test(cmd0)) {
    const resolved = resolve(realPluginDir, cmd0);
    const preRel = pathInside(realPluginDir, resolved);
    if (preRel === null || preRel === "") {
      throw new Error(`command "${cmd0}" escapes plugin folder`);
    }
    const realCmd = realpathSync(resolved);
    const rel = pathInside(realPluginDir, realCmd);
    if (rel === null || rel === "") {
      throw new Error(`command "${cmd0}" escapes plugin folder`);
    }
    return [realCmd, ...rest];
  }
  return [cmd0, ...rest];
}

export function buildPluginEnv(
  manifest: PluginManifest,
  dataDir: string,
  storedSecrets: Record<string, string>
): Record<string, string | undefined> {
  const declaredSecrets = manifest.permissions?.secrets ?? [];
  const overrides: Record<string, string> = {
    LIFE_PLUGIN_ID: manifest.id,
    ...(manifest.permissions?.dataDir === false
      ? {}
      : { LIFE_PLUGIN_DATA_DIR: dataDir }),
  };
  if (declaredSecrets.length > 0) {
    for (const key of declaredSecrets) {
      if (
        process.env[key] === undefined &&
        Object.hasOwn(storedSecrets, key) &&
        storedSecrets[key] !== undefined
      ) {
        overrides[key] = storedSecrets[key];
      }
    }
  }
  return allowlistEnv([...MODEL_ENV, ...declaredSecrets], overrides);
}

export function prepareRunDir(
  id: string,
  realPluginDir: string,
  resolvedCmd: readonly string[]
): { cmd: string[]; cwd: string; runDir: string } {
  const runDir = realpathSync(
    mkdtempSync(join(tmpdir(), `life-plugin-${id}-`))
  );
  try {
    cpSync(realPluginDir, runDir, { recursive: true });
  } catch (error) {
    cleanupRunDir(runDir);
    throw error;
  }
  activeRunDirs.set(runDir, undefined);
  parentPort?.postMessage({ runDir, started: true }, []);
  const [cmd0, ...rest] = resolvedCmd;
  const rel = cmd0 === undefined ? null : pathInside(realPluginDir, cmd0);
  const cmd =
    cmd0 !== undefined && rel !== null && rel !== ""
      ? [join(runDir, rel), ...rest]
      : [...resolvedCmd];
  return { cmd, cwd: runDir, runDir };
}
