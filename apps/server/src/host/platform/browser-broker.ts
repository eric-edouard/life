import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { localBrowser, Stagehand } from "@browserbasehq/stagehand";
import { z } from "zod";

import { findLifeBrowser } from "../../core/chrome";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { stagehandExtensionDir, verifyLifeBrowser } from "./browser-binary";
import type { Send } from "./browser-pipe";
import { pipeOf } from "./browser-pipe";
import { isolatedBrowserEnvOf, lockProfileDir } from "./browser-platform";
import type { PipeBroker } from "./pipe-broker";
import { createPipeBroker } from "./pipe-broker";
import { guardShoppingPages, type ShoppingPages } from "./shopping-pages";
import {
  deleteThrowawayProfile,
  makeThrowawayProfile,
  stopBrowser,
} from "./throwaway-profile";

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

const EXTENSION_READY_MS = 10_000;
const EXTENSION_POLL_MS = 100;

export interface LaunchIsolatedBrowserOptions {
  /** Override executable path (still passes publisher verification). */
  executablePath?: string;
  /** Opens a real window, minimised, which can be brought forward with its page as it is; a headless browser never can. */
  hasWindow?: boolean;
  localShop?: boolean;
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
  readonly shopping?: ShoppingPages;
  readonly stagehand: Stagehand;
  close: () => Promise<void>;
  /** Leave dialogs to the owner. Resume only if the untouched checkout returns to its worker. */
  leaveDialogs: (leave?: boolean) => void;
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

  const dir =
    (await options.makeTempDir?.()) ?? makeThrowawayProfile("browser");
  const profileDir = join(dir, "profile");

  let child: ChildProcess | undefined;
  let exited: Promise<void> | undefined;
  let spawnErrored = false;
  let broker: PipeBroker | undefined;
  let closed = false;
  let answersDialogs = true;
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
    // Chrome first, asked for nothing: the SDK's own close waits without a limit on a page that hangs.
    if (child !== undefined && exited !== undefined) {
      await stopBrowser(child, exited);
    }
    await deleteThrowawayProfile(dir);
    broker?.close().catch((error: unknown) => warnClose("broker", error));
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
      // Use the same narrow window for the headless checkout proof.
      ...(options.hasWindow === true || options.localShop === true
        ? ["--window-size=520,900"]
        : []),
      ...(options.hasWindow === true
        ? [
            "--no-startup-window",
            "--disable-backgrounding-occluded-windows",
            // Without display ticks on a locked Mac, Chrome never reports frame visibility.
            "--disable-frame-rate-limit",
            "--disable-renderer-backgrounding",
          ]
        : ["--headless=new", "about:blank"]),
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
      if (!answersDialogs) {
        return;
      }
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

    if (options.hasWindow === true) {
      // Opened here, not at the start: a start-up window would come in front of what he is doing.
      await send("Target.createTarget", {
        background: true,
        newWindow: true,
        url: "about:blank",
        windowState: "minimized",
      });
    }
    const shopping =
      options.hasWindow === true || options.localShop === true
        ? await guardShoppingPages(send, listen, options.localShop)
        : undefined;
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

    const browser = await localBrowser.connect({
      cdpUrl: broker.cdpUrl,
      extensionCdpUrl: broker.extensionCdpUrl,
    });
    const stagehand = await Stagehand.create({
      browser,
      // Each page would log the refused `WebMCP` beside the command's answer.
      logging: { level: "off" },
    });
    return {
      browser,
      close,
      leaveDialogs: (leave = true) => {
        answersDialogs = !leave;
        dialogs.length = 0;
      },
      send,
      shopping,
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
