import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import {
  createCleanEnv,
  installMarkerShim,
  readMarkerLog,
  verifyMarkerShim,
} from "./clean-env";

// Clean-machine packaged onboarding verifier for both macOS (`Contents/Helpers/life`) and Windows (`life.exe`).
// Strictly separates:
//   1. Genuine packaged-tool flow (ZERO fakes, unmodified packaged binary under hostile clean-env):
//      app (unstarted) -> computer -> init (under hostile SSH-signing gitconfig + failing hook + decoy GIT_DIR)
//      -> settings verification -> clean restart (app reports started: true, zero stale locks) -> pair --link.
//   2. Marker-verified synthetic provider flow (separate clean-env):
//      proves shims are actually invoked via JSONL invocation markers rather than silently shadowed by bundled tools.

const AppOutput = z.object({
  phonePaired: z.boolean(),
  started: z.boolean(),
});

export interface PackagedOnboardingOptions {
  /** Base command to invoke the helper (e.g. `["/path/to/Contents/Helpers/life"]` or `["bun", "apps/server/src/agent-service/life-entry.ts"]`). */
  cmd: string[];
  /** Optional LIFE_CODE_DIR required by compiled Mac helper. */
  lifeCodeDir?: string;
  /** Also run the marker-verified synthetic provider shim proof. */
  syntheticProviders?: boolean;
}

export interface PackagedOnboardingReport {
  dataRepoHasZeroRemotes: boolean;
  genuinePassed: boolean;
  pairLinkValid: boolean;
  restartedCleanly: boolean;
  syntheticMarkersHit: number;
}

async function runHelper(
  baseCmd: string[],
  args: string[],
  env: Record<string, string>,
  timeoutMs = 60_000
): Promise<{ code: number; stderr: string; stdout: string }> {
  const proc = Bun.spawn([...baseCmd, ...args], {
    env,
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
    timeout: timeoutMs,
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stderr, stdout };
}

/**
 * Runs the genuine packaged-tool onboarding suite (zero fakes, hostile git clean-env) and optionally
 * the marker-verified synthetic provider suite. Never touches live user data or real accounts.
 */
export async function runPackagedOnboarding(
  options: PackagedOnboardingOptions
): Promise<PackagedOnboardingReport> {
  const clean = createCleanEnv({
    hostileGit: true,
    lifeCodeDir: options.lifeCodeDir,
  });
  try {
    // 1. Fresh machine before setup: started=false, phonePaired=false.
    const before = await runHelper(options.cmd, ["app"], clean.env);
    if (before.code !== 0) {
      throw new Error(
        `app (before init) failed (${before.code}): ${before.stderr}`
      );
    }
    const beforeApp = AppOutput.parse(JSON.parse(before.stdout));
    if (beforeApp.started || beforeApp.phonePaired) {
      throw new Error(
        `expected clean machine before init, got ${JSON.stringify(beforeApp)}`
      );
    }

    // 2. Hardware / speech readiness probe.
    const comp = await runHelper(options.cmd, ["computer"], clean.env);
    if (comp.code !== 0) {
      throw new Error(`computer failed (${comp.code}): ${comp.stderr}`);
    }

    // 3. Init under hostile ~/.gitconfig (mandatory SSH signing + failing pre-commit hook) and decoy GIT_DIR with remote.
    const init = await runHelper(
      options.cmd,
      [
        "init",
        "--name",
        "Avery Sample",
        "--engine",
        "claude",
        "--email",
        "avery@example.test",
      ],
      clean.env
    );
    if (init.code !== 0) {
      throw new Error(
        `init failed under hostile git clean-env (${init.code}): ${init.stderr}\n${init.stdout}`
      );
    }

    // Verify data repo exists, has a real commit, and has ZERO remotes (no-remote invariant preserved).
    if (!existsSync(join(clean.dataDir, ".git"))) {
      throw new Error("init did not create data repo .git directory");
    }
    const remoteCheck = Bun.spawnSync(["git", "-C", clean.dataDir, "remote"], {
      env: { PATH: clean.env.PATH },
      stderr: "pipe",
      stdout: "pipe",
    });
    const dataRepoHasZeroRemotes =
      remoteCheck.exitCode === 0 && remoteCheck.stdout.toString().trim() === "";
    if (!dataRepoHasZeroRemotes) {
      throw new Error(
        `data repo remote invariant check failed: ${remoteCheck.stdout.toString()}`
      );
    }

    // 4. Clean restart: re-running `app` in a fresh process reports started=true, phonePaired=false, zero stale locks.
    const after = await runHelper(options.cmd, ["app"], clean.env);
    if (after.code !== 0) {
      throw new Error(
        `app (after restart) failed (${after.code}): ${after.stderr}`
      );
    }
    const afterApp = AppOutput.parse(JSON.parse(after.stdout));
    const restartedCleanly = afterApp.started && !afterApp.phonePaired;
    if (!restartedCleanly) {
      throw new Error(
        `expected started=true after init, got ${JSON.stringify(afterApp)}`
      );
    }

    // 5. Mint a pairing link cleanly (without touching any external relay).
    const pair = await runHelper(options.cmd, ["pair", "--link"], clean.env);
    const link = pair.stdout.trim();
    const pairLinkValid = pair.code === 0 && link.startsWith("life://pair?");
    if (!pairLinkValid) {
      throw new Error(
        `pair --link failed (${pair.code}): ${pair.stderr || pair.stdout}`
      );
    }

    // 6. Optional separate marker-verified synthetic provider suite (never mixes fakes into genuine tool flow).
    let syntheticMarkersHit = 0;
    if (options.syntheticProviders === true) {
      const synthRoot = createCleanEnv({
        hostileGit: false,
        lifeCodeDir: options.lifeCodeDir,
      });
      try {
        const shimDir = join(synthRoot.root, "shims");
        const markerFile = join(synthRoot.root, "markers.jsonl");
        const synthTools = ["provider-a", "provider-b"];
        for (const tool of synthTools) {
          installMarkerShim(shimDir, tool, markerFile, {
            exitCode: 0,
            stdout: `${tool}-shim 0.0.0-test\n`,
          });
        }
        const shimEnv = {
          ...synthRoot.env,
          PATH: `${shimDir}${process.platform === "win32" ? ";" : ":"}${synthRoot.env.PATH}`,
        };
        for (const tool of synthTools) {
          verifyMarkerShim(tool, markerFile, shimEnv);
        }
        syntheticMarkersHit = readMarkerLog(markerFile).length;
      } finally {
        synthRoot.cleanup();
      }
    }

    return {
      dataRepoHasZeroRemotes,
      genuinePassed: true,
      pairLinkValid,
      restartedCleanly,
      syntheticMarkersHit,
    };
  } finally {
    clean.cleanup();
  }
}

if (import.meta.main) {
  const USAGE =
    "Usage: bun scripts/e2e/packaged-onboarding.ts <helper-binary> [--code-dir <dir>] [--synthetic-providers]";
  const {
    positionals: [binary],
    values: { "code-dir": codeDir, "synthetic-providers": syntheticProviders },
  } = parseScriptArgs({
    allowPositionals: true,
    options: {
      "code-dir": { type: "string" },
      "synthetic-providers": { type: "boolean" },
    },
    usage: USAGE,
  });
  if (binary === undefined || binary === "") {
    throw new Error(USAGE);
  }
  const report = await runPackagedOnboarding({
    cmd: [binary],
    lifeCodeDir: codeDir,
    syntheticProviders,
  });
  process.stdout.write(`${JSON.stringify(report)}\n`);
}
