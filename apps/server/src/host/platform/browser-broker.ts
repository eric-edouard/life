import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { localBrowser, Stagehand } from "@browserbasehq/stagehand";
import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  findLifeBrowser,
  stagehandExtensionDir,
  verifyLifeBrowser,
} from "./browser-binary";
import type { Send } from "./browser-pipe";
import { pipeOf } from "./browser-pipe";
import { isolatedBrowserEnvOf, lockProfileDir } from "./browser-platform";
import type { PipeBroker } from "./pipe-broker";
import { createPipeBroker } from "./pipe-broker";

export type { PipeBroker } from "./pipe-broker";
export { createPipeBroker } from "./pipe-broker";

// Supervised local launcher for Life's isolated Stagehand browser.
// Launches Chromium with `--remote-debugging-pipe` (never a public debugging port),
// bridges Stagehand's SDK and bundled extension through `createPipeBroker`, and cleans up process + profile on close.

const TargetList = z.object({
  targetInfos: z.array(z.object({ type: z.string(), url: z.string() })),
});

const Dialog = z.object({ message: z.string(), type: z.string() });
/** A yes to these goes on with what the page was doing; any other dialog asks something and is dismissed. */
const ACCEPTED_DIALOGS = new Set(["alert", "beforeunload"]);

const KILL_WAIT_MS = 3_000;
const EXTENSION_READY_MS = 10_000;
const EXTENSION_POLL_MS = 100;
const CLEANUP_RETRIES = 5;

export interface LaunchIsolatedBrowserOptions {
  /** Override executable path (still passes publisher verification). */
  executablePath?: string;
  /** Test hook for temp profile directory creation. */
  makeTempDir?: () => Promise<string>;
  /** Test hook for browser process spawning. */
  spawnBrowser?: (
    executable: string,
    args: readonly string[],
    dir: string,
    env: Record<string, string>
  ) => ChildProcess;
  /** Test hook for publisher verification (defaults to `verifyLifeBrowser`). */
  verify?: (executablePath: string) => Promise<void>;
}

export interface IsolatedBrowserSession {
  readonly browser: Awaited<ReturnType<typeof localBrowser.connect>>;
  readonly send: Send;
  readonly stagehand: Stagehand;
  close: () => Promise<void>;
  /** The words of the dialogs the page showed since the last call. */
  takeDialogs: () => string[];
}

const warnClose = (step: string, error: unknown): void => {
  log("run.error", {
    detail: step,
    error: errorOf(error),
    step: "isolated_browser.cleanup",
  });
};

/**
 * Launches a disposable, isolated Stagehand browser over a private CDP pipe (`--remote-debugging-pipe`).
 * Never uses personal profiles, never opens a public debugging port, and always removes its temporary profile on close.
 */
