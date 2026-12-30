import { access, constants, lstat } from "node:fs/promises";
import { join } from "node:path";

import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import { selectionOf } from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import { embeddedT3Dir, WINDOWS } from "../../core/platform";
import { notDone } from "../../core/refused";
import { readOpenRouterKey } from "../../core/secret";
import type { Settings } from "../../core/settings";
import { isAgentServiceOn } from "../../core/settings";
import * as runtimeAuth from "../../models/runtime-auth";

export interface IsolatedModelRoute {
  isCurrent: () => boolean;
}

export interface IsolatedPreflightSnapshot {
  readonly routes: readonly IsolatedModelRoute[];
  readonly snapshot: Settings;
}

export interface IsolatedAssetsCheckOptions {
  dir?: string | undefined;
  sandboxExecPath?: string;
  windows?: boolean;
}

export type IsolatedAssetsCheckResult =
  | { ok: true }
  | { missing: string; ok: false };

const isRegularFile = async (
  path: string,
  requireExecutable = false
): Promise<boolean> => {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) return false;
    await access(
      path,
      requireExecutable ? constants.R_OK | constants.X_OK : constants.R_OK
    );
    return true;
  } catch {
    return false;
  }
};

/** Verifies the packaged isolated-pi runtime layout under `embeddedT3Dir()` on both macOS and Windows. */
export async function checkIsolatedRuntimeAssets(
  opts?: IsolatedAssetsCheckOptions
): Promise<IsolatedAssetsCheckResult> {
  const dir = opts && "dir" in opts ? opts.dir : embeddedT3Dir();
  if (dir === undefined || dir === "") {
    return { missing: "embeddedT3Dir", ok: false };
  }
  const windows = opts?.windows ?? WINDOWS;
  const sandboxExecPath = opts?.sandboxExecPath ?? "/usr/bin/sandbox-exec";

  const requiredFiles: readonly {
    exec?: boolean;
    path: string;
    rel: string;
  }[] = [
    {
      exec: !windows,
      path: join(dir, "bin", windows ? "node.exe" : "node"),
      rel: windows ? "bin/node.exe" : "bin/node",
    },
    {
      path: join(dir, "isolated-pi", windows ? "windows.mjs" : "mac.mjs"),
      rel: windows ? "isolated-pi/windows.mjs" : "isolated-pi/mac.mjs",
    },
    {
      path: join(dir, "isolated-pi", "extension.mjs"),
      rel: "isolated-pi/extension.mjs",
    },
    {
      path: join(dir, "isolated-pi", "transport.mjs"),
      rel: "isolated-pi/transport.mjs",
    },
    {
      path: join(
        dir,
        "isolated-pi",
        "node_modules",
        "@earendil-works",
        "pi-coding-agent",
        "package.json"
      ),
      rel: "isolated-pi/node_modules/@earendil-works/pi-coding-agent/package.json",
    },
    {
      path: join(
        dir,
        "isolated-pi",
        "node_modules",
        "@earendil-works",
        "pi-coding-agent",
        "dist",
        "bundle",
        "cli.js"
      ),
      rel: "isolated-pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
    },
    {
      path: join(dir, "isolated-pi", "node_modules", "jiti", "package.json"),
      rel: "isolated-pi/node_modules/jiti/package.json",
    },
    {
      path: join(dir, "isolated-pi", "node_modules", "jiti", "LICENSE"),
      rel: "isolated-pi/node_modules/jiti/LICENSE",
    },
    ...(windows
      ? [
          {
            path: join(dir, "isolated-pi", "supervisor.exe"),
            rel: "isolated-pi/supervisor.exe",
          },
        ]
      : []),
  ];

  for (const item of requiredFiles) {
    if (!(await isRegularFile(item.path, item.exec === true))) {
      return { missing: item.rel, ok: false };
    }
  }

  if (!windows) {
    try {
      await access(sandboxExecPath, constants.X_OK);
    } catch {
      return { missing: sandboxExecPath, ok: false };
    }
  }

  return { ok: true };
}

