import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, join } from "node:path";

import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import { createCleanEnv, installMarkerShim, readMarkerLog } from "./clean-env";
import { pairPhone, readGateway } from "./pair-fixture";

// Clean-machine packaged onboarding verifier for both macOS (`Contents/Helpers/life`) and Windows (`life.exe`).
// Strictly separates:
//   1. Genuine packaged-tool flow (ZERO fakes, unmodified packaged binary under hostile clean-env):
//      app (unstarted) -> computer -> init (under hostile SSH-signing gitconfig + failing hook + decoy GIT_DIR)
//      -> data repo zero-remote check -> live gateway start -> real loopback pairing via pairPhone
//      -> authenticated /mcp reads (read_life_status, shipped iPhone paged reads, search)
//      -> clean gateway stop -> zero stale lock files -> fresh `app` restart confirms started=true & phonePaired=true.
//   2. Marker-verified synthetic provider flow (separate clean-env):
//      installs a real marker-emitting provider shim on PATH and drives Life's OWN `sign-in` command,
//      asserting `markers.jsonl` proves Life itself selected and executed the shim (never shadowed).

const AppOutput = z.object({
  phonePaired: z.boolean(),
  started: z.boolean(),
});

export interface PackagedOnboardingOptions {
  /** Base command to invoke the helper (e.g. `["/path/to/Contents/Helpers/life"]` or `["bun", "apps/server/src/agent-service/life-entry.ts"]`). */
  cmd: string[];
  /** Optional LIFE_CODE_DIR required by compiled Mac helper. */
  lifeCodeDir?: string;
  /** Also run the marker-verified synthetic provider shim proof through Life's own sign-in command. */
  syntheticProviders?: boolean;
}

export interface PackagedOnboardingReport {
  dataRepoHasZeroRemotes: boolean;
  genuinePassed: boolean;
  mcpReadsVerified: number;
  pairedAndPersisted: boolean;
  staleLockFiles: string[];
  syntheticLifeProviderMarkers: number;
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

/** Probes for 5 consecutive free loopback TCP ports (matching `LIFE_PORT` + 4) so tests never collide with a live Life host. */
async function pickFreePortBlock(): Promise<number> {
  const canBind = (port: number): Promise<boolean> =>
    new Promise((resolve) => {
      const server = createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => {
        server.close(() => resolve(true));
      });
    });

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const base = 49_500 + Math.floor(Math.random() * 12_000);
    let allFree = true;
    for (let offset = 0; offset < 5; offset += 1) {
      if (!(await canBind(base + offset))) {
        allFree = false;
        break;
      }
    }
    if (allFree) {
      return base;
    }
  }
  throw new Error(
    "could not find 5 consecutive free loopback ports for LIFE_PORT"
  );
}

/**
 * Runs the genuine packaged-tool onboarding suite (zero fakes, hostile git clean-env, real loopback pairing,
 * real `/mcp` reads, clean stop, zero stale locks, persisted restart) and optionally the marker-verified
 * synthetic provider suite driven through Life's own sign-in command. Never touches live user data or real accounts.
 */
