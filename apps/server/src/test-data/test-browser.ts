import "./only-in-tests";
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  chromeEnvOf,
  findLifeBrowser,
  findSignInBrowser,
} from "../core/chrome";
import { isMac, WINDOWS } from "../core/platform";
import type { Listen, Send } from "../host/platform/browser-pipe";
import { pipeOf } from "../host/platform/browser-pipe";
import {
  CdpContextResult,
  CdpSessionResult,
  CdpTargetCreated,
  CdpTargetResult,
} from "./test-browser-network";
import { TestPage } from "./test-browser-page";

export type {
  TestElementHandle,
  TestFilePayload,
} from "./test-browser-locator";
export { TestLocator } from "./test-browser-locator";
export type {
  TestRequest,
  TestResponse,
  TestRoute,
} from "./test-browser-network";
export { TestPage } from "./test-browser-page";

// Test-only headless Chromium driver over Life's private `--remote-debugging-pipe` (`browser-pipe.ts`).
// Drives UI unit tests and Windows setup E2E with zero external browser-driver package.

export interface TestBrowserContextOptions {
  colorScheme?: "dark" | "light" | "no-preference";
  permissions?: string[];
  reducedMotion?: "no-preference" | "reduce";
  viewport?: { height: number; width: number };
}

export class TestBrowser {
  private closed = false;
  private readonly pages = new Map<string, TestPage>();
  private readonly proc: ChildProcess;
  private readonly profileDir: string;
  private readonly send: Send;

  constructor(
    proc: ChildProcess,
    profileDir: string,
    send: Send,
    listen: Listen
  ) {
    this.proc = proc;
    this.profileDir = profileDir;
    this.send = send;
    for (const method of [
      "Page.loadEventFired",
      "Page.frameNavigated",
      "Page.navigatedWithinDocument",
      "Runtime.exceptionThrown",
      "Runtime.consoleAPICalled",
      "Network.requestWillBeSent",
      "Network.responseReceived",
      "Network.loadingFinished",
      "Network.loadingFailed",
      "Fetch.requestPaused",
    ]) {
      listen(method, (params, sid) => {
        if (sid !== undefined) {
          this.pages.get(sid)?.handleEvent(method, params);
        }
      });
    }
    listen("Target.targetCreated", (params) => {
      const { targetInfo } = CdpTargetCreated.parse(params);
      for (const page of this.pages.values()) {
        page.handleTarget(targetInfo);
      }
    });
  }

  async newPage(options?: TestBrowserContextOptions): Promise<TestPage> {
    const { browserContextId } = CdpContextResult.parse(
      await this.send("Target.createBrowserContext", {})
    );
    const { targetId } = CdpTargetResult.parse(
      await this.send("Target.createTarget", {
        browserContextId,
        url: "about:blank",
      })
    );
    const { sessionId } = CdpSessionResult.parse(
      await this.send("Target.attachToTarget", {
        flatten: true,
        targetId,
      })
    );
    const page = new TestPage(
      this.send,
      sessionId,
      targetId,
      browserContextId,
      () => {
        this.pages.delete(sessionId);
      }
    );
    this.pages.set(sessionId, page);
    await Promise.all([
      this.send("Page.enable", {}, sessionId),
      this.send("Runtime.enable", {}, sessionId),
      this.send("DOM.enable", {}, sessionId),
      this.send("Network.enable", {}, sessionId),
    ]);
    if (options?.viewport !== undefined) {
      await page.setViewportSize(options.viewport);
    }
    await page.emulateMedia({
      ...(options?.colorScheme !== undefined
        ? { colorScheme: options.colorScheme }
        : {}),
      reducedMotion: options?.reducedMotion ?? "no-preference",
    });
    if (options?.permissions !== undefined && options.permissions.length > 0) {
      const mapped = options.permissions.map((p) =>
        p === "clipboard-read"
          ? "clipboardReadWrite"
          : p === "clipboard-write"
            ? "clipboardSanitizedWrite"
            : p
      );
      await this.send("Browser.grantPermissions", {
        browserContextId,
        permissions: mapped,
      });
    }
    return page;
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      this.proc.kill();
    } catch {
      // Already exited.
    }
    try {
      await rm(this.profileDir, { force: true, recursive: true });
    } catch {
      // Temporary profile dir may already be removed.
    }
  }
}

const LINUX_CHROME_CANDIDATES = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
] as const;

/**
 * Finds a Chromium executable for headless UI tests: Life's Chrome for Testing, then installed Chrome/Edge,
 * then standard Linux system Chrome/Chromium paths (used on hosted Ubuntu CI runners).
 */
export function findTestBrowserExecutable(options?: {
  exists?: (path: string) => boolean;
  platform?: NodeJS.Platform;
}): string | undefined {
  const exists = options?.exists ?? existsSync;
  const platform =
    options?.platform ?? (WINDOWS ? "win32" : isMac ? "darwin" : "linux");
  const found =
    findLifeBrowser({ exists }) ??
    findSignInBrowser({ exists, windows: platform === "win32" })?.path;
  if (found !== undefined) {
    return found;
  }
  if (platform === "linux") {
    return LINUX_CHROME_CANDIDATES.find((candidate) => exists(candidate));
  }
  return undefined;
}

/**
 * Launches headless Chromium over Life's private CDP pipe (`--remote-debugging-pipe`) for UI tests and E2E scripts.
 * Prefers Life's Chrome for Testing, then installed desktop Chrome/Edge, then Linux system Chrome/Chromium.
 * Returns `null` when no browser is installed.
 */
export async function launchTestBrowser(options?: {
  args?: readonly string[];
  executablePath?: string;
  throwOnMissing?: boolean;
}): Promise<TestBrowser | null> {
  const executable = options?.executablePath ?? findTestBrowserExecutable();
  if (executable === undefined) {
    if (options?.throwOnMissing === true) {
      throw new Error("No Chromium browser installed for test-browser");
    }
    return null;
  }
  const profileDir = await mkdtemp(join(tmpdir(), "life-test-browser-"));
  let gone = false;
  let proc: ChildProcess | undefined;
  try {
    proc = spawn(
      executable,
      [
        "--headless=new",
        "--remote-debugging-pipe",
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-sync",
        ...(options?.args ?? []),
        "about:blank",
      ],
      {
        env: chromeEnvOf({ windows: WINDOWS }),
        stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
        windowsHide: true,
      }
    );
    proc.once("exit", () => {
      gone = true;
    });
    proc.once("error", () => {
      gone = true;
    });
    const { listen, send } = pipeOf(proc, () => gone);
    await send("Browser.getVersion", {}, undefined, 30_000);
    const browser = new TestBrowser(proc, profileDir, send, listen);
    await send("Target.setDiscoverTargets", { discover: true });
    return browser;
  } catch (error: unknown) {
    try {
      proc?.kill();
    } catch {
      // Already exited.
    }
    try {
      await rm(profileDir, { force: true, recursive: true });
    } catch {
      // Temporary profile dir may already be removed.
    }
    if (options?.throwOnMissing === true) {
      throw error;
    }
    return null;
  }
}
