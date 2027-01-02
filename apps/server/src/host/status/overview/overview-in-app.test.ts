import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Hono } from "hono";
import { z } from "zod";

import type { TestBrowser as Browser } from "../../../test-data/test-browser";
import { launchTestBrowser } from "../../../test-data/test-browser";
import {
  ActivityPage,
  Overview,
  OverviewSatellite,
} from "../../../wire/overview";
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

const satellite = OverviewSatellite.parse({
  clientId: "helper",
  collects: ["Photos"],
  health: "ok",
  hostComputer: { shape: "laptop" },
  isSleeping: false,
  lastSynced: null,
  line: "Photos",
  missingPermissions: [],
  name: "Office Mac",
  paused: false,
  state: "awake",
  status: "Connected",
});

const browser: Browser | null = await launchTestBrowser();
const testWithBrowser =
  browser !== null || process.env.CI === "true" ? test : test.skip;

afterAll(async () => {
  await browser?.close();
});

testWithBrowser(
  "?in=app: every action in everything.json ends in a lifeHost message or paired-computer note, key-unsaved opens nothing, Activity reads stay bounded, and signed-out / offline notices work",
  async () => {
    if (!browser) {
      throw new Error(
        "Chrome is required to run overview-in-app.test.ts in CI"
      );
    }
    let overviewStatus = 200;
    let shown = FIXTURE;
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
        return Response.json(shown, { headers: HEADERS });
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
      const page = await browser.newPage({
        viewport: { height: 780, width: 1180 },
      });
      await page.addInitScript(() => {
        const recorded: Record<string, unknown>[] = [];
        Reflect.set(globalThis, "__hostMessages", recorded);
        Reflect.set(globalThis, "webkit", {
          messageHandlers: {
            lifeHost: {
              postMessage(msg: Record<string, unknown>) {
                recorded.push(msg);
              },
            },
          },
        });
      });
      const HostMessages = z.array(z.record(z.string(), z.unknown()));
      const readHostMessages = async (): Promise<Record<string, unknown>[]> =>
        HostMessages.parse(
          JSON.parse(
            await page.evaluate(() =>
              JSON.stringify(Reflect.get(globalThis, "__hostMessages") ?? [])
            )
          )
        );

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
      expect(await page.locator(".hub > span").textContent()).toBe(
        "Studio Mac"
      );

      // Test every action kind present in everything.json:
      // 1. `retry` (WhatsApp) -> menu bar note naming Studio Mac + "More settings" chip
      await page.locator(".node", { hasText: "WhatsApp" }).click();
      await page
        .locator(".panel .press button", { hasText: "Try again" })
        .click();
      await page
        .locator(".panel .status", {
          hasText:
            "On Studio Mac, click the L in the menu bar, then Computer overview.",
        })
        .waitFor();
      await page.locator(".panel button", { hasText: "More settings" }).click();
      expect(
        (await readHostMessages()).some(
          (m) => m.kind === "open_settings" && m.node === "whatsapp"
        )
      ).toBe(true);
      // Returning from "More settings" finds the panel closed (SPEC §4).
      await page.waitForSelector(".panel[hidden]");
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(false);

      // 2. `page` (AI usage -> Change AI -> show_setup: ai; no "More settings" chip)
      await page.locator(".node", { hasText: "AI usage" }).click();
      expect(
        await page
          .locator(".panel button", { hasText: "More settings" })
          .count()
      ).toBe(0);
      await page.locator(".panel .press button").click();
      expect(
        (await readHostMessages()).some(
          (m) => m.kind === "show_setup" && m.step === "ai"
        )
      ).toBe(true);

      // 3. `page` (Backup -> Backup settings -> show_setup: backup; no "More settings" chip)
      await page.locator(".node", { hasText: "Backup" }).click();
      expect(
        await page
          .locator(".panel button", { hasText: "More settings" })
          .count()
      ).toBe(0);
      await page.locator(".panel .press button").click();
      expect(
        (await readHostMessages()).some(
          (m) => m.kind === "show_setup" && m.step === "backup"
        )
      ).toBe(true);

      // Memory has no "More settings" chip.
      await page.locator(".node", { hasText: "Memory" }).click();
      expect(
        await page
          .locator(".panel button", { hasText: "More settings" })
          .count()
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
        (await readHostMessages()).some(
          (m) => m.kind === "permission" && m.permission === "screen_recording"
        )
      ).toBe(true);
      await page.locator(".panel .close").click();

      // 5. `continue_import` (ChatGPT -> menu bar note)
      await page.locator(".node", { hasText: "ChatGPT" }).click();
      const chatGptBtn = page.locator(".panel .press button").first();
      if ((await chatGptBtn.count()) > 0) {
        await chatGptBtn.click();
        await page
          .locator(".panel .status", {
            hasText:
              "On Studio Mac, click the L in the menu bar, then Computer overview to continue this import.",
          })
          .waitFor();
      }
      await page.locator(".panel .close").click();

      // 6. Add a computer -> Copy key -> menu bar Add a computer note
      await page.locator(".hub").click();
      await page.locator(".panel .add-computer button").click();
      await page
        .locator(".panel .press button", { hasText: "Copy key" })
        .click();
      await page
        .locator(".panel .status", {
          hasText:
            "On Studio Mac, click the L in the menu bar, then Add a computer.",
        })
        .waitFor();
      await page.locator(".panel .close").click();

      // 7. A connected computer -> Copy app link -> the same menu bar note; no link is ever asked for here.
      shown = { ...FIXTURE, satellite };
      await page.goto(`${server.url.origin}/overview?in=app`);
      await page.locator("[data-node='__satellite__']").click();
      await page
        .locator(".panel .app-link button", { hasText: "Copy app link" })
        .click();
      await page
        .locator(".panel .app-link .status", {
          hasText:
            "On Studio Mac, click the L in the menu bar, then Add a computer.",
        })
        .waitFor();
      expect(
        await page.locator("button", { hasText: "Copy key" }).count()
      ).toBe(0);
      await page.locator(".panel .close").click();
      shown = FIXTURE;
      await page.goto(`${server.url.origin}/overview?in=app`);
      await page.waitForSelector("h1:has-text('7 things need you')");
      activityReads = 0;

      // 8. Activity opens in place, makes a bounded number of reads, and returns cleanly.
      await page.locator("header button", { hasText: "Activity" }).click();
      await page.waitForSelector(".activity:not([hidden])");
      await page.waitForTimeout(300);
      expect(activityReads).toBeGreaterThanOrEqual(1);
      expect(activityReads).toBeLessThanOrEqual(3);
      expect(
        (await readHostMessages()).some(
          (m) => m.kind === "surface" && m.surface === "activity"
        )
      ).toBe(true);

      await page
        .locator(".activity header button", { hasText: "Back" })
        .click();
      await page.waitForSelector(".home:not([hidden])");
      expect(
        (await readHostMessages()).some(
          (m) => m.kind === "surface" && m.surface === "other"
        )
      ).toBe(true);

      // Below 940px viewport width, the ?in=app side panel is 316px wide.
      await page.setViewportSize({ height: 820, width: 900 });
      await page.locator(".node", { hasText: "WhatsApp" }).click();
      const panelWidth = await page.evaluate(
        () =>
          document.querySelector(".panel")?.getBoundingClientRect().width ?? 0
      );
      expect(Math.round(panelWidth)).toBe(316);
      await page.locator(".panel .close").click();

      // 8. Escape under ?in=app: single Swift owner (overlay_state + escape + life:close-overlay)
      // 8a. Nothing open: Escape posts { kind: "escape" }.
      const escapesBeforeNone = (await readHostMessages()).filter(
        (m) => m.kind === "escape"
      ).length;
      await page.keyboard.press("Escape");
      expect(
        (await readHostMessages()).filter((m) => m.kind === "escape").length
      ).toBe(escapesBeforeNone + 1);

      // 8b. Panel open: posts overlay_state true, Escape forwards to host, life:close-overlay closes panel.
      await page.locator(".node", { hasText: "WhatsApp" }).click();
      await page.waitForSelector(".panel:not([hidden])");
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(true);
      const escapesBeforePanel = (await readHostMessages()).filter(
        (m) => m.kind === "escape"
      ).length;
      await page.keyboard.press("Escape");
      expect(
        (await readHostMessages()).filter((m) => m.kind === "escape").length
      ).toBe(escapesBeforePanel + 1);
      expect(await page.locator(".panel").isVisible()).toBe(true);
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent("life:close-overlay"));
      });
      await page.waitForSelector(".panel[hidden]");
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(false);

      // 8c. Activity open: posts overlay_state true, Escape forwards to host, life:close-overlay closes Activity.
      await page.locator("header button", { hasText: "Activity" }).click();
      await page.waitForSelector(".activity:not([hidden])");
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(true);
      const escapesBeforeActivity = (await readHostMessages()).filter(
        (m) => m.kind === "escape"
      ).length;
      await page.keyboard.press("Escape");
      expect(
        (await readHostMessages()).filter((m) => m.kind === "escape").length
      ).toBe(escapesBeforeActivity + 1);
      expect(await page.locator(".activity").isVisible()).toBe(true);
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent("life:close-overlay"));
      });
      await page.waitForSelector(".home:not([hidden])");
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(false);

      // 8d. Leading-button inset toggles class on root.
      await page.evaluate(() => {
        window.dispatchEvent(
          new CustomEvent("life:leading-button", { detail: true })
        );
      });
      const headerPaddingLeft = await page.evaluate(() =>
        Number.parseFloat(
          getComputedStyle(
            document.querySelector(".home > header") ?? document.body
          ).paddingLeft
        )
      );
      expect(headerPaddingLeft).toBe(56);

      // 8e. Notice cases (401, 500) and reload report overlay_state false when a panel was open.
      await page.locator(".node", { hasText: "WhatsApp" }).click();
      await page.waitForSelector(".panel:not([hidden])");
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(true);
      overviewStatus = 401;
      await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith("/status/overview") && r.status() === 401
        ),
        page.evaluate(() => {
          window.dispatchEvent(new CustomEvent("life:refresh"));
        }),
      ]);
      await page
        .locator(".notice h1", { hasText: "Studio Mac is no longer paired" })
        .waitFor({ timeout: 5000 });
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(false);

      // Restore healthy overview (WhatsApp panel is still selected), then trigger 500s -> overlay_state becomes false.
      overviewStatus = 200;
      await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith("/status/overview") && r.status() === 200
        ),
        page.evaluate(() => {
          window.dispatchEvent(new CustomEvent("life:refresh"));
        }),
      ]);
      await page.waitForSelector(".home:not([hidden])");
      await page.waitForSelector(".panel:not([hidden])");
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(true);
      overviewStatus = 500;
      for (let i = 0; i < 4; i++) {
        await Promise.all([
          page.waitForResponse(
            (r) => r.url().endsWith("/status/overview") && r.status() === 500
          ),
          page.evaluate(() => {
            window.dispatchEvent(new CustomEvent("life:refresh"));
          }),
        ]);
      }
      await page
        .locator(".notice h1", { hasText: "Life isn’t answering" })
        .waitFor({ timeout: 5000 });
      expect(
        (await readHostMessages()).findLast((m) => m.kind === "overlay_state")
          ?.open
      ).toBe(false);

      // Reloading entry URL starts with no open overlay.
      overviewStatus = 200;
      await page.goto(`http://127.0.0.1:${server.port}/overview?in=app`, {
        waitUntil: "networkidle",
      });
      await page.waitForSelector(".home:not([hidden])");
      expect(await page.locator(".panel").isVisible()).toBe(false);

      // 8. 404 from an older computer shows the page's own notice immediately.
      overviewStatus = 404;
      await page.evaluate(() =>
        window.dispatchEvent(new Event("life:refresh"))
      );
      await page.waitForSelector(".notice h1:has-text('Overview unavailable')");

      // 9. 401 shows signed-out notice with cream "Pair again" button that posts { kind: "pair_again" }.
      overviewStatus = 401;
      await page.evaluate(() =>
        window.dispatchEvent(new Event("life:refresh"))
      );
      await page.waitForSelector(
        ".notice h1:has-text('Studio Mac is no longer paired')"
      );
      await page
        .locator(".notice p", {
          hasText: "Pair again to see your computer here.",
        })
        .waitFor();
      await page
        .locator(".notice button.cream", { hasText: "Pair again" })
        .click();
      expect(
        (await readHostMessages()).some((m) => m.kind === "pair_again")
      ).toBe(true);
      await page.close();

      // 10. Two failed first reads under ?in=app show "Life isn’t answering" with capitalized "Your computer".
      overviewStatus = 503;
      const beforeColdReads = authHeadersSeen.length;
      const coldPage = await browser.newPage({
        viewport: { height: 780, width: 1180 },
      });
      await coldPage.goto(`${server.url.origin}/overview?in=app`);
      await coldPage.waitForSelector(".notice h1:has-text('Loading Life…')");
      while (authHeadersSeen.length <= beforeColdReads) {
        await coldPage.waitForTimeout(20);
      }
      await coldPage.waitForTimeout(50);
      await coldPage.evaluate(() =>
        window.dispatchEvent(new Event("life:refresh"))
      );
      await coldPage.waitForSelector(
        ".notice h1:has-text('Life isn’t answering')"
      );
      await coldPage
        .locator(".notice p", {
          hasText:
            "Your computer may be asleep or offline. Try again once it’s back.",
        })
        .waitFor();
      await coldPage.close();
    } finally {
      await server.stop(true);
    }
  },
  20_000
);

