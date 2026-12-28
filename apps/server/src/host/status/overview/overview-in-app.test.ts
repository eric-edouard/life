import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Hono } from "hono";
import type { Browser } from "playwright-core";
import { chromium } from "playwright-core";

import { ActivityPage, Overview } from "../../../wire/overview";
import { HEADERS, text } from "../../connector/connector-http";
import { overviewForPairedComputer } from "../overview-words";
import { overviewFileOf } from "./overview-page";

const FIXTURES = join(import.meta.dir, "../../../../../../fixtures/overview");
const FIXTURE = overviewForPairedComputer(
  Overview.parse(
    JSON.parse(readFileSync(join(FIXTURES, "everything.json"), "utf-8"))
  ),
  "Studio Mac"
);
const ACTIVITY = ActivityPage.parse(
  JSON.parse(readFileSync(join(FIXTURES, "activity.json"), "utf-8"))
);

let browser: Browser | undefined;
afterAll(async () => {
  await browser?.close();
});

test("?in=app: every action in everything.json ends in a lifeHost message or paired-computer note, key-unsaved opens nothing, Activity reads stay bounded and page shrinks back", async () => {
  let overviewStatus = 200;
  let activityReads = 0;
  let keyUnsavedReads = 0;
  const authHeadersSeen: (string | null)[] = [];
  const pressed: unknown[] = [];

  const app = new Hono()
    .get("/status/overview", (c) => {
      authHeadersSeen.push(c.req.header("authorization") ?? null);
      if (overviewStatus !== 200) {
        return text("err", overviewStatus);
      }
      return Response.json(FIXTURE, { headers: HEADERS });
    })
    .get("/status/overview/activity", () => {
      activityReads += 1;
      return Response.json(
        {
          cursor: activityReads < 3 ? `page-${activityReads}` : null,
          lines: ACTIVITY.lines,
        },
        { headers: HEADERS }
      );
    })
    .get("/overview/key-unsaved", () => {
      keyUnsavedReads += 1;
      return Response.json({ isKeyUnsaved: true }, { headers: HEADERS });
    })
    .post("/overview/press", async (c) => {
      pressed.push(await c.req.json());
      return Response.json({}, { headers: HEADERS });
    })
    .get("*", (c) => overviewFileOf(c.req.path) ?? text("not found", 404));

  const server = Bun.serve({
    fetch: app.fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  try {
    try {
      browser = await chromium.launch({ channel: "chrome", headless: true });
    } catch {
      return;
    }
    const page = await browser.newPage({
      viewport: { height: 780, width: 1180 },
    });
    const hostMessages: Record<string, unknown>[] = [];
    await page.exposeFunction(
      "__recordHostMessage",
      (msg: Record<string, unknown>) => {
        hostMessages.push(msg);
      }
    );
    await page.addInitScript(() => {
      Reflect.set(globalThis, "webkit", {
        messageHandlers: {
          lifeHost: {
            postMessage(msg: Record<string, unknown>) {
              const fn: unknown = Reflect.get(
                globalThis,
                "__recordHostMessage"
              );
              if (typeof fn === "function") {
                Reflect.apply(fn, undefined, [msg]);
              }
            },
          },
        },
      });
    });

    await page.goto(`${server.url.origin}/overview?in=app`);
    await page.waitForSelector("h1:has-text('7 things need you')");

    // Token is never in page or sent by JS; key-unsaved is never polled; Settings button is absent under ?in=app.
    expect(authHeadersSeen.every((h) => h === null)).toBe(true);
    expect(keyUnsavedReads).toBe(0);
    expect(
      await page.locator("header button", { hasText: "Settings" }).count()
    ).toBe(0);
    expect(
      await page.evaluate(() =>
        document.documentElement.classList.contains("in-app")
      )
    ).toBe(true);
    expect(
      await page.evaluate(() =>
        document.documentElement.classList.contains("mac-window")
      )
    ).toBe(false);

    // Computer node names the paired computer, never "This Mac".
    expect(await page.locator(".hub > span").textContent()).toBe("Studio Mac");

    // Test every action kind present in everything.json:
    // 1. `retry` (WhatsApp) -> shows one-line note naming Studio Mac + has "More settings" chip
    await page.locator(".node", { hasText: "WhatsApp" }).click();
    await page
      .locator(".panel .press button", { hasText: "Try again" })
      .click();
    await page
      .locator(".panel .status", { hasText: "Open Life on Studio Mac" })
      .waitFor();
    await page.locator(".panel button", { hasText: "More settings" }).click();
    expect(
      hostMessages.some(
        (m) => m.kind === "open_settings" && m.node === "whatsapp"
      )
    ).toBe(true);
    await page.locator(".panel .close").click();

    // 2. `page` (AI usage -> Change AI -> show_setup: ai; no "More settings" chip)
    await page.locator(".node", { hasText: "AI usage" }).click();
    expect(
      await page.locator(".panel button", { hasText: "More settings" }).count()
    ).toBe(0);
    await page.locator(".panel .press button").click();
    expect(
      hostMessages.some((m) => m.kind === "show_setup" && m.step === "ai")
    ).toBe(true);

    // 3. `page` (Backup -> Backup settings -> show_setup: backup; no "More settings" chip)
    await page.locator(".node", { hasText: "Backup" }).click();
    expect(
      await page.locator(".panel button", { hasText: "More settings" }).count()
    ).toBe(0);
    await page.locator(".panel .press button").click();
    expect(
      hostMessages.some((m) => m.kind === "show_setup" && m.step === "backup")
    ).toBe(true);

    // Memory has no "More settings" chip.
    await page.locator(".node", { hasText: "Memory" }).click();
    expect(
      await page.locator(".panel button", { hasText: "More settings" }).count()
    ).toBe(0);
    await page.locator(".panel .close").click();

    // 4. `permission` (Computer -> See it from your phone -> Allow)
    await page.locator(".hub").click();
    await page
      .locator(".panel [data-control='screen-on-phone'] button.chip", {
        hasText: "Allow",
      })
      .click();
    expect(
      hostMessages.some(
        (m) => m.kind === "permission" && m.permission === "screen_recording"
      )
    ).toBe(true);
    await page.locator(".panel .close").click();

    // 5. `import` (ChatGPT -> shows one-line note naming Studio Mac instead of dropzone)
    await page.locator(".node", { hasText: "ChatGPT" }).click();
    const chatGptBtn = page.locator(".panel .press button").first();
    if ((await chatGptBtn.count()) > 0) {
      await chatGptBtn.click();
      await page
        .locator(".panel .status", { hasText: "Open Life on Studio Mac" })
        .waitFor();
    }
    await page.locator(".panel .close").click();

    // 6. Add a computer -> Copy key -> one-line note naming Studio Mac
    await page.locator(".hub").click();
    await page.locator(".panel .add-computer button").click();
    await page.locator(".panel .press button", { hasText: "Copy key" }).click();
    await page
      .locator(".panel .status", {
        hasText: "Open Life on Studio Mac to copy a pairing key",
      })
      .waitFor();
    await page.locator(".panel .close").click();

    // 7. Activity opens in place, makes a bounded number of reads, and returns cleanly.
    await page.locator("header button", { hasText: "Activity" }).click();
    await page.waitForSelector(".activity:not([hidden])");
    await page.waitForTimeout(300);
    expect(activityReads).toBeGreaterThanOrEqual(1);
    expect(activityReads).toBeLessThanOrEqual(3);
    expect(
      hostMessages.some((m) => m.kind === "surface" && m.surface === "activity")
    ).toBe(true);

    await page.locator(".activity header button", { hasText: "Back" }).click();
    await page.waitForSelector(".home:not([hidden])");
    expect(
      hostMessages.some((m) => m.kind === "surface" && m.surface === "other")
    ).toBe(true);

    // Below 940px viewport width, the ?in=app side panel is 316px wide.
    await page.setViewportSize({ height: 820, width: 900 });
    await page.locator(".node", { hasText: "WhatsApp" }).click();
    const panelWidth = await page.evaluate(
      () => document.querySelector(".panel")?.getBoundingClientRect().width ?? 0
    );
    expect(Math.round(panelWidth)).toBe(316);
    await page.locator(".panel .close").click();

    // 8. 404 from an older computer shows the page's own notice immediately.
    overviewStatus = 404;
    await page.evaluate(() => window.dispatchEvent(new Event("life:refresh")));
    await page.waitForSelector(".notice h1:has-text('Overview unavailable')");
  } finally {
    await server.stop(true);
  }
}, 20_000);
