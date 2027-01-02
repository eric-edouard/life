// Marker-verified synthetic provider sign-in checks and helper invocation for `packaged-onboarding.ts`.
import { existsSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";

import { realTime } from "../../apps/server/src/core/clock";
import { createCleanEnv, installMarkerShim, readMarkerLog } from "./clean-env";

export async function runHelper(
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

export async function runSyntheticProviderChecks(options: {
  cmd: string[];
  lifeCodeDir?: string;
}) {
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
