// Synthetic feasibility check only. No account, website, personal profile or model.
// Run via bun run e2e:browser on a disposable test host. Never use as a production broker.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Stagehand, localBrowser } from "@browserbasehq/stagehand";
import { WebSocketServer } from "ws";
import { z } from "zod";

import {
  attachToPage,
  pipeOf,
} from "../../../apps/server/src/host/platform/browser-pipe";
import { parseScriptArgs } from "../../shared/script-cli";
import { checkSetup, Paused } from "./setup";

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  options: {},
  usage: "usage: isolated.e2e.ts <absolute-browser-path>",
});
const executable = positionals[0];
if (executable === undefined || !isAbsolute(executable))
  throw new Error("Provide an absolute path to a test browser");
const extension = fileURLToPath(
  new URL("extension", import.meta.resolve("@browserbasehq/stagehand"))
);
const dir = await mkdtemp(join(tmpdir(), "life-synthetic-"));
const keys = new Set<string>();
const server = new WebSocketServer({
  host: "127.0.0.1",
  port: 0,
  verifyClient: ({ req }: { req: import("node:http").IncomingMessage }) =>
    keys.delete(req.url ?? ""),
});
await once(server, "listening");
const bound = server.address();
if (bound === null || typeof bound === "string") throw new Error("No port");
const address = `127.0.0.1:${bound.port}`;
function endpoint() {
  const path = `/${randomUUID()}`;
  keys.add(path);
  return `ws://${address}${path}`;
}
const chrome = spawn(
  executable,
  [
    "--remote-debugging-pipe",
    `--user-data-dir=${join(dir, "profile")}`,
    `--load-extension=${extension}`,
    `--disable-extensions-except=${extension}`,
    "--no-first-run",
    "--disable-sync",
    "--disable-background-networking",
    "--no-default-browser-check",
    "--headless=new",
    "about:blank",
  ],
  {
    cwd: dir,
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: dir,
      TMP: dir,
      LOCALAPPDATA: dir,
      USERPROFILE: dir,
      HOME: dir,
      TMPDIR: dir,
    },
  }
);
const closed = new Promise<void>((resolve) => {
  chrome.once("close", () => {
    resolve();
  });
});
const timer = setTimeout(() => {
  process.stderr.write("Browser check timed out");
  chrome.kill("SIGKILL");
  for (const client of server.clients) client.terminate();
  server.close();
  process.exitCode = 1;
}, 45000);
const { send, listen } = pipeOf(
  chrome,
  () => chrome.exitCode !== null || chrome.signalCode !== null
);
for (const method of [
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
]) {
  listen(method, (params, sessionId) => {
    for (const client of server.clients)
      client.send(JSON.stringify({ method, params, sessionId }));
  });
}
const Command = z.object({
  id: z.number(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
  sessionId: z.string().optional(),
});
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
    const fail = () => {
      client.send(
        JSON.stringify({
          id,
          sessionId,
          error: { code: -32000, message: "Test command refused" },
        })
      );
    };
    if (method.startsWith("WebMCP.")) {
      fail();
      return;
    }
    void send(method, params ?? {}, sessionId).then((result) => {
      client.send(JSON.stringify({ id, result, sessionId }));
    }, fail);
  });
});
async function refused(url: string) {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => {
      socket.close();
      reject(new Error("Unexpected access"));
    };
    socket.onerror = () => {
      resolve();
    };
  });
}

const account = "https://account.example.test";
const widget = "https://check.example.test";
const seen: [string, boolean][] = [];
let frame: string | undefined;
let active = true;
async function intercept({
  requestId,
  request,
  frameId,
  resourceType,
}: z.infer<typeof Paused>) {
  const { url, method } = request;
  let html;
  if (url === `${account}/`)
    html = '<title>fixture</title><iframe src="/child"></iframe>';
  if (url === `${account}/child`)
    html = `<iframe src="${widget}/widget"></iframe><iframe src="${
      widget
    }/other"></iframe>`;
  if (
    active &&
    url === `${widget}/widget` &&
    resourceType === "Document" &&
    method === "GET" &&
    frameId !== undefined &&
    frame === undefined
  ) {
    frame = frameId;
    html =
      '<script>(async()=>{await fetch("/submit",{method:"POST"});await fetch("/submit",{method:"POST"}).catch(()=>{})})()</script>';
  }
  if (
    url === `${widget}/submit` &&
    active &&
    frame === frameId &&
    method === "POST"
  ) {
    html = "ok";
    active = false;
  }
  if (url.startsWith(widget))
    seen.push([url.slice(widget.length), html !== undefined]);
  if (html !== undefined) {
    await send("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "text/html" }],
      body: Buffer.from(html).toString("base64"),
    });
    return;
  }
  await send("Fetch.failRequest", {
    requestId,
    errorReason: "BlockedByClient",
  });
}

