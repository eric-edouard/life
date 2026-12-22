import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, delimiter, dirname, join, resolve } from "node:path";

import { z } from "zod";

import { realTime } from "../../apps/server/src/core/clock";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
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

const ComputerOutput = z.object({
  capable: z.boolean().optional(),
  speech: z.union([z.boolean(), z.record(z.string(), z.unknown())]).optional(),
});

export interface OnboardingTimingMetrics {
  /** Whether the local gateway process remained alive after serving the authenticated /mcp reads. */
  gatewayAliveAfterMcpReads: boolean;
  /** Elapsed time from clean-env helper start until initial `app` + `computer` probes succeed. */
  launchToFirstActionMs: number;
  /** Elapsed time from start through hostile-git `init` and confirmed loopback phone pairing. */
  launchToPairMs: number;
  /** Elapsed time from pairing completion until the first authenticated `/mcp` `read_life_status` reply. */
  pairToFirstStatusReadMs: number;
}

export interface PackagedOnboardingOptions {
  /** Base command to invoke the helper (e.g. `["/path/to/Contents/Helpers/life"]` or `["bun", "apps/server/src/agent-service/life-entry.ts"]`). */
  cmd: string[];
  /** Optional LIFE_CODE_DIR required by the compiled life helper. */
  lifeCodeDir?: string;
  /** Also run the marker-verified synthetic provider shim proof through Life's own sign-in command. */
  syntheticProviders?: boolean;
}

