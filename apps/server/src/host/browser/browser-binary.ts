import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { LIFE_CODE_DIR } from "../../core/paths";
import type {
  FindLifeBrowserOptions,
  VerifyLifeBrowserOptions,
} from "../platform/browser-platform";
import {
  lifeBrowserCandidatesOf,
  verifyLifeBrowserOutcome,
} from "../platform/browser-platform";

export type {
  FindLifeBrowserOptions,
  VerifyBrowserOutcome,
  VerifyLifeBrowserOptions,
} from "../platform/browser-platform";
export {
  lifeBrowserCandidatesOf,
  verifyLifeBrowserOutcome,
} from "../platform/browser-platform";

/** First existing isolated browser executable, or undefined when none is installed. Not yet signature-verified. */
export function findLifeBrowser(
  options: FindLifeBrowserOptions = {}
): string | undefined {
  const exists = options.exists ?? existsSync;
  return lifeBrowserCandidatesOf(options).find((candidate) =>
    exists(candidate)
  );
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
