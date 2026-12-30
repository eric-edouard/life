import { statSync } from "node:fs";

import { findLifeBrowser } from "../../core/chrome";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import type { VerifyBrowserOutcome } from "./browser-binary";
import {
  stagehandExtensionDir,
  verifyLifeBrowserOutcome,
} from "./browser-binary";

// Bounded local readiness check for Life's isolated Stagehand browser.
// Idle and not_installed are healthy (no personal Chrome window or extension required).
// Caches verified availability keyed by executable path, mtime, size, and extension path.

export type BrowserReadiness =
  | "idle"
  | "not_installed"
  | "ready"
  | "unavailable"
  | "unknown";

export interface BrowserFileStamp {
  mtimeMs: number;
  size: number;
}

export interface BrowserReadinessOptions {
  extensionDir?: () => string | undefined;
  findBrowser?: () => string | undefined;
  statFile?: (path: string) => BrowserFileStamp | undefined;
  useCache?: boolean;
  verifyBrowser?: (executablePath: string) => Promise<VerifyBrowserOutcome>;
}

const defaultStatFile = (path: string): BrowserFileStamp | undefined => {
  try {
    const s = statSync(path);
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return undefined;
  }
};

let cachedKey: string | undefined;
let cachedResult: BrowserReadiness | undefined;

export function clearBrowserReadinessCache(): void {
  cachedKey = undefined;
  cachedResult = undefined;
}

/**
 * Checks whether Life's isolated browser binary and Stagehand extension are installed and publisher-verified.
 * Returns `"idle"` when ready for on-demand launch, `"not_installed"` when no browser binary is installed yet,
 * `"unavailable"` when the binary fails signature verification or the bundled extension is missing,
 * and `"unknown"` if verification timed out or couldn't finish.
 */
export async function checkBrowserReadiness(
  options: BrowserReadinessOptions = {}
): Promise<BrowserReadiness> {
  const findBrowser = options.findBrowser ?? findLifeBrowser;
  const extensionDir = options.extensionDir ?? stagehandExtensionDir;
  const statFile = options.statFile ?? defaultStatFile;
  const verifyBrowser = options.verifyBrowser ?? verifyLifeBrowserOutcome;
  const useCache = options.useCache ?? true;

  const executable = findBrowser();
  if (executable === undefined) {
    clearBrowserReadinessCache();
    return "not_installed";
  }

  const extension = extensionDir();
  if (extension === undefined) {
    clearBrowserReadinessCache();
    return "unavailable";
  }

  const stamp = statFile(executable);
  const stampKey =
    stamp === undefined ? "nostat" : `${stamp.mtimeMs}:${stamp.size}`;
  const key = `${executable}\0${stampKey}\0${extension}`;
  if (useCache && cachedKey === key && cachedResult !== undefined) {
    return cachedResult;
  }

  const outcome = await verifyBrowser(executable);
  if (outcome === "ok") {
    if (useCache) {
      cachedKey = key;
      cachedResult = "idle";
    }
    return "idle";
  }
  clearBrowserReadinessCache();
  return outcome === "timeout" ? "unknown" : "unavailable";
}

/** Host-level readiness check for overview status (returns `"idle"` in dev checkouts). */
export function installedBrowserReadiness():
  | Promise<BrowserReadiness>
  | BrowserReadiness {
  if (!IS_COMPILED_HELPER) {
    return "idle";
  }
  return checkBrowserReadiness();
}
