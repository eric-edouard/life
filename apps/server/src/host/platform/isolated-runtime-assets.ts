import { access, constants, lstat } from "node:fs/promises";
import { join } from "node:path";

import { embeddedT3Dir, WINDOWS } from "../../core/platform";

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
      requireExecutable ? constants.R_OK + constants.X_OK : constants.R_OK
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
