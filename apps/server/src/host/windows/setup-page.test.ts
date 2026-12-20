import { afterAll, expect, test } from "bun:test";

import type { Browser } from "playwright-core";
import { chromium } from "playwright-core";

import { setupPageUrlOf } from "./children";
import { createSetupReporter } from "./setup-reporting";
import { serveSetup } from "./setup-server";
import { trayStepOf } from "./supervise";

// Setup's page in headless Chrome over a fake helper: its first step draws, mark and answer, with no page error. A
// field read before the state ever set it (`S.busy`) once threw in every draw. Skipped where no Chrome is installed.

const setup = serveSetup(
  (args, _input, onLine) => {
    onLine(`ran ${args.join(" ")}`);
    return Promise.resolve({ code: 0 });
  },
  undefined,
  createSetupReporter({
    isFinished: () => true,
    read: () => undefined,
    send: () => undefined,
    write: () => undefined,
  })
);
const browser: Browser | null = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch(() => null);
afterAll(async () => {
  await browser?.close();
  setup.close();
});

test.skipIf(browser === null)(
  "the first step draws its mark and its answer with no page error",
  async () => {
    if (browser === null) {
      return;
    }
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      errors.push(error.stack ?? error.message);
    });
    await page.goto(setup.url);
    await page.locator("h2.q", { hasText: "Welcome to Life" }).waitFor();
    expect(errors).toEqual([]);
    await page.locator("#go", { hasText: "Start" }).waitFor({ timeout: 5000 });
    await page.locator(".mark svg").waitFor({ timeout: 5000 });
  },
  20_000
);

test.skipIf(!browser)(
  "Pair an app reopens a finished tab, even while unrelated checks stall",
  async () => {
    if (!browser) return;
    const page = await browser.newPage();
    const computer = Promise.withResolvers<void>();
    let pairs = 0;
    let stall = false;
    try {
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started: true, phonePaired: true } })
      );
      await page.route("**/settings", (route) => route.fulfill({ json: {} }));
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", async (route) => {
        const { args } = route.request().postDataJSON();
        if (args[0] === "computer" && stall) await computer.promise;
        if (args[0] === "pair") pairs++;
        await route.fulfill({
          body:
            args[0] === "pair"
              ? "life://pair?code=EXAMPLE\nexit: 0"
              : "{}\nexit: 0",
        });
      });
      await page.goto(setup.url);
      await page.getByText("Life is set up", { exact: true }).waitFor();
      await page.evaluate(() => sessionStorage.setItem("done", "1"));
      stall = true;
      await page.goto(setupPageUrlOf(setup.url, trayStepOf("pair-an-app")));
      const show = page.getByText("Show the code");
      await show.waitFor({ timeout: 3500 });
      expect(pairs).toBe(0);
      await show.click();
      await page.locator("#qr svg").waitFor({ timeout: 3000 });
      computer.resolve();
      await page.locator(".mark svg").waitFor();
      expect(await page.locator(".code").innerText()).toContain("EXAMPLE");
      expect(pairs).toBe(1);
      expect(
        await page.evaluate(() => sessionStorage.getItem("done"))
      ).toBeNull();
    } finally {
      computer.resolve();
      await page.close();
    }
  },
  15000
);

test.skipIf(!browser)(
  "Google decline, retry, Cancel, and Back on the arrow all leave setup usable",
  async () => {
    if (!browser) return;
    const page = await browser.newPage();
    let attempts = 0;
    let connected = false;
    const finish = Promise.withResolvers<void>();
    try {
      page.setDefaultTimeout(3500);
      await page.route("**/app", (route) =>
        route.fulfill({
          json: { started: true, owner: { email: "reader@example.com" } },
        })
      );
      await page.route("**/settings", (route) => route.fulfill({ json: {} }));
      await page.route("**/integrations", (route) =>
        route.fulfill({
          json: [
            {
              id: "google",
              group: "sources",
              name: "Google",
              state: connected ? "working" : "off",
            },
          ],
        })
      );
      await page.route("**/run", async (route) => {
        const { args } = route.request().postDataJSON();
        if (args[0] === "connect-google") {
          attempts++;
          if (attempts === 1) {
            await route.fulfill({ body: "error: Sign-in declined\nexit: 1" });
            return;
          }
          await finish.promise;
        }
        await route.fulfill({ body: "{}\nexit: 0" });
      });
      const sources = setupPageUrlOf(setup.url, "sources");
      await page.goto(sources);
      const tick = page.locator('[data-src="google"]');
      await tick.click();
      await page.locator("#go").click();
      await page.getByText("Sign-in declined").waitFor();
      expect(await tick.getAttribute("aria-checked")).toBe("false");
      expect(await page.locator("#go").innerText()).toBe("Skip for now");
      await tick.click();
      await page.locator("#go").click();
      await page.locator("#cancel").click();
      expect(await tick.getAttribute("aria-checked")).toBe("false");
      await page.locator("#go").click();
      await tick.waitFor({ state: "detached" });
      connected = true;
      await page.goto(sources);
      await page.locator("#extra-google").fill("second@example.com");
      await page.locator("[data-add-google]").click();
      await page.locator("#cancel").waitFor();
      await page.locator("#back path").dispatchEvent("click");
      await tick.waitFor({ state: "detached" });
      finish.resolve();
      await page.goto(sources);
      await page.locator("#extra-google").waitFor();
      expect(await tick.getAttribute("aria-checked")).toBe("true");
      expect(attempts).toBe(3);
    } finally {
      finish.resolve();
      await page.close();
    }
  },
  18000
);
