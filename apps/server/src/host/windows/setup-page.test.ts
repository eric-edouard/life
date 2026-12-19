import { afterAll, expect, test } from "bun:test";

import type { Browser } from "playwright-core";
import { chromium } from "playwright-core";

import { createSetupReporter } from "./setup-reporting";
import { serveSetup } from "./setup-server";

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
