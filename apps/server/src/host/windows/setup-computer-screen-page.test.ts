import { afterAll, expect, test } from "bun:test";

import type { Browser, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { z } from "zod";

import { setupPageUrlOf } from "../platform/children";
import { createSetupReporter } from "../setup/setup-reporting";
import { isSetupCommand, serveSetup } from "./setup-server";

// "Let your computer reach you" in headless Chrome over a made-up Life, one use at a time: what each tap writes and asks,
// a language or a microphone Windows keeps, "Not now", a reload in the middle, and the page opened on a PC already set up.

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

/** The page over a made-up PC: `isMicOff` is Windows' own switch, which only the PC's Settings turns on, `unread` the
 * language it can't read, and `install` what adding it answers. */
async function open({
  install,
  isMicOff = false,
  isStarted = false,
  settings = {},
  unread = "",
}: {
  install?: { code?: number; status?: string };
  isMicOff?: boolean;
  isStarted?: boolean;
  settings?: Record<string, Record<string, unknown>>;
  unread?: string;
} = {}) {
  if (!browser) {
    throw new Error("Chrome was checked before opening the page");
  }
  const pc = {
    isMicOff,
    ran: [] as string[],
    settings,
    unread,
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
    } else if (line === "computer-screen ocr-status") {
      out = JSON.stringify(
        pc.unread === "" ? { ok: true } : { language: pc.unread, ok: false }
      );
    } else if (args[1] === "install-ocr") {
      pc.ran.push(line);
      if (install?.code !== undefined) {
        return route.fulfill({ body: `exit: ${install.code}\n` });
      }
      out = JSON.stringify({ status: install?.status ?? "installed" });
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
  await page.locator("h2.reach-title").waitFor();
  return { page, pc };
}
/** A picture of the page where `LIFE_SHOTS` names a folder: for a person to look at, never compared. */
const shot = async (page: Page, name: string) => {
  const folder = process.env.LIFE_SHOTS;
  if (folder !== undefined) {
    await page.waitForTimeout(3200);
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: `${folder}/windows-${name}-${colorScheme}.png`,
      });
    }
  }
};
const go = (page: Page, label: string) =>
  page.locator("#go", { hasText: label });
const skip = (page: Page) => page.locator("#skip", { hasText: "Not now" });
const title = (page: Page, words: string) =>
  page.locator("h2.reach-title", { hasText: words }).waitFor();
const left = (page: Page) =>
  page.locator("h2.reach-title").waitFor({ state: "detached" });
const FIND = "Find anything you saw";
const CALLS = "Remember your calls";
const PHONE = "Use this computer from your phone";

test.skipIf(!browser)(
  "each yes turns on its own use and shows the next, where Windows keeps nothing",
  async () => {
    const { page, pc } = await open();
    await title(page, FIND);
    await shot(page, "1-find");
    await go(page, "Turn it on").click();
    await title(page, CALLS);
    expect(pc.ran).toEqual(["settings set screen.remembersWords true --setup"]);
    await shot(page, "2-calls");
    await go(page, "Turn it on").click();
    await title(page, PHONE);
    await shot(page, "3-phone");
    await go(page, "Turn it on").click();
    await left(page);
    expect(pc.ran).toEqual([
      "settings set screen.remembersWords true --setup",
      "settings set voice.listensToCalls true --setup",
      "settings set host.screenOnPhone true --setup",
    ]);
  },
  30_000
);

test.skipIf(!browser)(
  "a language Windows can't read yet: added on his tap, and setup goes on meanwhile",
  async () => {
    const { page, pc } = await open({ unread: "fr-FR" });
    await page.getByText("your PC can’t read French text yet").waitFor();
    expect(await skip(page).isVisible()).toBe(true);
    await shot(page, "4-french-missing");
    await go(page, "Add French").click();
    await page.getByText("Windows is adding it.").waitFor();
    expect(pc.ran).toEqual(["computer-screen install-ocr fr-FR"]);
    await shot(page, "5-french-adding");
    await go(page, "Continue").click();
    await title(page, CALLS);
    expect(pc.ran.at(-1)).toBe(
      "settings set screen.remembersWords true --setup"
    );
    // Once it is there, the page is the use's own again.
    pc.unread = "";
    await page.locator("#back").click();
    await page.getByText("Password managers are never read.").waitFor();
  },
  30_000
);

