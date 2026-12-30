import { chmod } from "node:fs/promises";
import { posix, win32 } from "node:path";

import { chromeEnvOf } from "../../core/chrome";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME, WINDOWS } from "../../core/platform";
import { powershellCommandOf } from "../../core/windows-powershell";

// OS-specific discovery, publisher signature verification, and isolated launch environment
// for Life's isolated Stagehand browser (lives under `host/platform/` per `platform-questions.test.ts`).

const MAC_BRAVE_REQUIREMENT =
  '=anchor apple generic and identifier "com.brave.Browser" and certificate leaf[subject.OU] = KL8N8XSYF4';

const WINDOWS_BRAVE_SIGNER = "CN=Brave Software, Inc\\.";

const WINDOWS_VERIFY_SCRIPT =
  "$s = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:LIFE_BROWSER_PATH; " +
  `if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '(?:^|,\\s*)${WINDOWS_BRAVE_SIGNER}(?:,|$)') { exit 0 } else { exit 1 }`;

const VERIFY_TIMEOUT_MS = 10_000;

export type VerifyBrowserOutcome = "ok" | "invalid" | "timeout";

export interface FindLifeBrowserOptions {
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  home?: string;
  stateDir?: string;
  windows?: boolean;
}

export interface VerifyLifeBrowserOptions {
  run?: (
    file: string,
    args: readonly string[],
    env?: Record<string, string>
  ) => Promise<number | null> | number | null;
  windows?: boolean;
}

const windowsCandidatesOf = (
  stateDir: string,
  env: Record<string, string | undefined> = process.env
): string[] => {
  const managed = win32.join(stateDir, "browser", "brave.exe");
  const roots = [
    env.ProgramFiles,
    env["ProgramFiles(x86)"],
    env.LOCALAPPDATA,
  ].filter((v): v is string => v !== undefined && v !== "");
  return [
    managed,
    ...new Set(
      roots.map((root) =>
        win32.join(
          root,
          "BraveSoftware",
          "Brave-Browser",
          "Application",
          "brave.exe"
        )
      )
    ),
  ];
};

/** Publisher-signed isolated browser candidates in priority order (Life-managed copy first, then system install). */
export function lifeBrowserCandidatesOf(
  options: FindLifeBrowserOptions = {}
): string[] {
  const windows = options.windows ?? WINDOWS;
  const stateDir = options.stateDir ?? LIFE_STATE_DIR;
  if (windows) {
    return windowsCandidatesOf(stateDir, options.env);
  }
  const home = options.home ?? HOME;
  return [
    posix.join(
      stateDir,
      "browser",
      "Brave Browser.app",
      "Contents",
      "MacOS",
      "Brave Browser"
    ),
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ...(home
      ? [
          posix.join(
            home,
            "Applications",
            "Brave Browser.app",
            "Contents",
            "MacOS",
            "Brave Browser"
          ),
        ]
      : []),
  ];
}

const defaultRun = async (
  file: string,
  args: readonly string[],
  env?: Record<string, string>
): Promise<number | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proc = Bun.spawn([file, ...args], {
      ...(env ? { env } : {}),
      stderr: "ignore",
      stdin: "ignore",
      stdout: "ignore",
      windowsHide: true,
    });
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        proc.kill();
        resolve(null);
      }, VERIFY_TIMEOUT_MS);
    });
    return await Promise.race([proc.exited, timedOut]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/** Checks publisher signature and returns a typed outcome without throwing. */
export async function verifyLifeBrowserOutcome(
  executablePath: string,
  options: VerifyLifeBrowserOptions = {}
): Promise<VerifyBrowserOutcome> {
  const windows = options.windows ?? WINDOWS;
  const run = options.run ?? defaultRun;
  const status = windows
    ? await (() => {
        const [powershell = "", ...args] = powershellCommandOf(
          WINDOWS_VERIFY_SCRIPT
        );
        return run(powershell, args, {
          ...chromeEnvOf({ windows: true }),
          LIFE_BROWSER_PATH: executablePath,
        });
      })()
    : await run("/usr/bin/codesign", [
        "--verify",
        "-R",
        MAC_BRAVE_REQUIREMENT,
        executablePath,
      ]);
  if (status === null) {
    return "timeout";
  }
  return status === 0 ? "ok" : "invalid";
}

/** Minimal isolated environment for launching Life's disposable browser without personal profile or Life secrets. */
export function isolatedBrowserEnvOf(dir: string): Record<string, string> {
  if (!WINDOWS) {
    return { HOME: dir, TMPDIR: dir };
  }
  const systemRoot = process.env.SystemRoot;
  const winDir = process.env.WINDIR;
  return {
    LOCALAPPDATA: dir,
    TEMP: dir,
    TMP: dir,
    USERPROFILE: dir,
    ...(systemRoot !== undefined && systemRoot !== ""
      ? { SystemRoot: systemRoot }
      : {}),
    ...(winDir !== undefined && winDir !== "" ? { WINDIR: winDir } : {}),
  };
}

/** Locks down a disposable browser profile directory on POSIX hosts (no-op on Windows). */
export async function lockProfileDir(dir: string): Promise<void> {
  if (!WINDOWS) {
    await chmod(dir, 0o700);
  }
}
