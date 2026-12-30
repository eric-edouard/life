import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import { chromeEnvOf } from "../../core/chrome";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME, WINDOWS } from "../../core/platform";
import { powershellCommandOf } from "../../core/windows-powershell";

// Verified isolated browser discovery for Life's Stagehand runtime.
// Separate from `core/chrome.ts` (which handles messaging bridge sign-in).
// Never resolves unsigned caches; verifies publisher signatures asynchronously before launch.

const MAC_BRAVE_REQUIREMENT =
  '=anchor apple generic and identifier "com.brave.Browser" and certificate leaf[subject.OU] = KL8N8XSYF4';

const WINDOWS_BRAVE_SIGNER = "CN=Brave Software, Inc\\.";

const WINDOWS_VERIFY_SCRIPT =
  "$s = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:LIFE_BROWSER_PATH; " +
  `if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '(?:^|,\\s*)${WINDOWS_BRAVE_SIGNER}(?:,|$)') { exit 0 } else { exit 1 }`;

const VERIFY_TIMEOUT_MS = 10_000;

export interface FindLifeBrowserOptions {
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  home?: string;
  stateDir?: string;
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

/** First existing isolated browser executable, or undefined when none is installed. Not yet signature-verified. */
export function findLifeBrowser(
  options: FindLifeBrowserOptions = {}
): string | undefined {
  const exists = options.exists ?? existsSync;
  return lifeBrowserCandidatesOf(options).find((candidate) =>
    exists(candidate)
  );
}

export interface VerifyLifeBrowserOptions {
  run?: (
    file: string,
    args: readonly string[],
    env?: Record<string, string>
  ) => Promise<number | null> | number | null;
  windows?: boolean;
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

function requireVerified(status: number | null): void {
  if (status === null) {
    throw new Error(
      "Life couldn’t finish verifying its browser signature, so it didn’t open it. Try again."
    );
  }
  if (status !== 0) {
    throw new Error(
      "Life’s browser isn’t signed by its expected publisher, so it didn’t open it."
    );
  }
}

/** Verifies the isolated browser executable is signed by its publisher before launching it. Fails closed on timeout or bad signature. */
export async function verifyLifeBrowser(
  executablePath: string,
  options: VerifyLifeBrowserOptions = {}
): Promise<void> {
  const windows = options.windows ?? WINDOWS;
  const run = options.run ?? defaultRun;
  if (windows) {
    const [powershell = "", ...args] = powershellCommandOf(
      WINDOWS_VERIFY_SCRIPT
    );
    requireVerified(
      await run(powershell, args, {
        ...chromeEnvOf({ windows: true }),
        LIFE_BROWSER_PATH: executablePath,
      })
    );
    return;
  }
  requireVerified(
    await run("/usr/bin/codesign", [
      "--verify",
      "-R",
      MAC_BRAVE_REQUIREMENT,
      executablePath,
    ])
  );
}

/** Resolves Life's bundled Stagehand extension directory, returning undefined when absent. */
export function stagehandExtensionDir(
  exists: (path: string) => boolean = existsSync
): string | undefined {
  try {
    const dir = fileURLToPath(
      new URL("extension", import.meta.resolve("@browserbasehq/stagehand"))
    );
    return exists(
      WINDOWS
        ? win32.join(dir, "manifest.json")
        : posix.join(dir, "manifest.json")
    )
      ? dir
      : undefined;
  } catch {
    return undefined;
  }
}