testWithBrowser(
  "local overview copies one app link and distinguishes clipboard refusal from creation failure",
  async () => {
    if (!browser) {
      throw new Error(
        "Chrome is required to run overview-in-app.test.ts in CI"
      );
    }
    const link = "life://pair?token=made-up&host=office";
    let requests = 0;
    const app = new Hono()
      .get("/status/overview", () => Response.json({ ...FIXTURE, satellite }))
      .post("/overview/satellite/app-link", () => {
        requests += 1;
        return requests === 3 ? text("err", 500) : Response.json({ link });
      })
      .get("*", (c) => overviewFileOf(c.req.path) ?? text("not found", 404));
    const server = Bun.serve({
      fetch: app.fetch,
      hostname: "127.0.0.1",
      port: 0,
    });
    const page = await browser.newPage({
      permissions: ["clipboard-read", "clipboard-write"],
    });
    try {
      await page.goto(`${server.url.origin}/overview#local`);
      await page.locator("[data-node='__satellite__']").click();
      const copy = page.getByRole("button", { name: "Copy app link" });
      await copy.click();
      await page
        .getByText("Copied. Now open Life on Office Mac and click Paste link.")
        .waitFor();
      expect(requests).toBe(1);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        link
      );

      const wroteDuringClick = await copy.evaluate(
        (button: HTMLButtonElement) => {
          let started = false;
          navigator.clipboard.write = () => {
            started = true;
            return Promise.reject(
              new DOMException("Denied", "NotAllowedError")
            );
          };
          button.click();
          return started;
        }
      );
      expect(wroteDuringClick).toBe(true);
      await page
        .getByText(
          "Life made a link but couldn’t copy it. Click again for a new one."
        )
        .waitFor();
      expect(requests).toBe(2);
      await copy.click();
      await page.getByText("Life couldn’t make a link right now.").waitFor();
      expect(requests).toBe(3);
    } finally {
      await page.close();
      await server.stop(true);
    }
  },
  15_000
);
