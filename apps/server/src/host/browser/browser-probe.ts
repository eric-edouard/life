import {
  findLifeBrowser,
  stagehandExtensionDir,
  verifyLifeBrowser,
} from "./browser-binary";

// Bounded local readiness check for Life's isolated Stagehand browser.
// Idle is normal (no personal Chrome window or extension required).
// Caches verified availability keyed by executable + extension path; invalidates on change or failure.

export type BrowserReadiness = "idle" | "ready" | "unavailable" | "unknown";

export interface BrowserReadinessOptions {
  extensionDir?: () => string | undefined;
  findBrowser?: () => string | undefined;
  useCache?: boolean;
  verifyBrowser?: (executablePath: string) => Promise<void>;
}

let cachedKey: string | undefined;
let cachedResult: BrowserReadiness | undefined;

export function clearBrowserReadinessCache(): void {
  cachedKey = undefined;
  cachedResult = undefined;
}

/**
 * Checks whether Life's isolated browser binary and Stagehand extension are installed and publisher-verified.
 * Returns `"idle"` when ready for on-demand launch (idle is healthy), `"unavailable"` when missing or unsigned,
 * and `"unknown"` if verification timed out or couldn't finish.
 */
export async function checkBrowserReadiness(
  options: BrowserReadinessOptions = {}
): Promise<BrowserReadiness> {
  const findBrowser = options.findBrowser ?? findLifeBrowser;
  const extensionDir = options.extensionDir ?? stagehandExtensionDir;
  const verifyBrowser = options.verifyBrowser ?? verifyLifeBrowser;
  const useCache = options.useCache ?? true;

  const executable = findBrowser();
  const extension = extensionDir();
  if (executable === undefined || extension === undefined) {
    clearBrowserReadinessCache();
    return "unavailable";
  }

  const key = `${executable}\0${extension}`;
  if (useCache && cachedKey === key && cachedResult !== undefined) {
    return cachedResult;
  }

  try {
    await verifyBrowser(executable);
    if (useCache) {
      cachedKey = key;
      cachedResult = "idle";
    }
    return "idle";
  } catch (error) {
    clearBrowserReadinessCache();
    const message = error instanceof Error ? error.message : "";
    if (message.includes("couldn’t finish verifying")) {
      return "unknown";
    }
    return "unavailable";
  }
}