export interface PackagedOnboardingReport {
  capableMacLocalVoiceSeeded: boolean;
  dataRepoHasZeroRemotes: boolean;
  genuinePassed: boolean;
  mcpReadsVerified: number;
  metrics: OnboardingTimingMetrics;
  noRepeatConsentVerified: boolean;
  pairedAndPersisted: boolean;
  staleLockFiles: string[];
  syntheticClaudeMarkers: number;
  syntheticGogMarkers: number;
  unpairedRestartVerified: boolean;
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
 * Refuses synthetic provider runs when the target helper sits beside bundled tools (e.g. packaged Windows
 * `life.exe` whose `helper-environment.ts` prepends `<exe>/tools/bin` ahead of `PATH`, or macOS `Contents/Helpers`),
 * so a bundled `gog`/`claude` binary can NEVER shadow a synthetic shim and trigger real OAuth consent.
 */
export function assertNoBundledToolShadow(
  cmd: string[],
  tools: string[]
): void {
  const exe = cmd[0];
  if (exe === undefined || exe === "") {
    return;
  }
  const exeDir = dirname(exe);
  const exeName = basename(exe).toLowerCase();
  const isPackagedHelper = exeName === "life" || exeName === "life.exe";
  for (const tool of tools) {
    const candidates = [
      join(exeDir, "tools", "bin", tool),
      join(exeDir, "tools", "bin", `${tool}.exe`),
      join(exeDir, "tools", "bin", `${tool}.cmd`),
      join(exeDir, tool),
      join(exeDir, `${tool}.exe`),
      join(exeDir, "..", "Helpers", tool),
    ];
    const found = candidates.find((p) => existsSync(p));
    if (found !== undefined) {
      throw new Error(
        `refusing synthetic provider run: bundled ${tool} at ${found} would shadow synthetic shim`
      );
    }
  }
  if (isPackagedHelper) {
    throw new Error(
      `refusing synthetic provider run against compiled helper ${exe}: packaged binaries run genuine suite only (zero fakes)`
    );
  }
}

/** Probes for 5 consecutive free loopback TCP ports (matching `LIFE_PORT` + 4) so tests never collide with a live Life host. */
export async function pickFreePortBlock(): Promise<number> {
  const canBind = (port: number): Promise<boolean> =>
    new Promise((done) => {
      const server = createServer();
      server.once("error", () => done(false));
      server.listen(port, "127.0.0.1", () => {
        server.close(() => done(true));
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
 * When invoking a packaged macOS `Life.app/Contents/Helpers/life`, matches `apps/mac/Sources/LifeApp/Helper.swift`
 * (`LIFE_CODE_DIR=Contents/Resources/life`, `Contents/Helpers/tools/bin` + `Contents/Helpers` prepended to `PATH`,
 * `GIT_TEMPLATE_DIR=""`, and bundle helper paths) and verifies bundled `git` actually executes so `/usr/bin/git`
 * on the CI runner cannot mask a broken bundled Git installation.
 */
export function macBundleEnvOf(
  cmd: string[],
  basePath: string,
  requestedCodeDir?: string
): Record<string, string> {
  const exe = cmd[0];
  if (exe === undefined || exe === "") {
    return {};
  }
  const absExe = resolve(exe);
  const helpersDir = dirname(absExe);
  const contentsDir = dirname(helpersDir);
  if (
    basename(absExe) !== "life" ||
    basename(helpersDir) !== "Helpers" ||
    basename(contentsDir) !== "Contents"
  ) {
    return {};
  }
  const resourcesLife = join(contentsDir, "Resources", "life");
  if (
    requestedCodeDir !== undefined &&
    resolve(requestedCodeDir) !== resourcesLife
  ) {
    throw new Error(
      `the packaged life helper requires LIFE_CODE_DIR=${resourcesLife}, got ${requestedCodeDir}`
    );
  }
  const toolsBin = join(helpersDir, "tools", "bin");
  const bundledGit = join(toolsBin, "git");
  for (const required of [
    resourcesLife,
    bundledGit,
    join(toolsBin, "gog"),
    join(helpersDir, "uv"),
    join(helpersDir, "restic"),
  ]) {
    if (!existsSync(required)) {
      throw new Error(`packaged Mac app missing required entry: ${required}`);
    }
  }
  const probe = execSyncResult([bundledGit, "--version"], {
    env: { GIT_TEMPLATE_DIR: "", PATH: toolsBin },
    timeout: 15_000,
  });
  if (probe.code !== 0) {
    throw new Error(
      `bundled git at ${bundledGit} failed (${probe.code}): ${probe.stderr}`
    );
  }
  return {
    GIT_TEMPLATE_DIR: "",
    LIFE_BRIDGES_DIR: join(helpersDir, "bridges"),
    LIFE_CODE_DIR: resourcesLife,
    LIFE_EMBEDDED_T3_DIR: join(contentsDir, "Resources", "t3"),
    LIFE_EVENTKIT: join(helpersDir, "life-eventkit"),
    LIFE_LLAMA_SERVER: join(helpersDir, "llama", "llama-server"),
    PATH: [toolsBin, helpersDir, basePath].filter(Boolean).join(delimiter),
  };
}

async function verifyFreshMachineAndInit(
  cmd: string[],
  runEnv: Record<string, string>,
  dataDir: string,
  stateDir: string
): Promise<{
  capableMacLocalVoiceSeeded: boolean;
  dataRepoHasZeroRemotes: boolean;
  launchToFirstActionMs: number;
  unpairedRestartVerified: boolean;
}> {
  const launchStartedAt = realTime();
  // 1. Fresh machine before setup: started=false, phonePaired=false.
  const before = await runHelper(cmd, ["app"], runEnv);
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
  const comp = await runHelper(cmd, ["computer"], runEnv);
  if (comp.code !== 0) {
    throw new Error(`computer failed (${comp.code}): ${comp.stderr}`);
  }
  const compParsed = ComputerOutput.parse(JSON.parse(comp.stdout));
  const launchToFirstActionMs = Math.max(0, realTime() - launchStartedAt);

  // 3. Init under hostile ~/.gitconfig (mandatory SSH signing + failing pre-commit hook) and decoy GIT_DIR with remote.
  const init = await runHelper(
    cmd,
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
  const gitConfigPath = join(dataDir, ".git", "config");
  if (!existsSync(gitConfigPath)) {
    throw new Error("init did not create data repo .git/config");
  }
  const gitConfigText = readFileSync(gitConfigPath, "utf8");
  const dataRepoHasZeroRemotes = !/^\[remote\s/mu.test(gitConfigText);
  if (!dataRepoHasZeroRemotes) {
    throw new Error(`data repo remote invariant violated:\n${gitConfigText}`);
  }

  // 3b. Deliberately unpaired / interrupted restart check: started=true, phonePaired=false.
  const midRestart = await runHelper(cmd, ["app"], runEnv);
  if (midRestart.code !== 0) {
    throw new Error(
      `app (unpaired restart) failed (${midRestart.code}): ${midRestart.stderr}`
    );
  }
  const midApp = AppOutput.parse(JSON.parse(midRestart.stdout));
  const unpairedRestartVerified = midApp.started && !midApp.phonePaired;
  if (!unpairedRestartVerified) {
    throw new Error(
      `expected started=true and phonePaired=false before pairing, got ${JSON.stringify(midApp)}`
    );
  }

  // 3c. On capable macOS hosts, verify D6 init seeded voice.transcriber="local" + "voice" source without touching truth/people.yaml languages.
  let capableMacLocalVoiceSeeded = false;
  if (process.platform === "darwin" && compParsed.capable === true) {
    const settingsPath = join(stateDir, "settings.json");
    const settings = z
      .object({
        sources: z.array(z.string()).optional(),
        voice: z.object({ transcriber: z.string().optional() }).optional(),
      })
      .parse(JSON.parse(readFileSync(settingsPath, "utf8")));
    const peopleYamlPath = join(dataDir, "truth", "people.yaml");
    const peopleYaml = existsSync(peopleYamlPath)
      ? readFileSync(peopleYamlPath, "utf8")
      : "";
    if (
      settings.voice?.transcriber !== "local" ||
      !(settings.sources ?? []).includes("voice")
    ) {
      throw new Error(
        `expected capable Mac init to seed local voice transcriber and voice source, got ${JSON.stringify(settings)}`
      );
    }
    if (/^\s*languages:/mu.test(peopleYaml)) {
      throw new Error(
        `capable Mac init must not silently write inferred languages to truth/people.yaml:\n${peopleYaml}`
      );
    }
    capableMacLocalVoiceSeeded = true;
  }

  return {
    capableMacLocalVoiceSeeded,
    dataRepoHasZeroRemotes,
    launchToFirstActionMs,
    unpairedRestartVerified,
  };
}

async function waitForGatewayBind(
  link: string,
  gatewayProc: ReturnType<typeof Bun.spawn>
) {
  const bindDeadline = realTime() + 20_000;
  let gw = await readGateway(link);
  while (!gw && realTime() < bindDeadline) {
    if (gatewayProc.exitCode !== null) {
      const gwErr =
        gatewayProc.stderr instanceof ReadableStream
          ? await new Response(gatewayProc.stderr).text()
          : "";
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
  return gw;
}

async function verifyPairedGatewayMcpReads(
  cmd: string[],
  runEnv: Record<string, string>,
  journeyStartedAt: number
): Promise<{
  gatewayAliveAfterMcpReads: boolean;
  launchToPairMs: number;
  mcpReadsVerified: number;
  pairToFirstStatusReadMs: number;
}> {
  // 4. Start the real gateway, mint a pairing link, pair a loopback phone offline, and run real /mcp reads.
  const gatewayProc = Bun.spawn([...cmd, "gateway"], {
    env: runEnv,
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
    windowsHide: true,
  });
  let mcpReadsVerified = 0;
  let launchToPairMs = 0;
  let pairToFirstStatusReadMs = 0;
  let gatewayAliveAfterMcpReads = false;
  try {
    const pair = await runHelper(cmd, ["pair", "--link"], runEnv);
    const link = pair.stdout.trim();
    if (pair.code !== 0 || !link.startsWith("life://pair?")) {
      throw new Error(
        `pair --link failed (${pair.code}): ${pair.stderr || pair.stdout}`
      );
    }
    const gw = await waitForGatewayBind(link, gatewayProc);
    const phone = await pairPhone(link, gw.addresses);
    const pairedAt = realTime();
    launchToPairMs = Math.max(0, pairedAt - journeyStartedAt);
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
        if (mcpReadsVerified === 0) {
          pairToFirstStatusReadMs = Math.max(0, realTime() - pairedAt);
        }
        mcpReadsVerified += 1;
      }
      gatewayAliveAfterMcpReads = gatewayProc.exitCode === null;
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
  return {
    gatewayAliveAfterMcpReads,
    launchToPairMs,
    mcpReadsVerified,
    pairToFirstStatusReadMs,
  };
}

async function verifyCleanRestart(
  cmd: string[],
  runEnv: Record<string, string>,
  stateDir: string
): Promise<{ pairedAndPersisted: boolean; staleLockFiles: string[] }> {
  // 5. Clean restart: zero stale lock files left in stateDir, and fresh `app` confirms started=true & phonePaired=true.
  const staleLockFiles = readdirSync(stateDir).filter((name) =>
    name.endsWith(".lock")
  );
  if (staleLockFiles.length > 0) {
    throw new Error(
      `stale lock files left after clean gateway stop: ${staleLockFiles.join(", ")}`
    );
  }
  const after = await runHelper(cmd, ["app"], runEnv);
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
  return { pairedAndPersisted, staleLockFiles };
}

async function verifySyntheticClaudeSignIn(
  cmd: string[],
  shimDir: string,
  markerFile: string,
  shimEnv: Record<string, string>
): Promise<number> {
  // 6a. Claude cancel mid-login -> retry -> no repeat auth login.
  installMarkerShim(shimDir, "claude", markerFile, {
    exitCode: 0,
    rules: [
      {
        exitCode: 0,
        matchArgv: ["auth", "status"],
        stdout: '{"loggedIn":false}\n',
      },
      {
        exitCode: 0,
        matchArgv: ["auth", "login"],
        sleepMs: 30_000,
      },
    ],
  });
  const cancelledClaude = Bun.spawn([...cmd, "sign-in", "claude"], {
    env: shimEnv,
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
    windowsHide: true,
  });
  const loginStartDeadline = realTime() + 15_000;
  while (
    !readMarkerLog(markerFile).some(
      (m) => m.bin === "claude" && m.argv[0] === "auth" && m.argv[1] === "login"
    ) &&
    realTime() < loginStartDeadline
  ) {
    await Bun.sleep(100);
  }
  cancelledClaude.kill("SIGTERM");
  const cancelCode = await Promise.race([
    cancelledClaude.exited,
    Bun.sleep(5000).then(() => -1),
  ]);
  if (cancelCode === -1) {
    cancelledClaude.kill("SIGKILL");
    await cancelledClaude.exited;
    throw new Error("sign-in claude did not exit promptly on cancel");
  }

  // Retry with signed-in claude shim -> succeeds without invoking `auth login` again.
  installMarkerShim(shimDir, "claude", markerFile, {
    exitCode: 0,
    rules: [
      {
        exitCode: 0,
        matchArgv: ["auth", "status"],
        stdout: '{"loggedIn":true,"authMethod":"oauth"}\n',
      },
      {
        exitCode: 99,
        matchArgv: ["auth", "login"],
        stderr: "unexpected repeat claude auth login",
      },
    ],
  });
  const retryClaude = await runHelper(
    cmd,
    ["sign-in", "claude"],
    shimEnv,
    30_000
  );
  if (retryClaude.code !== 0) {
    throw new Error(
      `Life sign-in claude retry failed (${retryClaude.code}): ${retryClaude.stderr}\n${retryClaude.stdout}`
    );
  }
  const claudeMarkers = readMarkerLog(markerFile).filter(
    (m) => m.bin === "claude"
  );
  const claudeLogins = claudeMarkers.filter(
    (m) => m.argv[0] === "auth" && m.argv[1] === "login"
  );
  if (claudeLogins.length !== 1) {
    throw new Error(
      `expected exactly 1 claude auth login (before cancel; zero on signed-in retry), got ${claudeLogins.length}`
    );
  }
  return claudeMarkers.length;
}

async function verifySyntheticGoogleConnect(
  cmd: string[],
  shimDir: string,
  markerFile: string,
  shimEnv: Record<string, string>
): Promise<number> {
  // 6b. Google (`connect-google`) partial/denied scope -> retry full scopes -> no repeat `auth add` on status check.
  const synthInit = await runHelper(
    cmd,
    [
      "init",
      "--name",
      "Avery Sample",
      "--engine",
      "claude",
      "--email",
      "avery@example.test",
    ],
    shimEnv
  );
  if (synthInit.code !== 0) {
    throw new Error(`synth init failed: ${synthInit.stderr}`);
  }
  const gogBaseRules = [
    {
      exitCode: 0,
      matchArgv: ["auth", "credentials", "list"],
      stdout: '{"clients":[{"client":"life"}]}\n',
    },
    {
      exitCode: 0,
      matchArgv: ["auth", "add"],
      stdout: '{"ok":true}\n',
    },
    {
      exitCode: 0,
      matchArgv: ["auth", "list"],
      stdout:
        '{"accounts":[{"email":"avery@example.test","valid":true,"scopes":["gmail","calendar","tasks","contacts"]}]}\n',
    },
  ];
  // Attempt 1: Google Tasks scope refused -> connect-google must fail clearly.
  installMarkerShim(shimDir, "gog", markerFile, {
    exitCode: 0,
    rules: [
      ...gogBaseRules,
      {
        exitCode: 1,
        matchArgv: ["tasks"],
        stderr: "insufficientPermissions: Google Tasks scope not granted",
      },
    ],
    stdout: "{}\n",
  });
  const deniedGoogle = await runHelper(
    cmd,
    ["connect-google", "avery@example.test"],
    shimEnv,
    30_000
  );
  if (deniedGoogle.code === 0) {
    throw new Error(
      "connect-google succeeded despite refused Google Tasks scope"
    );
  }
  // Attempt 2: Retry with all scopes granted -> succeeds and applies defaults.
  installMarkerShim(shimDir, "gog", markerFile, {
    exitCode: 0,
    rules: gogBaseRules,
    stdout: "{}\n",
  });
  const okGoogle = await runHelper(
    cmd,
    ["connect-google", "avery@example.test"],
    shimEnv,
    30_000
  );
  if (okGoogle.code !== 0) {
    throw new Error(
      `connect-google retry failed (${okGoogle.code}): ${okGoogle.stderr}\n${okGoogle.stdout}`
    );
  }
  const gogAddsAfterSuccess = readMarkerLog(markerFile).filter(
    (m) => m.bin === "gog" && m.argv[0] === "auth" && m.argv[1] === "add"
  ).length;
  // Post-connect status read must NOT trigger another `gog auth add` (no repeat consent).
  const afterGoogleStatus = await runHelper(cmd, ["app"], shimEnv, 30_000);
  if (afterGoogleStatus.code !== 0) {
    throw new Error(
      `app after connect-google failed: ${afterGoogleStatus.stderr}`
    );
  }
  const gogMarkers = readMarkerLog(markerFile).filter((m) => m.bin === "gog");
  const gogAddsAfterStatus = gogMarkers.filter(
    (m) => m.argv[0] === "auth" && m.argv[1] === "add"
  ).length;
  if (gogAddsAfterStatus !== gogAddsAfterSuccess) {
    throw new Error(
      `unexpected repeat gog auth add on status check (${gogAddsAfterSuccess} -> ${gogAddsAfterStatus})`
    );
  }
  return gogMarkers.length;
}

async function runSyntheticProviderChecks(options: PackagedOnboardingOptions) {
  assertNoBundledToolShadow(options.cmd, ["gog", "claude"]);
  const synthRoot = createCleanEnv({
    hostileGit: false,
    lifeCodeDir: options.lifeCodeDir,
  });
  try {
    const shimDir = join(synthRoot.root, "shims");
    const markerFile = join(synthRoot.root, "markers.jsonl");
    const shimEnv: Record<string, string> = {
      ...synthRoot.env,
      PATH: `${shimDir}${delimiter}${synthRoot.env.PATH}`,
    };
    const syntheticClaudeMarkers = await verifySyntheticClaudeSignIn(
      options.cmd,
      shimDir,
      markerFile,
      shimEnv
    );
    const syntheticGogMarkers = await verifySyntheticGoogleConnect(
      options.cmd,
      shimDir,
      markerFile,
      shimEnv
    );
    return {
      noRepeatConsentVerified: true,
      syntheticClaudeMarkers,
      syntheticGogMarkers,
    };
  } finally {
    synthRoot.cleanup();
  }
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
  const macBundleEnv = macBundleEnvOf(
    options.cmd,
    clean.env.PATH ?? "",
    options.lifeCodeDir
  );
  const gatewayPort = await pickFreePortBlock();
  const runEnv: Record<string, string> = {
    ...clean.env,
    ...macBundleEnv,
    LIFE_PORT: String(gatewayPort),
  };
  try {
    const journeyStartedAt = realTime();
    const {
      capableMacLocalVoiceSeeded,
      dataRepoHasZeroRemotes,
      launchToFirstActionMs,
      unpairedRestartVerified,
    } = await verifyFreshMachineAndInit(
      options.cmd,
      runEnv,
      clean.dataDir,
      clean.stateDir
    );
    const {
      gatewayAliveAfterMcpReads,
      launchToPairMs,
      mcpReadsVerified,
      pairToFirstStatusReadMs,
    } = await verifyPairedGatewayMcpReads(
      options.cmd,
      runEnv,
      journeyStartedAt
    );
    const { pairedAndPersisted, staleLockFiles } = await verifyCleanRestart(
      options.cmd,
      runEnv,
      clean.stateDir
    );
    const synthetic =
      options.syntheticProviders === true
        ? await runSyntheticProviderChecks(options)
        : {
            noRepeatConsentVerified: false,
            syntheticClaudeMarkers: 0,
            syntheticGogMarkers: 0,
          };

    return {
      capableMacLocalVoiceSeeded,
      dataRepoHasZeroRemotes,
      genuinePassed: true,
      mcpReadsVerified,
      metrics: {
        gatewayAliveAfterMcpReads,
        launchToFirstActionMs,
        launchToPairMs,
        pairToFirstStatusReadMs,
      },
      pairedAndPersisted,
      staleLockFiles,
      unpairedRestartVerified,
      ...synthetic,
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