export async function launchIsolatedBrowser(
  options: LaunchIsolatedBrowserOptions = {}
): Promise<IsolatedBrowserSession> {
  const executable = options.executablePath ?? findLifeBrowser();
  if (executable === undefined) {
    throw new Error(
      "Life’s isolated browser isn’t installed on this computer."
    );
  }
  const verify = options.verify ?? verifyLifeBrowser;
  await verify(executable);
  const extension = stagehandExtensionDir();
  if (extension === undefined) {
    throw new Error("Stagehand’s bundled browser extension is missing.");
  }

  const makeTempDir =
    options.makeTempDir ?? (() => mkdtemp(join(tmpdir(), "life-browser-")));
  const dir = await makeTempDir();
  const profileDir = join(dir, "profile");

  let child: ChildProcess | undefined;
  let exited: Promise<void> | undefined;
  let spawnErrored = false;
  let broker: PipeBroker | undefined;
  let browser: Awaited<ReturnType<typeof localBrowser.connect>> | undefined;
  let stagehand: Stagehand | undefined;
  let closed = false;
  const dialogs: string[] = [];

  const isGone = (): boolean =>
    spawnErrored ||
    child === undefined ||
    child.exitCode !== null ||
    child.signalCode !== null;

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    if (stagehand !== undefined) {
      try {
        await stagehand.close();
      } catch (error) {
        warnClose("stagehand", error);
      }
    }
    if (browser !== undefined) {
      try {
        await browser.disconnect();
      } catch (error) {
        warnClose("browser", error);
      }
    }
    if (broker !== undefined) {
      try {
        await broker.close();
      } catch (error) {
        warnClose("broker", error);
      }
    }
    if (child !== undefined && !isGone()) {
      child.kill();
      const waitExit = exited ?? Promise.resolve();
      await Promise.race([
        waitExit,
        delay(KILL_WAIT_MS).then(() => {
          if (child !== undefined && !isGone()) {
            child.kill("SIGKILL");
          }
        }),
      ]);
      await waitExit;
    }
    try {
      await rm(dir, {
        force: true,
        maxRetries: CLEANUP_RETRIES,
        recursive: true,
        retryDelay: 200,
      });
    } catch (error) {
      warnClose("profile", error);
    }
  };

  try {
    await lockProfileDir(dir);
    const args = [
      "--remote-debugging-pipe",
      `--user-data-dir=${profileDir}`,
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      // Its profile is thrown away, so it needs no key from the login Keychain. Asking for one hangs every page load
      // behind a macOS dialog no one sees.
      "--use-mock-keychain",
      "--no-first-run",
      "--disable-sync",
      "--disable-background-networking",
      "--no-default-browser-check",
      "--headless=new",
      "about:blank",
    ];
    const env = isolatedBrowserEnvOf(dir);
    child = options.spawnBrowser
      ? options.spawnBrowser(executable, args, dir, env)
      : spawn(executable, args, {
          cwd: dir,
          env,
          stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
          windowsHide: true,
        });
    const proc = child;
    exited = new Promise<void>((resolve) => {
      proc.once("close", () => resolve());
      proc.once("error", () => {
        spawnErrored = true;
        resolve();
      });
    });
    const { listen, send } = pipeOf(proc, isGone);

    await send("Browser.getVersion", {});
    broker = await createPipeBroker(send, listen);
    // An open dialog freezes its page, and no one is there to close it.
    listen("Page.javascriptDialogOpening", (params, sessionId) => {
      const { message, type } = Dialog.parse(params);
      if (type !== "beforeunload") {
        dialogs.push(message);
      }
      send(
        "Page.handleJavaScriptDialog",
        { accept: ACCEPTED_DIALOGS.has(type) },
        sessionId
      ).catch((error: unknown) => warnClose("dialog", error));
    });

    const deadline = clock().getTime() + EXTENSION_READY_MS;
    let extensionReady = false;
    while (clock().getTime() < deadline && !isGone()) {
      const { targetInfos } = TargetList.parse(
        await send("Target.getTargets", {})
      );
      if (
        targetInfos.some(
          (t) =>
            t.type === "service_worker" &&
            t.url.startsWith("chrome-extension://")
        )
      ) {
        extensionReady = true;
        break;
      }
      await delay(EXTENSION_POLL_MS);
    }
    if (!extensionReady) {
      throw new Error(
        "Life’s browser extension didn’t start within the time limit."
      );
    }

    browser = await localBrowser.connect({
      cdpUrl: broker.cdpUrl,
      extensionCdpUrl: broker.extensionCdpUrl,
    });
    stagehand = await Stagehand.create({
      browser,
      // Each page would log the refused `WebMCP` beside the command's answer.
      logging: { level: "off" },
    });
    return {
      browser,
      close,
      send,
      stagehand,
      takeDialogs: () => dialogs.splice(0),
    };
  } catch (error) {
    await close();
    throw error;
  }
}

const PROOF_MS = 60_000;

/**
 * Loads a page from this computer in a fresh isolated browser, and throws when it doesn't come up. A signed browser that
 * starts is no proof: only a page that loads is. `life browser status` and packaging both ask this.
 */
export async function provePageLoads(
  options: LaunchIsolatedBrowserOptions = {}
): Promise<void> {
  const title = "Life’s browser works";
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<title>${title}</title>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const limit = new AbortController();
  const proof = async (): Promise<void> => {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The test page got no local port.");
    }
    const session = await launchIsolatedBrowser(options);
    try {
      const [page] = await session.browser.context.pages();
      await page?.goto(`http://127.0.0.1:${address.port}/`);
      if ((await page?.title()) !== title) {
        throw new Error(
          "Life’s browser opened, but its test page didn’t load."
        );
      }
    } finally {
      await session.close();
    }
  };
  try {
    await Promise.race([
      proof(),
      delay(PROOF_MS, undefined, { signal: limit.signal }).then(() => {
        throw new Error("Life’s browser stopped answering.");
      }),
    ]);
  } finally {
    limit.abort();
    server.closeAllConnections();
    server.close();
  }
}
