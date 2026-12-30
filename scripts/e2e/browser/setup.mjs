// The Windows setup app's real modules, with no host helper or account.
// Serve only files listed here. A page URL never becomes a filesystem path.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export async function checkSetup(page, send, listen, root, sessionId) {
  const base = "https://setup.example.test";
  const host = join(root, "apps/server/src/host");
  const folder = join(host, "windows/setup");
  const files = new Map();
  for (const name of readdirSync(folder)) {
    if (/^setup(?:-[a-z-]+)?\.js$/.test(name))
      files.set("/" + name, readFileSync(join(folder, name)));
  }
  files.set(
    "/setup-catalog.js",
    readFileSync(new URL("./catalog.js", import.meta.url))
  );
  files.set(
    "/page-clock.js",
    readFileSync(join(host, "windows/page-clock.js"))
  );
  files.set(
    "/status/overview/overview-draw.js",
    readFileSync(join(host, "status/overview/overview-draw.js"))
  );
  files.set("/", readFileSync(join(folder, "index.html")));
  files.set("/setup.css", readFileSync(join(folder, "setup.css")));
  files.set("/life-l.svg", readFileSync(join(root, "assets/brand/life-l.svg")));
  let starts = 0,
    finishes = 0,
    resumed = false;
  function reply(request) {
    const body = JSON.parse(request.postData);
    if (body.args?.[0] !== "agent-service") return {};
    const ask = JSON.parse(body.input ?? "{}");
    if (ask.op === "list")
      return [
        {
          instanceId: "claudeAgent",
          label: "Claude",
          enabled: true,
          canSignIn: !finishes,
          signedIn: !!finishes,
          note: finishes ? undefined : "run claude auth login",
        },
      ];
    if (ask.op === "sign-in") {
      starts++;
      return { phase: "starting", flowId: "one" };
    }
    if (ask.op === "sign-in-state")
      return resumed
        ? { phase: "waiting", flowId: "one", pasteBack: "code" }
        : { phase: "starting", flowId: "one" };
    if (
      ask.op === "finish-sign-in" &&
      ask.flowId === "one" &&
      ask.callback === "synthetic#example"
    ) {
      finishes++;
      return { phase: "succeeded" };
    }
    return { phase: "failed" };
  }
  let failure;
  listen("Runtime.exceptionThrown", (_, session) => {
    if (session === sessionId) failure = Error("Setup page threw an exception");
  });
  await send("Runtime.enable", {}, sessionId);
  files.set("/integrations", "[]");
  listen("Fetch.requestPaused", ({ requestId, request }) => {
    const { origin, pathname } = new URL(request.url);
    if (origin !== base) {
      void send("Fetch.failRequest", {
        requestId,
        errorReason: "BlockedByClient",
      }).catch((error) => {
        failure = error;
      });
      return;
    }
    try {
      const content =
        files.get(pathname) ??
        (pathname === "/run"
          ? JSON.stringify(reply(request)) + "\nexit: 0"
          : pathname === "/app"
            ? '{"started":true}'
            : "{}");
      const type = pathname.endsWith(".js")
        ? "text/javascript"
        : pathname === "/"
          ? "text/html"
          : pathname.endsWith(".css")
            ? "text/css"
            : pathname.endsWith(".svg")
              ? "image/svg+xml"
              : "application/json";
      void send("Fetch.fulfillRequest", {
        requestId,
        responseCode: 200,
        responseHeaders: [
          { name: "Content-Type", value: type + "; charset=utf-8" },
        ],
        body: Buffer.from(content).toString("base64"),
      }).catch((error) => {
        failure = error;
      });
    } catch (error) {
      failure = error;
      void send("Fetch.failRequest", {
        requestId,
        errorReason: "Failed",
      }).catch(() => {});
    }
  });
  async function waitForText(text) {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (failure) throw failure;
      if (
        await page.evaluate(
          (value) => document.body.innerText.includes(value),
          text
        )
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error(
      "Missing synthetic setup state: " +
        text +
        " starts=" +
        starts +
        " finishes=" +
        finishes
    );
  }
  await page.goto(base + "/#synthetic&step=agents");
  await waitForText("Sign in");
  await page.locator("[data-agent-sign-in]").click({ timeout: 5000 });
  // Sign-in opens another tab. Return to the original before checking its state.
  await send("Page.bringToFront", {}, sessionId);
  await waitForText("Preparing to sign in.");
  resumed = true;
  await page.reload();
  await page.waitForSelector("#agent-paste", { timeout: 5000 });
  assert.equal(
    await page.evaluate(() => document.querySelector("#agent-paste")?.type),
    "password"
  );
  assert.equal(
    await page.evaluate(() =>
      Array.from(document.querySelectorAll("button")).some(
        (button) => button.innerText === "Done" && button.offsetWidth > 0
      )
    ),
    false
  );
  await page.locator("#agent-paste").fill("synthetic#example");
  await page.locator("[data-agent-finish]").click();
  await waitForText("Signed in");
  if (failure) throw failure;
  assert.deepEqual([starts, finishes], [1, 1]);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("signingIn")),
    null
  );
  console.log(
    "Windows setup resumed a masked synthetic code and submitted it once."
  );
}