export async function runPackagedOnboarding(
  options: PackagedOnboardingOptions
): Promise<PackagedOnboardingReport> {
  const clean = createCleanEnv({
    hostileGit: true,
    lifeCodeDir: options.lifeCodeDir,
  });
  const gatewayPort = await pickFreePortBlock();
  const runEnv: Record<string, string> = {
    ...clean.env,
    LIFE_PORT: String(gatewayPort),
  };
  try {
    // 1. Fresh machine before setup: started=false, phonePaired=false.
    const before = await runHelper(options.cmd, ["app"], runEnv);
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
    const comp = await runHelper(options.cmd, ["computer"], runEnv);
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
      runEnv
    );
    if (init.code !== 0) {
      throw new Error(
        `init failed under hostile git clean-env (${init.code}): ${init.stderr}\n${init.stdout}`
      );
    }

    // Verify data repo exists and has ZERO remotes directly from .git/config (works on stripped Windows PATH too).
    const gitConfigPath = join(clean.dataDir, ".git", "config");
    if (!existsSync(gitConfigPath)) {
      throw new Error("init did not create data repo .git/config");
    }
    const gitConfigText = readFileSync(gitConfigPath, "utf8");
    const dataRepoHasZeroRemotes = !/^\[remote\s/mu.test(gitConfigText);
    if (!dataRepoHasZeroRemotes) {
      throw new Error(`data repo remote invariant violated:\n${gitConfigText}`);
    }

    // 4. Start the real gateway, mint a pairing link, pair a loopback phone offline, and run real /mcp reads.
    const gatewayProc = Bun.spawn([...options.cmd, "gateway"], {
      env: runEnv,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
      windowsHide: true,
    });
    let mcpReadsVerified = 0;
    try {
      const pair = await runHelper(options.cmd, ["pair", "--link"], runEnv);
      const link = pair.stdout.trim();
      if (pair.code !== 0 || !link.startsWith("life://pair?")) {
        throw new Error(
          `pair --link failed (${pair.code}): ${pair.stderr || pair.stdout}`
        );
      }

      // Wait for the gateway to bind its HTTP + iroh loopback sockets.
      const bindDeadline = Date.now() + 20_000;
      let gw = await readGateway(link);
      while (!gw && Date.now() < bindDeadline) {
        if (gatewayProc.exitCode !== null) {
          const gwErr = await new Response(gatewayProc.stderr).text();
          throw new Error(
            `gateway exited early (${gatewayProc.exitCode}): ${gwErr}`
          );
        }
        await Bun.sleep(250);
        gw = await readGateway(link);
      }
      if (!gw) {
        throw new Error("gateway never bound loopback UDP sockets within 20s");
      }

      const phone = await pairPhone(link, gw.addresses);
      try {
        const calls: [string, Record<string, unknown>][] = [
          ["read_life_status", {}],
          ["read_registered_agents", { limit: 100 }],
          ["read_people_and_organizations", { limit: 100 }],
          ["read_instructions", { limit: 100 }],
          ["search", { query: "Avery" }],
        ];
        for (const [tool, args] of calls) {
          const reply = await phone.call(tool, args);
          if (
            reply.includes("Invalid arguments") ||
            reply.includes("Unknown argument")
          ) {
            throw new Error(`paired /mcp ${tool} rejected args: ${reply}`);
          }
          mcpReadsVerified += 1;
        }
      } finally {
        await phone.close();
      }
    } finally {
      gatewayProc.kill("SIGTERM");
      await Promise.race([gatewayProc.exited, Bun.sleep(5000)]);
      if (gatewayProc.exitCode === null) {
        gatewayProc.kill("SIGKILL");
        await gatewayProc.exited;
      }
    }

    // 5. Clean restart: zero stale lock files left in stateDir, and fresh `app` confirms started=true & phonePaired=true.
    const staleLockFiles = readdirSync(clean.stateDir).filter((name) =>
      name.endsWith(".lock")
    );
    if (staleLockFiles.length > 0) {
      throw new Error(
        `stale lock files left after clean gateway stop: ${staleLockFiles.join(", ")}`
      );
    }
    const after = await runHelper(options.cmd, ["app"], runEnv);
    if (after.code !== 0) {
      throw new Error(
        `app (after paired restart) failed (${after.code}): ${after.stderr}`
      );
    }
    const afterApp = AppOutput.parse(JSON.parse(after.stdout));
    const pairedAndPersisted = afterApp.started && afterApp.phonePaired;
    if (!pairedAndPersisted) {
      throw new Error(
        `expected started=true and phonePaired=true after restart, got ${JSON.stringify(afterApp)}`
      );
    }

    // 6. Optional separate marker-verified synthetic provider suite driven through Life's OWN sign-in command.
    let syntheticLifeProviderMarkers = 0;
    if (options.syntheticProviders === true) {
      const synthRoot = createCleanEnv({
        hostileGit: false,
        lifeCodeDir: options.lifeCodeDir,
      });
      try {
        const shimDir = join(synthRoot.root, "shims");
        const markerFile = join(synthRoot.root, "markers.jsonl");
        // Install a marker-emitting synthetic provider shim that reports signed-in auth status to Life's own `sign-in`.
        const providerBin = "claude";
        installMarkerShim(shimDir, providerBin, markerFile, {
          exitCode: 0,
          stdout: '{"loggedIn":true,"authMethod":"oauth"}\n',
        });
        const shimEnv = {
          ...synthRoot.env,
          PATH: `${shimDir}${delimiter}${synthRoot.env.PATH}`,
        };
        const signInRes = await runHelper(
          options.cmd,
          ["sign-in", providerBin],
          shimEnv,
          30_000
        );
        if (signInRes.code !== 0) {
          throw new Error(
            `Life sign-in ${providerBin} failed (${signInRes.code}): ${signInRes.stderr}\n${signInRes.stdout}`
          );
        }
        const markers = readMarkerLog(markerFile).filter(
          (m) => m.bin === providerBin
        );
        syntheticLifeProviderMarkers = markers.length;
        if (syntheticLifeProviderMarkers === 0) {
          throw new Error(
            `Life sign-in ${providerBin} did not execute synthetic shim (shadowed by another binary)`
          );
        }
      } finally {
        synthRoot.cleanup();
      }
    }

    return {
      dataRepoHasZeroRemotes,
      genuinePassed: true,
      mcpReadsVerified,
      pairedAndPersisted,
      staleLockFiles,
      syntheticLifeProviderMarkers,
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
