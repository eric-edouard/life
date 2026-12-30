import { chmod } from "node:fs/promises";
import { posix, win32 } from "node:path";

import { chromeEnvOf } from "../../core/chrome";
import { LIFE_CODE_DIR, LIFE_STATE_DIR } from "../../core/paths";
import { WINDOWS } from "../../core/platform";
import { powershellCommandOf } from "../../core/windows-powershell";

// OS-specific discovery, Life publisher signature verification, and isolated launch environment
// for Life's self-signed Chrome for Testing browser (owner ruling of 30 Dec 2026).
// Lives under `host/platform/` per `platform-questions.test.ts`.

/** Life's own Apple Developer Team ID (`apps/ios/project.yml` DEVELOPMENT_TEAM). */
const MAC_LIFE_CFT_REQUIREMENT =
  "=anchor apple generic and certificate leaf[subject.OU] = FA22AU429R";

const WINDOWS_VERIFY_SCRIPT =
  "$s = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:LIFE_BROWSER_PATH; " +
  "if ($s.Status -eq 'Valid' -and $s.SignerCertificate -ne $null) { exit 0 } else { exit 1 }";

const VERIFY_TIMEOUT_MS = 10_000;

export type VerifyBrowserOutcome = "ok" | "invalid" | "timeout";

export interface FindLifeBrowserOptions {
  codeDir?: string;
  exists?: (path: string) => boolean;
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

/** Life's self-signed Chrome for Testing executable candidates (bundled app copy first, then managed state dir). */
export function lifeBrowserCandidatesOf(
  options: FindLifeBrowserOptions = {}
): string[] {
  const windows = options.windows ?? WINDOWS;
  const codeDir = options.codeDir ?? LIFE_CODE_DIR;
  const stateDir = options.stateDir ?? LIFE_STATE_DIR;
  if (windows) {
    return [
      win32.join(codeDir, "browser", "chrome.exe"),
      win32.join(stateDir, "browser", "chrome.exe"),
    ];
  }
  return [
    posix.join(
      codeDir,
      "..",
      "..",
      "Helpers",
      "browser",
      "Google Chrome for Testing.app",
      "Contents",
      "MacOS",
      "Google Chrome for Testing"
    ),
    posix.join(
      stateDir,
      "browser",
      "Google Chrome for Testing.app",
      "Contents",
      "MacOS",
      "Google Chrome for Testing"
    ),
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

/** Checks Life's signature on Chrome for Testing and returns a typed outcome without throwing. */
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
        "--deep",
        "--strict",
        "-R",
        MAC_LIFE_CFT_REQUIREMENT,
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