try {
  await send("Browser.getVersion", {});
  assert.equal((await fetch(`http://${address}/json/version`)).status, 426);
  await refused(`ws://${address}/wrong`);
  const cdpUrl = endpoint();
  const extensionCdpUrl = endpoint();
  // Let the preloaded extension register before the SDK checks for it.
  for (let attempt = 0; attempt < 50; attempt++) {
    const { targetInfos } = z
      .object({
        targetInfos: z.array(z.object({ type: z.string(), url: z.string() })),
      })
      .parse(await send("Target.getTargets", {}));
    if (
      targetInfos.some(
        (target) =>
          target.type === "service_worker" &&
          target.url.startsWith("chrome-extension://")
      )
    )
      break;
    await delay(100);
  }
  const browser = await localBrowser.connect({ cdpUrl, extensionCdpUrl });
  const stagehand = await Stagehand.create({ browser });
  const [page] = await browser.context.pages();
  assert.ok(page);
  await page.goto("data:text/html,<title>isolated</title><h1>Test</h1>");
  assert.equal(await page.title(), "isolated");
  assert.ok((await page.screenshot()).length > 0);
  const { sessionId } = await attachToPage(send);
  let frameCount = 0;
  listen("Page.screencastFrame", (raw, session) => {
    if (session !== sessionId) return;
    const params = z
      .object({ data: z.string().min(1), sessionId: z.number() })
      .parse(raw);
    frameCount++;
    void send(
      "Page.screencastFrameAck",
      { sessionId: params.sessionId },
      sessionId
    ).catch(() => {
      process.exitCode = 1;
    });
  });
  await send(
    "Page.startScreencast",
    { format: "jpeg", maxWidth: 640, maxHeight: 480 },
    sessionId
  );
  for (let i = 0; i < 50; i++) {
    if (frameCount > 0) break;
    await delay(100);
  }
  await send("Page.stopScreencast", {}, sessionId);
  assert.ok(frameCount > 0);
  process.stdout.write(
    "Tab frame received with browser page tools disabled.\n"
  );
  assert.equal(keys.size, 0);
  await refused(cdpUrl);
  await refused(extensionCdpUrl);
  process.stdout.write(
    "Both clients connected. Discovery, unknown URL and replay refused.\n"
  );
  listen("Fetch.requestPaused", (params) => {
    intercept(Paused.parse(params)).catch(() => {
      process.exitCode = 1;
      chrome.kill();
    });
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await page.goto(`${account}/`);
  for (let i = 0; i < 50 && seen.length < 4; i++) await delay(100);
  assert.deepEqual(
    seen.filter(([path]) => path === "/submit"),
    [
      ["/submit", true],
      ["/submit", false],
    ]
  );
  assert.ok(seen.some(([path, allowed]) => path === "/other" && !allowed));
  process.stdout.write(
    "Nested fixture submitted once. Sibling and second POST refused.\n"
  );
  await checkSetup(
    page,
    send,
    listen,
    fileURLToPath(new URL("../../../", import.meta.url)),
    sessionId
  );
  await stagehand.close();
  await browser.disconnect();
} catch (error) {
  process.stderr.write(
    (error instanceof Error ? error.message : "Test failed")
      .replaceAll(/ws:\/\/[^ ]+/g, "[local]")
      .slice(0, 320)
  );
  process.exitCode = 1;
} finally {
  for (const client of server.clients) client.terminate();
  server.close();
  chrome.kill();
  await closed;
  clearTimeout(timer);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
