// Synthetic feasibility check only. No account, website, personal profile or model.
// Copy this file and host/platform/browser-pipe.ts to a fresh temporary directory
// with its fixtures via run.mjs. Never use as a production broker.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Stagehand, localBrowser } from "@browserbasehq/stagehand";
import { WebSocketServer } from "ws";

import { attachToPage, pipeOf } from "./browser-pipe.ts";

const executable = process.argv[2];
assert(isAbsolute(executable));
const extension = fileURLToPath(
  new URL(
    "./node_modules/@browserbasehq/stagehand/dist/extension",
    import.meta.url
  )
);
const dir = join(process.cwd(), "life-synthetic");
await mkdir(dir);
const keys = new Set();
const server = new WebSocketServer({
  host: "127.0.0.1",
  port: 0,
  verifyClient: ({ req }) => keys.delete(req.url),
});
await once(server, "listening");
const address = "127.0.0.1:" + server.address().port;
function endpoint() {
  const path = "/" + randomUUID();
  keys.add(path);
  return "ws://" + address + path;
}
const chrome = spawn(
  executable,
  [
    "--remote-debugging-pipe",
    "--user-data-dir=" + join(dir, "profile"),
    "--load-extension=" + extension,
    "--disable-extensions-except=" + extension,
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
const closed = new Promise((resolve) => chrome.once("close", resolve));
const timer = setTimeout(() => {
  console.error("Browser check timed out");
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
server.on("connection", (client) =>
  client.on("message", async (raw) => {
    const { id, method, params, sessionId } = JSON.parse(raw);
    try {
      if (method.startsWith("WebMCP."))
        throw Error("No page tools in this fixture");
      const result = await send(method, params ?? {}, sessionId);
      client.send(JSON.stringify({ id, result, sessionId }));
    } catch (error) {
      client.send(
        JSON.stringify({
          id,
          error: { code: -32000, message: error.message },
          sessionId,
        })
      );
    }
  })
);

async function refused(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = () => {
      socket.close();
      reject(Error("Unexpected access"));
    };
    socket.onerror = resolve;
  });
}

const account = "https://account.example.test",
  widget = "https://check.example.test";
const seen = [];
let frame,
  active = true;
async function intercept({ requestId, request, frameId, resourceType }) {
  const { url, method } = request;
  let html;
  if (url === account + "/")
    html = '<title>fixture</title><iframe src="/child"></iframe>';
  if (url === account + "/child")
    html =
      '<iframe src="' +
      widget +
      '/widget"></iframe><iframe src="' +
      widget +
      '/other"></iframe>';
  if (
    active &&
    url === widget + "/widget" &&
    resourceType === "Document" &&
    method === "GET" &&
    !frame
  ) {
    frame = frameId;
    html =
      '<script>(async()=>{await fetch("/submit",{method:"POST"});await fetch("/submit",{method:"POST"}).catch(()=>{})})()</script>';
  }
  if (
    url === widget + "/submit" &&
    active &&
    frame === frameId &&
    method === "POST"
  ) {
    html = "ok";
    active = false;
  }
  if (url.startsWith(widget)) seen.push([url.slice(widget.length), !!html]);
  if (html)
    await send("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "text/html" }],
      body: Buffer.from(html).toString("base64"),
    });
  else
    await send("Fetch.failRequest", {
      requestId,
      errorReason: "BlockedByClient",
    });
}

try {
  console.log((await send("Browser.getVersion", {})).product);
  assert.equal(
    (await fetch("http://" + address + "/json/version")).status,
    426
  );
  await refused("ws://" + address + "/wrong");
  const cdpUrl = endpoint(),
    extensionCdpUrl = endpoint();
  // Let the preloaded extension register before the SDK checks for it.
  for (let attempt = 0; attempt < 50; attempt++) {
    const { targetInfos } = await send("Target.getTargets", {});
    if (
      targetInfos.some(
        (target) =>
          target.type === "service_worker" &&
          target.url.startsWith("chrome-extension://")
      )
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const browser = await localBrowser.connect({ cdpUrl, extensionCdpUrl });
  const stagehand = await Stagehand.create({ browser });
  const [page] = await browser.context.pages();
  await page.goto("data:text/html,<title>isolated</title><h1>Test</h1>");
  assert.equal(await page.title(), "isolated");
  assert((await page.screenshot()).length > 0);
  const { sessionId } = await attachToPage(send);
  let frameCount = 0;
  listen("Page.screencastFrame", (params, session) => {
    if (session !== sessionId || !params.data?.length) return;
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
  for (let i = 0; i < 50 && !frameCount; i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  await send("Page.stopScreencast", {}, sessionId);
  assert(frameCount > 0);
  console.log("Tab frame received with browser page tools disabled.");
  assert.equal(keys.size, 0);
  await refused(cdpUrl);
  await refused(extensionCdpUrl);
  console.log(
    "Both clients connected. Discovery, unknown URL and replay refused."
  );
  listen("Fetch.requestPaused", (params) => {
    intercept(params).catch(() => {
      process.exitCode = 1;
      chrome.kill();
    });
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await page.goto(account + "/");
  for (let i = 0; i < 50 && seen.length < 4; i++)
    await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(
    seen.filter(([path]) => path === "/submit"),
    [
      ["/submit", true],
      ["/submit", false],
    ]
  );
  assert(seen.some(([path, allowed]) => path === "/other" && !allowed));
  console.log(
    "Nested fixture submitted once. Sibling and second POST refused."
  );
  const { checkSetup } = await import("./setup.mjs");
  try {
    await checkSetup(page, send, listen, process.argv[3], sessionId);
  } catch (error) {
    console.error(
      "Synthetic setup stopped",
      await page
        .evaluate(() => ({
          hasSignIn: !!document.querySelector("[data-agent-sign-in]"),
          hasCode: !!document.querySelector("#agent-paste"),
          hasContinue: !!document.querySelector("[data-agent-finish]"),
          pending: !!sessionStorage.getItem("signingIn"),
        }))
        .catch(() => "Page unavailable")
    );
    throw error;
  }
  await stagehand.close();
  await browser.disconnect();
} catch (error) {
  console.error(
    error.message.replaceAll(/ws:\/\/[^ ]+/g, "[local]").slice(0, 320)
  );
  process.exitCode = 1;
} finally {
  for (const client of server.clients) client.terminate();
  server.close();
  chrome.kill();
  await closed;
  clearTimeout(timer);
}
