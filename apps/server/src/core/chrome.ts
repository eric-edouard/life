import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { posix, win32 } from "node:path";

import { HOME, WINDOWS } from "./platform";

// Verified Google Chrome discovery and minimal spawn environment for credential-bearing sign-in browsers
// (`host/owner-requests/site-sign-in.ts` and `host/messaging/sign-in-browser.ts`). Never resolves unsigned
// caches such as `~/.playwriter/browsers/`, and verifies Google's publisher signature asynchronously before launch.

const MAC_CHROME_REQUIREMENT =
  '=anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = EQHXZ8M8AV';

// Named with its module: a bare name makes PowerShell scan every installed module for it.
const WIN_VERIFY_SCRIPT =
  "$s = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:LIFE_CHROME_PATH; " +
  "if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '(?:^|,\\s*)(?:CN|O)=Google LLC(?:,|$)') { exit 0 } else { exit 1 }";

const VERIFY_TIMEOUT_MS = 10_000;

export interface FindChromeOptions {
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  home?: string;
  windows?: boolean;
}

/** Genuine desktop Google Chrome install paths, checked in priority order. Never includes Playwriter caches. */
export function chromeCandidatesOf(options: FindChromeOptions = {}): string[] {
  const windows = options.windows ?? WINDOWS;
  if (windows) {
    const env = options.env ?? process.env;
    const roots = [
      env.ProgramFiles,
      env["ProgramFiles(x86)"],
      env.LOCALAPPDATA,
    ].filter((v): v is string => v !== undefined && v !== "");
    return [
      ...new Set(
        roots.map((root) =>
          win32.join(root, "Google", "Chrome", "Application", "chrome.exe")
        )
      ),
    ];
  }
  const home = options.home ?? HOME;
  return [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ...(home
      ? [
          posix.join(
            home,
            "Applications",
            "Google Chrome.app",
            "Contents",
            "MacOS",
            "Google Chrome"
          ),
        ]
      : []),
  ];
}

/** First existing desktop Google Chrome executable, or undefined when none is installed. */
export function findChrome(
  options: FindChromeOptions = {}
): string | undefined {
  const exists = options.exists ?? existsSync;
  return chromeCandidatesOf(options).find((candidate) => exists(candidate));
}

export interface ChromeEnvOptions {
  env?: Record<string, string | undefined>;
  home?: string;
  tmp?: string;
  windows?: boolean;
}

/** Minimal non-secret environment for spawning Chrome cleanly on macOS or Windows. */
export function chromeEnvOf(
  options: ChromeEnvOptions = {}
): Record<string, string> {
  const windows = options.windows ?? WINDOWS;
  if (!windows) {
    return {
      HOME: options.home ?? homedir(),
      TMPDIR: options.tmp ?? tmpdir(),
    };
  }
  const env = options.env ?? process.env;
  const keys = [
    "LOCALAPPDATA",
    "PATHEXT",
    "SystemRoot",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "WINDIR",
  ] as const;
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = env[key];
    if (value !== undefined && value !== "") {
      out[key] = value;
    }
  }
  return out;
}

export interface VerifyChromeOptions {
  /** The check's exit code; null when it did not finish (not started, or stopped at its time limit). */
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

/** Refuses unless the check finished and said yes: one that did not finish proves nothing about this Chrome. */
function requireVerified(status: number | null) {
  if (status === null) {
    throw new Error(
      "Life couldn't finish checking that Chrome comes from Google, so it didn't open it. Try again."
    );
  }
  if (status !== 0) {
    throw new Error("Chrome failed publisher verification");
  }
}

/**
 * Verifies `chromePath` is signed by Google before handing over credentials or cookies.
 * Runs asynchronously without blocking the event loop; throws on unsigned, tampered, or non-Google binaries, and when the
 * check did not finish.
 */
export async function verifyChrome(
  chromePath: string,
  options: VerifyChromeOptions = {}
): Promise<void> {
  const windows = options.windows ?? WINDOWS;
  const run = options.run ?? defaultRun;
  if (windows) {
    const winEnv = chromeEnvOf({ windows: true });
    const env: Record<string, string> = {
      ...winEnv,
      LIFE_CHROME_PATH: chromePath,
    };
    const powershell = win32.join(
      winEnv.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe"
    );
    requireVerified(
      await run(
        powershell,
        ["-NoProfile", "-NonInteractive", "-Command", WIN_VERIFY_SCRIPT],
        env
      )
    );
    return;
  }
  requireVerified(
    await run("/usr/bin/codesign", [
      "--verify",
      "-R",
      MAC_CHROME_REQUIREMENT,
      chromePath,
    ])
  );
}
