import { afterAll, expect, test } from "bun:test";

import type { Browser, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { z } from "zod";

import { setupPageUrlOf } from "../platform/children";
import { createSetupReporter } from "../setup/setup-reporting";
import { isSetupCommand, serveSetup } from "./setup-server";

// "Let your computer reach you" in headless Chrome over a made-up Life: what each tap writes and asks, what it shows for
// a microphone Windows keeps, "Not now", a reload in the middle, and the page opened on a PC already set up.

const Asked = z.object({ args: z.array(z.string()) });
const setup = serveSetup(
  () => Promise.resolve({ code: 0 }),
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
}, 30_000);

/** The page over a made-up PC: `isMicOff` is Windows' own switch, which only the PC's Settings turns on. */
async function open({
  isMicOff = false,
  isStarted = false,
  settings = {},
}: {
  isMicOff?: boolean;
  isStarted?: boolean;
  settings?: Record<string, Record<string, unknown>>;
} = {}) {
  if (!browser) {
    throw new Error("Chrome was checked before opening the page");
  }
  const pc = {
    isMicOff,
    ran: [] as string[],
    settings,
  };
  const page = await browser.newPage({
    colorScheme: "dark",
    viewport: { height: 860, width: 760 },
  });
  await page.route("**/app", (route) =>
    route.fulfill({
      json: { phonePaired: isStarted, setup: {}, started: isStarted },
    })
  );
  await page.route("**/settings", (route) =>
    route.fulfill({ json: { sources: [], ...pc.settings } })
  );
  await page.route("**/integrations", (route) => route.fulfill({ json: [] }));
  await page.route("**/event", (route) => route.fulfill({ status: 204 }));
  await page.route("**/run", (route) => {
    const { args } = Asked.parse(route.request().postDataJSON());
    expect(isSetupCommand(args)).toBe(true);
    const line = args.join(" ");
    let out = "{}";
    if (line === "computer-screen status") {
      out = JSON.stringify({
        accessibility: "done",
        microphone: pc.isMicOff ? "refused" : "done",
        screen_recording: "done",
      });
    } else if (args[0] === "settings" || args[0] === "computer-screen") {
      pc.ran.push(line);
      const [section = "", name = ""] = args[2]?.split(".") ?? [];
      if (args[0] === "settings") {
        pc.settings[section] = {
          ...pc.settings[section],
          [name]: args[3] === "true",
        };
      }
    }
    return route.fulfill({ body: `${out}\nexit: 0\n` });
  });
  await page.goto(setupPageUrlOf(setup.url, "computer_screen"));
  await page.getByText("Let your computer reach you").waitFor();
  return { page, pc };
}
/** A picture of the page where `LIFE_SHOTS` names a folder: for a person to look at, never compared. */
const shot = async (page: Page, name: string) => {
  const folder = process.env.LIFE_SHOTS;
  if (folder !== undefined) {
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${folder}/windows-${name}.png` });
  }
};
const go = (page: Page, label: string) =>
  page.locator("#go", { hasText: label });
const ticks = (page: Page) => page.locator(".reach-rows li.done").count();

test.skipIf(!browser)(
  "one tap turns it on where Windows keeps nothing, and Continue turns on what the page promised",
  async () => {
    const { page, pc } = await open();
    expect(await ticks(page)).toBe(0);
    await shot(page, "1-first");
    await go(page, "Turn it on").click();
    await go(page, "Continue").waitFor();
    expect(await ticks(page)).toBe(3);
    expect(await page.locator("#skip").isHidden()).toBe(true);
    await shot(page, "2-on");
    await go(page, "Continue").click();
    await page.getByText("Let your computer reach you").waitFor({
      state: "detached",
    });
    expect(pc.ran).toEqual([
      "settings set host.screenOnPhone true --setup",
      "settings set voice.listensToCalls true --setup",
      "settings set screen.remembersWords true --setup",
    ]);
  },
  30_000
);

test.skipIf(!browser)(
  "a microphone Windows keeps is asked once; left off, only its own part is; turned on later, it is ticked",
  async () => {
    const { page, pc } = await open({ isMicOff: true });
    await go(page, "Turn it on").click();
    await page.getByText("Waiting for you to allow Life…").waitFor();
    expect(pc.ran.at(-1)).toBe("computer-screen ask microphone");
    // Never asked twice: the answer goes on, and the row keeps its way back.
    await go(page, "Continue").waitFor();
    await shot(page, "3-microphone-waiting");
    // A reload in the middle keeps his yes and asks only what is missing.
    await page.reload();
    await go(page, "Next: Microphone").waitFor();
    expect(await ticks(page)).toBe(2);
    await go(page, "Next: Microphone").click();
    await page.locator("[data-screen-ask=microphone]").waitFor();
    pc.isMicOff = false;
    await expect(
      page.locator(".reach-rows li.done").nth(2).waitFor({ timeout: 8000 })
    ).resolves.toBeUndefined();
    await go(page, "Continue").waitFor();
  },
  30_000
);

test.skipIf(!browser)(
  "Not now in setup leaves it all off and goes on",
  async () => {
    const { page, pc } = await open();
    await page.locator("#skip", { hasText: "Not now" }).click();
    await page.getByText("Let your computer reach you").waitFor({
      state: "detached",
    });
    expect(pc.ran).toEqual(["settings set host.screenOnPhone false --setup"]);
  },
  30_000
);

test.skipIf(!browser)(
  "Not now in setup, after a yes on an earlier visit, turns all three off",
  async () => {
    const { page, pc } = await open({
      isMicOff: true,
      settings: {
        host: { screenOnPhone: true },
        screen: { remembersWords: true },
        voice: { listensToCalls: true },
      },
    });
    await page.locator("#skip", { hasText: "Not now" }).click();
    await page.getByText("Let your computer reach you").waitFor({
      state: "detached",
    });
    expect(pc.ran).toEqual([
      "settings set host.screenOnPhone false --setup",
      "settings set voice.listensToCalls false --setup",
      "settings set screen.remembersWords false --setup",
    ]);
  },
  30_000
);

test.skipIf(!browser)(
  "opened on a PC set up already, the page stands alone and Not now changes nothing",
  async () => {
    const { page, pc } = await open({ isStarted: true });
    await page.locator("#dots").waitFor({ state: "hidden" });
    await page.locator("#skip", { hasText: "Not now" }).click();
    await page.getByText("Let your computer reach you").waitFor({
      state: "detached",
    });
    expect(pc.ran).toEqual([]);
  },
  30_000
);

test.skipIf(!browser)(
  "a page already on when it opens: Done leaves his calls and his screen's words off, or on, exactly as he had them",
  async () => {
    for (const isOn of [false, true, undefined]) {
      const { page, pc } = await open({
        isStarted: true,
        settings: {
          host: { screenOnPhone: true },
          screen: { remembersWords: isOn },
          voice: { listensToCalls: isOn },
        },
      });
      await go(page, "Done").click();
      await page.getByText("Let your computer reach you").waitFor({
        state: "detached",
      });
      expect(pc.ran).toEqual([]);
      await page.close();
    }
  },
  30_000
);

test.skipIf(!browser)(
  "turned on from off on a PC set up already, Done turns his calls and his screen's words on",
  async () => {
    const { page, pc } = await open({
      isStarted: true,
      settings: {
        screen: { remembersWords: false },
        voice: { listensToCalls: false },
      },
    });
    await go(page, "Turn it on").click();
    await go(page, "Done").click();
    await page.getByText("Let your computer reach you").waitFor({
      state: "detached",
    });
    expect(pc.ran).toEqual([
      "settings set host.screenOnPhone true --setup",
      "settings set voice.listensToCalls true --setup",
      "settings set screen.remembersWords true --setup",
    ]);
  },
  30_000
);
