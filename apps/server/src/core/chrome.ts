import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { posix, win32 } from "node:path";

import { LIFE_CODE_DIR, LIFE_STATE_DIR } from "./paths";
import { HOME, WINDOWS } from "./platform";
import { powershellCommandOf } from "./windows-powershell";

// Where the browsers Life signs in with are, and the minimal environment they start in: Life's own, for websites and
// public pages (checked in `host/platform/browser-binary.ts`), and verified desktop Google Chrome for a messaging
// network's window (`host/bridges/sign-in-browser.ts`). Never resolves unsigned browser caches, and verifies the
// publisher's signature asynchronously before launch. On a PC without Chrome, a bridge's sign-in uses Microsoft Edge
// under the same check.

const MAC_CHROME_REQUIREMENT =
  '=anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = EQHXZ8M8AV';

/** A browser Life signs in with: who signs it, and its place under each Windows install root. */
const BROWSERS = {
  Chrome: {
    program: ["Google", "Chrome", "Application", "chrome.exe"],
    publisher: "Google",
    signer: "(?:CN|O)=Google LLC",
  },
  Edge: {
    program: ["Microsoft", "Edge", "Application", "msedge.exe"],
    publisher: "Microsoft",
    // Its name alone: Windows' own programs share the organization.
    signer: "CN=Microsoft Corporation",
  },
};
type BrowserName = keyof typeof BROWSERS;

// Named with its module: a bare name makes PowerShell scan every installed module for it.
const windowsVerifyScriptOf = (name: BrowserName) =>
  "$s = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:LIFE_CHROME_PATH; " +
  `if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '(?:^|,\\s*)${BROWSERS[name].signer}(?:,|$)') { exit 0 } else { exit 1 }`;

const VERIFY_TIMEOUT_MS = 10_000;

export interface FindChromeOptions {
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  home?: string;
  windows?: boolean;
}

const windowsCandidatesOf = (
  name: BrowserName,
  env: Record<string, string | undefined> = process.env
): string[] => {
  const roots = [
    env.ProgramFiles,
    env["ProgramFiles(x86)"],
    env.LOCALAPPDATA,
  ].filter((v): v is string => v !== undefined && v !== "");
  return [
    ...new Set(
      roots.map((root) => win32.join(root, ...BROWSERS[name].program))
    ),
  ];
};

/** Genuine desktop Google Chrome install paths, checked in priority order. Never includes unsigned browser caches. */
export function chromeCandidatesOf(options: FindChromeOptions = {}): string[] {
  if (options.windows ?? WINDOWS) {
    return windowsCandidatesOf("Chrome", options.env);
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

/** A browser on this computer to sign in with, not yet verified (`verifyChrome`). */
export interface SignInBrowser {
  name: BrowserName;
  path: string;
}

/** Chrome, else Edge on Windows alone; undefined with neither. */
export function findSignInBrowser(
  options: FindChromeOptions = {}
): SignInBrowser | undefined {
  const chrome = findChrome(options);
  if (chrome !== undefined) {
    return { name: "Chrome", path: chrome };
  }
  const edge =
    (options.windows ?? WINDOWS)
      ? windowsCandidatesOf("Edge", options.env).find(
          options.exists ?? existsSync
        )
      : undefined;
  return edge === undefined ? undefined : { name: "Edge", path: edge };
}

/** What to do when `findSignInBrowser` finds none. */
export const NO_SIGN_IN_BROWSER = WINDOWS
  ? "Signing in needs Google Chrome or Microsoft Edge. Install one, then try again."
  : "Signing in needs Google Chrome. Install it, then try again.";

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
  /** Whose signature it must carry: Chrome's unless said. */
  name?: BrowserName;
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

/** Refuses unless the check finished and said yes: one that did not finish proves nothing about this browser. */
function requireVerified(name: BrowserName, status: number | null) {
  if (status === null) {
    throw new Error(
      `Life couldn't finish checking that ${name} comes from ${BROWSERS[name].publisher}, so it didn't open it. Try again.`
    );
  }
  if (status !== 0) {
    throw new Error(
      `${name} isn't signed by ${BROWSERS[name].publisher}, so Life didn't open it. Reinstall ${name}, then try again.`
    );
  }
}

/**
 * Verifies `chromePath` is signed by its publisher (Google, or Microsoft for Edge) before handing over credentials or cookies.
 * Runs asynchronously without blocking the event loop; throws on unsigned, tampered, or wrongly signed binaries, and when
 * the check did not finish.
 */
export async function verifyChrome(
  chromePath: string,
  options: VerifyChromeOptions = {}
): Promise<void> {
  const windows = options.windows ?? WINDOWS;
  const run = options.run ?? defaultRun;
  const name = options.name ?? "Chrome";
  if (windows) {
    const [powershell = "", ...args] = powershellCommandOf(
      windowsVerifyScriptOf(name)
    );
    requireVerified(
      name,
      await run(powershell, args, {
        ...chromeEnvOf({ windows: true }),
        LIFE_CHROME_PATH: chromePath,
      })
    );
    return;
  }
  requireVerified(
    name,
    await run("/usr/bin/codesign", [
      "--verify",
      "-R",
      MAC_CHROME_REQUIREMENT,
      chromePath,
    ])
  );
}

export interface FindLifeBrowserOptions {
  codeDir?: string;
  exists?: (path: string) => boolean;
  stateDir?: string;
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

/** Life's own browser, or undefined when it isn't installed. Not yet verified (`verifyLifeBrowser`). */
export function findLifeBrowser(
  options: FindLifeBrowserOptions = {}
): string | undefined {
  return lifeBrowserCandidatesOf(options).find(options.exists ?? existsSync);
}
