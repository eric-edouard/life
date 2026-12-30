import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { localBrowser, Stagehand } from "@browserbasehq/stagehand";
import { WebSocketServer } from "ws";
import { z } from "zod";

import { chromeEnvOf } from "../../core/chrome";
import { WINDOWS } from "../../core/platform";
import type { Listen, Send } from "../platform/browser-pipe";
import { pipeOf } from "../platform/browser-pipe";
import {
  findLifeBrowser,
  stagehandExtensionDir,
  verifyLifeBrowser,
} from "./browser-binary";

// Supervised local pipe broker for Life's isolated Stagehand browser.
// Launches Chromium with `--remote-debugging-pipe` (never a public debugging port),
// bridges Stagehand's SDK and bundled extension over two one-use authenticated loopback WebSocket URLs,
// refuses HTTP discovery, unknown paths, replay, and `WebMCP.*` commands, and cleans up process + profile on close.

const FORWARDED_CDP_EVENTS = [
  "Target.attachedToTarget",
  "Target.detachedFromTarget",
  "Target.targetCreated",
  "Target.targetInfoChanged",
  "Target.targetDestroyed",
  "Runtime.bindingCalled",
  "Runtime.executionContextCreated",
  "Runtime.executionContextsCleared",
  "Runtime.executionContextDestroyed",
  "Page.frameNavigated",
  "Page.frameAttached",
  "Page.frameDetached",
  "Page.lifecycleEvent",
  "Page.loadEventFired",
  "Page.domContentEventFired",
  "Page.frameStoppedLoading",
] as const;

const Command = z.object({
  id: z.number(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
  sessionId: z.string().optional(),
});

const TargetList = z.object({
  targetInfos: z.array(z.object({ type: z.string(), url: z.string() })),
});

const KILL_WAIT_MS = 3_000;
const EXTENSION_READY_MS = 10_000;
const EXTENSION_POLL_MS = 100;
const CLEANUP_RETRIES = 5;

export interface PipeBroker {
  readonly address: string;
  readonly cdpUrl: string;
  readonly extensionCdpUrl: string;
  close: () => Promise<void>;
}

/**
 * Creates a loopback WebSocket broker over an existing CDP pipe (`send` / `listen`).
 * Mints exactly two single-use UUID endpoints (`cdpUrl`, `extensionCdpUrl`), denies HTTP discovery (426),
 * unknown paths, replay, and `WebMCP.*` methods.
 */
export async function createPipeBroker(
  send: Send,
  listen: Listen
): Promise<PipeBroker> {
  const keys = new Set<string>();
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    verifyClient: ({ req }: { req: IncomingMessage }) =>
      keys.delete(req.url ?? ""),
  });
  await once(server, "listening");
  const bound = server.address();
  if (bound === null || typeof bound === "string") {
    server.close();
    throw new Error("Browser broker failed to bind loopback port");
  }
  const address = `127.0.0.1:${bound.port}`;
  const mintEndpoint = (): string => {
    const path = `/${randomUUID()}`;
    keys.add(path);
    return `ws://${address}${path}`;
  };

  for (const method of FORWARDED_CDP_EVENTS) {
    listen(method, (params, sessionId) => {
      const payload = JSON.stringify({ method, params, sessionId });
      for (const client of server.clients) {
        if (client.readyState === client.OPEN) {
          client.send(payload);
        }
      }
    });
  }

  server.on("connection", (client) => {
    client.on("message", (raw) => {
      if (!Buffer.isBuffer(raw)) {
        client.terminate();
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(raw.toString("utf8"));
      } catch {
        client.terminate();
        return;
      }
      const parsed = Command.safeParse(message);
      if (!parsed.success) {
        client.terminate();
        return;
      }
      const { id, method, params, sessionId } = parsed.data;
      const fail = (reason = "Command refused") => {
        if (client.readyState === client.OPEN) {
          client.send(
            JSON.stringify({
              error: { code: -32_000, message: reason },
              id,
              sessionId,
            })
          );
        }
      };
      if (method.startsWith("WebMCP.")) {
        fail("WebMCP is disabled in Life’s browser");
        return;
      }
      void send(method, params ?? {}, sessionId).then(
        (result) => {
          if (client.readyState === client.OPEN) {
            client.send(JSON.stringify({ id, result, sessionId }));
          }
        },
        () => {
          fail("Browser command failed");
        }
      );
    });
  });

  const cdpUrl = mintEndpoint();
  const extensionCdpUrl = mintEndpoint();

  const close = async (): Promise<void> => {
    keys.clear();
    for (const client of server.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return { address, cdpUrl, close, extensionCdpUrl };
}

export interface LaunchIsolatedBrowserOptions {
  /** Override executable path (must still pass publisher verification unless `skipVerify` is true in tests). */
  executablePath?: string;
  /** Extra Chromium flags for tests (e.g. self-signed localhost fixture). */
  extraArgs?: readonly string[];
  /** Skip publisher signature verification (tests only). */
  skipVerify?: boolean;
}

export interface IsolatedBrowserSession {
  readonly browser: Awaited<ReturnType<typeof localBrowser.connect>>;
  readonly listen: Listen;
  readonly send: Send;
  readonly stagehand: Stagehand;
  close: () => Promise<void>;
}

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
  if (!options.skipVerify) {
    await verifyLifeBrowser(executable);
  }
  const extension = stagehandExtensionDir();
  if (extension === undefined) {
    throw new Error("Stagehand’s bundled browser extension is missing.");
  }

  const dir = await mkdtemp(join(tmpdir(), "life-browser-"));
  if (!WINDOWS) {
    await chmod(dir, 0o700);
  }

  const profileDir = join(dir, "profile");
  const child = spawn(
    executable,
    [
      "--remote-debugging-pipe",
      `--user-data-dir=${profileDir}`,
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      "--no-first-run",
      "--disable-sync",
      "--disable-background-networking",
      "--no-default-browser-check",
      "--headless=new",
      ...(options.extraArgs ?? []),
      "about:blank",
    ],
    {
      cwd: dir,
      env: chromeEnvOf({ home: dir, tmp: dir }),
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      windowsHide: true,
    }
  );

  const exited = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
  const isGone = (): boolean =>
    child.exitCode !== null || child.signalCode !== null;
  const { listen, send } = pipeOf(child, isGone);

  let broker: PipeBroker | undefined;
  let browser: Awaited<ReturnType<typeof localBrowser.connect>> | undefined;
  let stagehand: Stagehand | undefined;
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    await stagehand?.close().catch(() => undefined);
    await browser?.disconnect().catch(() => undefined);
    await broker?.close().catch(() => undefined);
    if (!isGone()) {
      child.kill();
      await Promise.race([
        exited,
        delay(KILL_WAIT_MS).then(() => {
          if (!isGone()) {
            child.kill("SIGKILL");
          }
        }),
      ]);
      await exited;
    }
    await rm(dir, {
      force: true,
      maxRetries: CLEANUP_RETRIES,
      recursive: true,
      retryDelay: 200,
    }).catch(() => undefined);
  };

  try {
    await send("Browser.getVersion", {});
    broker = await createPipeBroker(send, listen);

    const deadline = Date.now() + EXTENSION_READY_MS;
    let extensionReady = false;
    while (Date.now() < deadline && !isGone()) {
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
    stagehand = await Stagehand.create({ browser });
    return { browser, close, listen, send, stagehand };
  } catch (error) {
    await close();
    throw error;
  }
}
