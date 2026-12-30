import { existsSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import { chromeEnvOf } from "../../core/chrome";
import { LIFE_CODE_DIR, LIFE_STATE_DIR } from "../../core/paths";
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

export type VerifyBrowserOutcome = "ok" | "invalid" | "timeout";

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

/** Verifies the isolated browser executable is signed by its publisher before launching it. Fails closed on timeout or bad signature. */
export async function verifyLifeBrowser(
  executablePath: string,
  options: VerifyLifeBrowserOptions = {}
): Promise<void> {
  const outcome = await verifyLifeBrowserOutcome(executablePath, options);
  if (outcome === "timeout") {
    throw new Error(
      "Life couldn’t finish verifying its browser signature, so it didn’t open it. Try again."
    );
  }
  if (outcome === "invalid") {
    throw new Error(
      "Life’s browser isn’t signed by its expected publisher, so it didn’t open it."
    );
  }
}

/**
 * Resolves Life's bundled Stagehand extension directory.
 * Checks packaged `LIFE_CODE_DIR/assets/stagehand-extension` first (works inside compiled binaries),
 * then falls back to `import.meta.resolve("@browserbasehq/stagehand")` for dev checkouts.
 */
export function stagehandExtensionDir(
  exists: (path: string) => boolean = existsSync,
  codeDir: string = LIFE_CODE_DIR
): string | undefined {
  const packaged = join(codeDir, "assets", "stagehand-extension");
  if (exists(join(packaged, "manifest.json"))) {
    return packaged;
  }
  try {
    const dir = fileURLToPath(
      new URL("extension", import.meta.resolve("@browserbasehq/stagehand"))
    );
    return exists(join(dir, "manifest.json")) ? dir : undefined;
  } catch {
    return undefined;
  }
}
