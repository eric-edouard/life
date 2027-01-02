import { afterAll, expect, test } from "bun:test";

import { z } from "zod";

import type {
  TestBrowser as Browser,
  TestPage as Page,
} from "../../test-data/test-browser";
import { launchTestBrowser } from "../../test-data/test-browser";
import { setupPageUrlOf } from "../platform/children";
import { createSetupReporter } from "../setup/setup-reporting";
import { isSetupCommand, serveSetup } from "./setup-server";
import { createComputerScreen } from "./setup/setup-computer-screen.js";
import { S } from "./setup/setup-state.js";

// "Let your computer reach you" in headless Chrome over a made-up Life, one use at a time: what each tap writes and asks,
// a language Windows keeps, "Not now", and the page opened on a PC already set up.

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
const browser: Browser | null = await launchTestBrowser();
afterAll(async () => {
  await browser?.close();
  setup.close();
}, 30_000);

/** The page over a made-up PC: `unread` is the language it can't read, and `install` what adding it answers, and
 * whether every check after it fails. */
async function open({
  install,
  isStarted = false,
  settings = {},
  unread = "",
}: {
  install?: { code?: number; isCheckFailingAfter?: boolean; status?: string };
  isStarted?: boolean;
  settings?: Record<string, Record<string, unknown>>;
  unread?: string | null;
} = {}) {
  if (!browser) {
    throw new Error("Chrome was checked before opening the page");
  }
  const pc = {
    isOcrCheckFailing: false,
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
        screen_recording: "done",
      });
    } else if (line === "computer-screen ocr-status") {
      if (pc.isOcrCheckFailing) {
        return route.fulfill({ body: "exit: 1\n" });
      }
      out = JSON.stringify(
        pc.unread === ""
          ? { ok: true }
          : pc.unread === null
            ? { ok: false }
            : { language: pc.unread, ok: false }
      );
    } else if (args[1] === "install-ocr") {
      pc.ran.push(line);
      pc.isOcrCheckFailing = install?.isCheckFailingAfter === true;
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
const PHONE = "Use this computer from your phone";

test.skipIf(!browser)(
  "each yes turns on its own use and shows the next, where Windows keeps nothing",
  async () => {
    const { page, pc } = await open();
    await title(page, FIND);
    await shot(page, "1-find");
    await go(page, "Turn it on").click();
    await title(page, PHONE);
    expect(pc.ran).toEqual(["settings set screen.remembersWords true --setup"]);
    await shot(page, "3-phone");
    await go(page, "Turn it on").click();
    await left(page);
    expect(pc.ran).toEqual([
      "settings set screen.remembersWords true --setup",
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
    await title(page, PHONE);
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
    await title(page, PHONE);
    expect(pc.ran.at(-1)).toBe(
      "settings set screen.remembersWords false --setup"
    );
  },
  30_000
);

test.skipIf(!browser)(
  "a language check that fails later calls nothing missing, unless he is adding it",
  async () => {
    const { page, pc } = await open({ unread: "fr-FR" });
    await page.getByText("your PC can’t read French text yet").waitFor();
    pc.isOcrCheckFailing = true;
    await page.getByText("Password managers are never read.").waitFor();
    await go(page, "Turn it on").waitFor();
    expect(pc.ran).toEqual([]);
    await page.close();

    const adding = await open({
      // Failing only from his tap on: a background check failing sooner would rightly take "Add French" away.
      install: { isCheckFailingAfter: true, status: "opened-settings" },
      unread: "fr-FR",
    });
    await go(adding.page, "Add French").click();
    await adding.page.getByText("Add it in Windows’ settings.").waitFor();
    await go(adding.page, "Continue").waitFor();
    expect(adding.pc.ran).toEqual(["computer-screen install-ocr fr-FR"]);
  },
  30_000
);

test("a language just added stays being added while its check runs and when it fails, and Windows is asked once", async () => {
  const before = { ...S };
  const ran: string[] = [];
  const check = Promise.withResolvers<{ code: number; out: string }>();
  const checking = Promise.withResolvers<undefined>();
  const drawn = Promise.withResolvers<undefined>();
  const screen = createComputerScreen({
    busy: (_label, run) => run(),
    command: ([, verb = ""]) => {
      ran.push(verb);
      if (verb === "install-ocr") {
        return Promise.resolve({ code: 0, out: '{"status":"installed"}' });
      }
      checking.resolve(undefined);
      return check.promise;
    },
    draw: () => {
      if (ran.includes("ocr-status")) {
        drawn.resolve(undefined);
      }
    },
    finish: () => undefined,
    go: () => undefined,
    json: (out) => JSON.parse(out) as unknown,
    refresh: () => Promise.resolve(),
    writeSetting: () => Promise.resolve(true),
  });
  try {
    Object.assign(S, {
      screenAdding: "",
      screenAt: 0,
      screenUnread: "fr-FR",
      screenUses: ["find", "phone"],
      settings: {},
    });
    await screen.answered();
    await checking.promise;
    expect(screen.answers()).toEqual({ go: "Continue", skip: null });
    check.resolve({ code: 1, out: "" });
    await drawn.promise;
    expect(screen.page()).toContain("Windows is adding it.");
    await screen.answered();
    expect(ran).toEqual(["install-ocr", "ocr-status"]);
  } finally {
    Object.assign(S, before);
  }
});

test.skipIf(!browser)(
  "Not now leaves only that use off, and Back shows the one before",
  async () => {
    const { page, pc } = await open();
    await skip(page).click();
    await title(page, PHONE);
    await page.locator("#back").click();
    await title(page, FIND);
    await skip(page).click();
    await title(page, PHONE);
    await skip(page).click();
    await left(page);
    expect(pc.settings).toEqual({
      host: { screenOnPhone: false },
      screen: { remembersWords: false },
    });
  },
  30_000
);

test.skipIf(!browser)(
  "opened again midway, setup goes on at the use not answered yet, never at one he said no to",
  async () => {
    const { page, pc } = await open({
      settings: { screen: { remembersWords: false } },
    });
    await title(page, PHONE);
    // The declined use is not behind it either.
    await page.locator("#back").click();
    await title(page, PHONE);
    expect(
      await page.locator("h2.reach-title", { hasText: FIND }).isVisible()
    ).toBe(false);
    expect(pc.ran).toEqual([]);
  },
  30_000
);

test.skipIf(!browser)(
  "on a PC set up already it shows only what is broken, else what is off, and Not now changes nothing",
  async () => {
    const isOn = {
      host: { screenOnPhone: true },
      screen: { remembersWords: true },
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
      settings: { ...isOn, host: { screenOnPhone: false } },
    });
    await title(off.page, PHONE);
    await go(off.page, "Turn it on").click();
    await left(off.page);
    expect(off.pc.ran).toEqual([
      "settings set host.screenOnPhone true --setup",
    ]);
    await off.page.close();

    const whole = await open({ isStarted: true, settings: { ...isOn } });
    await go(whole.page, "Done").click();
    await left(whole.page);
    expect(whole.pc.ran).toEqual([]);
  },
  30_000
);

test.skipIf(!browser)(
  "unknown or invalid OCR language never throws RangeError or calls install-ocr, and directs to Region & Language settings",
  async () => {
    for (const unread of [null, "not a tag"] as const) {
      const { page, pc } = await open({ unread });
      await title(page, FIND);
      await page
        .getByText("Add text reading in Windows’ Region & Language settings.")
        .waitFor();
      await go(page, "Turn it on").click();
      await title(page, PHONE);
      expect(pc.ran).toEqual([
        "settings set screen.remembersWords true --setup",
      ]);
      await page.close();
    }
  },
  30_000
);

test("createComputerScreen handles unknown or invalid OCR language without RangeError or install-ocr call", async () => {
  const before = { ...S };
  try {
    for (const ocrPayload of [
      { ok: false },
      { language: "", ok: false },
      { language: "not a tag", ok: false },
    ]) {
      const ran: string[][] = [];
      const saved: [string, unknown][] = [];
      S.settings = {};
      S.app = { phonePaired: false, started: false };
      S.alone = false;
      const screen = createComputerScreen({
        busy: async (_label, run) => {
          await run();
        },
        command: (args) => {
          ran.push(args);
          if (args[1] === "status") {
            return Promise.resolve({
              code: 0,
              out: JSON.stringify({
                accessibility: "done",
                screen_recording: "done",
              }),
            });
          }
          if (args[1] === "ocr-status") {
            return Promise.resolve({
              code: 0,
              out: JSON.stringify(ocrPayload),
            });
          }
          return Promise.resolve({ code: 0, out: "{}" });
        },
        draw: () => undefined,
        finish: () => undefined,
        go: () => undefined,
        json: (out) => JSON.parse(out) as unknown,
        refresh: () => Promise.resolve(),
        writeSetting: (key, value) => {
          saved.push([key, value]);
          return Promise.resolve(true);
        },
      });
      await screen.enter();
      const html = screen.page();
      expect(html).toContain("your language text yet.");
      expect(html).toContain("Region & Language settings");
      expect(screen.answers()).toEqual({ go: "Turn it on", skip: "Not now" });
      await screen.answered();
      expect(ran.some((args) => args[1] === "install-ocr")).toBe(false);
      expect(saved).toEqual([["screen.remembersWords", true]]);
    }
  } finally {
    Object.assign(S, before);
  }
});
