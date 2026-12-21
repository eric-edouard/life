import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { posix, win32 } from "node:path";

import { HOME, WINDOWS } from "./platform";

// Verified Google Chrome discovery and minimal spawn environment for credential-bearing sign-in browsers
// (`host/owner-requests/site-sign-in.ts` and `host/messaging/sign-in-browser.ts`). Never resolves unsigned
// caches such as `~/.playwriter/browsers/`, and verifies Google's publisher signature before launch.

const MAC_CHROME_REQUIREMENT =
  '=anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = EQHXZ8M8AV';

const WIN_VERIFY_SCRIPT =
  "$s = Get-AuthenticodeSignature -LiteralPath $env:LIFE_CHROME_PATH; " +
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
  run?: (
    file: string,
    args: readonly string[],
    env?: Record<string, string>
  ) => number | null;
  windows?: boolean;
}

const defaultRun = (
  file: string,
  args: readonly string[],
  env?: Record<string, string>
): number | null =>
  spawnSync(file, args, {
    ...(env ? { env } : {}),
    stdio: "ignore",
    timeout: VERIFY_TIMEOUT_MS,
    windowsHide: true,
  }).status;

/**
 * Verifies `chromePath` is signed by Google before handing over credentials or cookies.
 * Throws on any unsigned, tampered, or non-Google binary.
 */
export function verifyChrome(
  chromePath: string,
  options: VerifyChromeOptions = {}
): void {
  const windows = options.windows ?? WINDOWS;
  const run = options.run ?? defaultRun;
  if (windows) {
    const env = {
      ...chromeEnvOf({ windows: true }),
      LIFE_CHROME_PATH: chromePath,
    };
    const status = run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WIN_VERIFY_SCRIPT],
      env
    );
    if (status !== 0) {
      throw new Error("Chrome failed publisher verification");
    }
    return;
  }
  const status = run("/usr/bin/codesign", [
    "--verify",
    "-R",
    MAC_CHROME_REQUIREMENT,
    chromePath,
  ]);
  if (status !== 0) {
    throw new Error("Chrome failed publisher verification");
  }
}