test.skipIf(!browser)(
  "a language Windows can't add: its settings opened, or a failure that stops nothing else",
  async () => {
    const opened = await open({
      install: { status: "opened-settings" },
      unread: "fr-FR",
    });
    await go(opened.page, "Add French").click();
    await opened.page.getByText("Add it in Windows’ settings.").waitFor();
    await go(opened.page, "Continue").waitFor();
    await opened.page.close();

    const { page, pc } = await open({ install: { code: 1 }, unread: "fr-FR" });
    await go(page, "Add French").click();
    await page
      .getByText("Windows couldn’t add it. Nothing else is affected.")
      .waitFor();
    await go(page, "Try again").waitFor();
    await shot(page, "6-french-failed");
    await skip(page).click();
    await title(page, CALLS);
    expect(pc.ran.at(-1)).toBe(
      "settings set screen.remembersWords false --setup"
    );
  },
  30_000
);

test.skipIf(!browser)(
  "a microphone Windows keeps is asked once; a reload comes back to the use he was on",
  async () => {
    const { page, pc } = await open({ isMicOff: true });
    await skip(page).click();
    await title(page, CALLS);
    await go(page, "Allow microphone").click();
    await page.getByText("No calls are remembered").waitFor();
    expect(pc.ran.at(-1)).toBe("computer-screen ask microphone");
    expect(await skip(page).isHidden()).toBe(true);
    await shot(page, "7-microphone-off");
    await page.reload();
    await title(page, CALLS);
    await go(page, "Allow microphone").click();
    await page.locator("[data-screen-ask=microphone]").waitFor();
    pc.isMicOff = false;
    await page.getByText("Telling them is up to you.").waitFor();
    await go(page, "Turn it on").click();
    await title(page, PHONE);
    expect(pc.settings.voice?.listensToCalls).toBe(true);
  },
  30_000
);

test.skipIf(!browser)(
  "Not now leaves only that use off, and Back shows the one before",
  async () => {
    const { page, pc } = await open();
    await skip(page).click();
    await title(page, CALLS);
    await page.locator("#back").click();
    await title(page, FIND);
    await skip(page).click();
    await title(page, CALLS);
    await go(page, "Turn it on").click();
    await title(page, PHONE);
    await skip(page).click();
    await left(page);
    expect(pc.settings).toEqual({
      host: { screenOnPhone: false },
      screen: { remembersWords: false },
      voice: { listensToCalls: true },
    });
  },
  30_000
);

test.skipIf(!browser)(
  "on a PC set up already it shows only what is broken, else what is off, and Not now changes nothing",
  async () => {
    const isOn = {
      host: { screenOnPhone: true },
      screen: { remembersWords: true },
      voice: { listensToCalls: true },
    };
    const broken = await open({
      isStarted: true,
      settings: { ...isOn },
      unread: "fr-FR",
    });
    await broken.page.locator("#dots").waitFor({ state: "hidden" });
    await title(broken.page, FIND);
    await go(broken.page, "Add French").waitFor();
    await skip(broken.page).click();
    await left(broken.page);
    expect(broken.pc.ran).toEqual([]);
    await broken.page.close();

    const off = await open({
      isStarted: true,
      settings: { ...isOn, voice: { listensToCalls: false } },
    });
    await title(off.page, CALLS);
    await go(off.page, "Turn it on").click();
    await left(off.page);
    expect(off.pc.ran).toEqual([
      "settings set voice.listensToCalls true --setup",
    ]);
    await off.page.close();

    const whole = await open({ isStarted: true, settings: { ...isOn } });
    await go(whole.page, "Done").click();
    await left(whole.page);
    expect(whole.pc.ran).toEqual([]);
  },
  30_000
);