/** Testable boundary for `models/runtime-auth`'s `readIsolatedModel` and runtime asset checks. */
export const isolatedPreflightDeps = {
  checkAssets: (): Promise<IsolatedAssetsCheckResult> =>
    checkIsolatedRuntimeAssets(),
  readIsolatedModel: async (
    model: string
  ): Promise<IsolatedModelRoute | undefined> => {
    const fn = (
      runtimeAuth as {
        readIsolatedModel?: (
          id: string
        ) => Promise<IsolatedModelRoute | undefined>;
      }
    ).readIsolatedModel;
    if (typeof fn !== "function") {
      return undefined;
    }
    return await fn(model);
  },
};

/**
 * Preflights enabling Isolated mode: requires Run agents on, Life's OpenRouter key, packaged isolated runtime assets,
 * a fresh (< 1 min) T3 agent catalog, signed-in Pi instance + exact OpenRouter model for both default agents and Ask
 * Life, and live route verification through `models/runtime-auth`'s `readIsolatedModel`.
 */
export async function preflightIsolatedAccess(
  current: Settings
): Promise<IsolatedPreflightSnapshot> {
  if (!isAgentServiceOn(current)) {
    throw notDone("Turn on Run agents in Settings before choosing Isolated.");
  }
  if (readOpenRouterKey() === undefined) {
    throw notDone(
      "Connect OpenRouter on your computer before choosing Isolated."
    );
  }
  const assets = await isolatedPreflightDeps.checkAssets();
  if (!assets.ok) {
    throw notDone(
      `Isolated runtime assets are not ready on this computer (missing ${assets.missing}). Update or reinstall Life and try again.`
    );
  }
  const choices = readAgentChoices();
  const age =
    choices === undefined
      ? Number.NaN
      : clock().getTime() - Date.parse(choices.at);
  if (choices === undefined || !(age >= 0 && age < MIN)) {
    throw notDone(
      "Agent model choices are not up to date yet. Wait a moment and try again, or open AI models to pick an available OpenRouter model."
    );
  }

  const targets = [
    { label: "agents", sel: selectionOf({}) },
    { label: "Ask Life", sel: selectionOf({ role: "main" }) },
  ] as const;

  const bareModels = new Set<string>();
  for (const { label, sel } of targets) {
    const subject = label === "agents" ? "Agents" : "Ask Life";
    if (!sel) {
      throw notDone(
        `Choose an available OpenRouter model for ${label} in AI models before choosing Isolated.`
      );
    }
    const instance = choices.instances.find(
      (i) => i.instanceId === sel.instanceId
    );
    if (instance?.driver !== "pi") {
      throw notDone(
        `${subject} must use a signed-in OpenRouter account in AI models before choosing Isolated.`
      );
    }
    if (
      typeof sel.model !== "string" ||
      !sel.model.startsWith("openrouter/") ||
      !instance.models.some((m) => m.id === sel.model)
    ) {
      throw notDone(
        `Choose an available OpenRouter model for ${label} in AI models before choosing Isolated.`
      );
    }
    const bareId = sel.model.slice("openrouter/".length);
    if (bareId.length === 0) {
      throw notDone(
        `Choose an available OpenRouter model for ${label} in AI models before choosing Isolated.`
      );
    }
    bareModels.add(bareId);
  }

  const routes: IsolatedModelRoute[] = [];
  for (const bareId of bareModels) {
    const route = await isolatedPreflightDeps.readIsolatedModel(bareId);
    if (!route?.isCurrent()) {
      throw notDone(
        "Your selected OpenRouter model is not supported for Isolated mode right now. Open AI models to pick an available OpenRouter model, or try again."
      );
    }
    routes.push(route);
  }

  return { routes, snapshot: current };
}

/** Synchronous recheck under `setSettings`'s writer lock: refuses stale settings, credentials, or routes. */
export function assertIsolatedPreflightCurrent(
  preflight: IsolatedPreflightSnapshot,
  now: Settings
): void {
  if (!Bun.deepEquals(now, preflight.snapshot, true)) {
    throw notDone("Settings changed while checking Isolated mode. Try again.");
  }
  if (readOpenRouterKey() === undefined) {
    throw notDone(
      "OpenRouter credentials changed while checking Isolated mode. Reconnect OpenRouter and try again."
    );
  }
  if (preflight.routes.some((route) => !route.isCurrent())) {
    throw notDone(
      "Your OpenRouter model route changed while checking Isolated mode. Open AI models and try again."
    );
  }
}
