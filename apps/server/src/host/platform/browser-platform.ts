import { chmod } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";

import { sha256Of } from "../../core/hash";
import { LIFE_CODE_DIR, LIFE_STATE_DIR } from "../../core/paths";
import { WINDOWS } from "../../core/platform";

// OS-specific discovery, Life publisher signature / SHA-256 verification, and isolated launch environment
// for Life's self-signed Chrome for Testing browser (owner ruling of 30 Dec 2026).
// Lives under `host/platform/` per `platform-questions.test.ts`.

/** Life's own Apple Developer Team ID (`apps/ios/project.yml` DEVELOPMENT_TEAM) and CfT's lowercase bundle ID. */
const MAC_LIFE_CFT_REQUIREMENT =
  '=anchor apple generic and identifier "com.google.chrome.for.testing" and certificate leaf[subject.OU] = FA22AU429R';

const VERIFY_TIMEOUT_MS = 10_000;

export type VerifyBrowserOutcome = "ok" | "invalid" | "timeout";

export interface FindLifeBrowserOptions {
  codeDir?: string;
  exists?: (path: string) => boolean;
  stateDir?: string;
  windows?: boolean;
}

export interface VerifyLifeBrowserOptions {
  /** Expected lowercase hex SHA-256 map for Windows CfT files (`chrome.exe`, `chrome.dll`). Empty fails closed. */
  expectedWindowsFiles?: Readonly<Record<string, string>>;
  /** Override SHA-256 file reader in tests. */
  hashFile?: (path: string) => Promise<string | null>;
  run?: (
    file: string,
    args: readonly string[],
    env?: Record<string, string>
  ) => Promise<number | null> | number | null;
  windows?: boolean;
}

/**
 * Pinned lowercase hex SHA-256 digests for Chrome for Testing 159.0.8154.112 (`win64`) core binaries.
 * Covers the launcher (`chrome.exe`), early-load helper (`chrome_elf.dll`), and browser engine (`chrome.dll`).
 */
export const PINNED_WINDOWS_CFT_FILES: Readonly<Record<string, string>> = {
  "chrome.dll":
    "da802f416f2f3c071c20bd88bd6ee583fde9026fecb674e7f09a2a19f7e43290",
  "chrome.exe":
    "4b1329067f1aff5e187ddee67383f26281951f6435569cd5129659b7b429d521",
  "chrome_elf.dll":
    "9a4716912ae66017fdf4a0fbedab4756bf9909800f9f3cde0b4e34f9cbd92668",
};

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

const defaultHashFile = async (path: string): Promise<string | null> => {
  try {
    return await sha256Of(path);
  } catch {
    return null;
  }
};

/**
 * Checks Life's macOS Developer ID signature (`FA22AU429R`, `--deep --strict`) or pinned Windows SHA-256
 * on Chrome for Testing and returns a typed outcome without throwing. Always fails closed.
 */
export async function verifyLifeBrowserOutcome(
  executablePath: string,
  options: VerifyLifeBrowserOptions = {}
): Promise<VerifyBrowserOutcome> {
  const windows = options.windows ?? WINDOWS;
  if (windows) {
    const expectedFiles =
      options.expectedWindowsFiles ?? PINNED_WINDOWS_CFT_FILES;
    const entries = Object.entries(expectedFiles);
    if (entries.length === 0) {
      return "invalid";
    }
    const hashFile = options.hashFile ?? defaultHashFile;
    const browserDir = dirname(executablePath);
    for (const [fileName, rawExpected] of entries) {
      const expected = rawExpected.toLowerCase();
      if (!/^[0-9a-f]{64}$/u.test(expected)) {
        return "invalid";
      }
      const targetPath =
        fileName.toLowerCase() === "chrome.exe"
          ? executablePath
          : join(browserDir, fileName);
      const actual = await hashFile(targetPath);
      if (actual === null || actual.toLowerCase() !== expected) {
        return "invalid";
      }
    }
    return "ok";
  }

  const run = options.run ?? defaultRun;
  const status = await run("/usr/bin/codesign", [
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
