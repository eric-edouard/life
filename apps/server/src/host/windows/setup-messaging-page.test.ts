import { afterAll, expect, spyOn, test } from "bun:test";

import type { Browser, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { z } from "zod";

import { NO_SIGN_IN_BROWSER } from "../../core/chrome";
import { networkNamed } from "../../sources/shared/networks";
import { SETUP_CATALOG } from "../../wire/settings/mac-step-catalog";
import * as bridgeChecks from "../bridges/bridge-check";
import { NetworkSignIn } from "../bridges/network-sign-in";
import { localKey } from "../connector/local-key";
import { setupPageUrlOf } from "../platform/children";
import { createSetupReporter } from "../setup/setup-reporting";
import { serveSetup } from "./setup-server";

// The Messaging step in headless Chrome, through setup's real server, over a made-up gateway and a made-up private window.

const WORDS = SETUP_CATALOG.messaging;
const SIGN_IN = WORDS.signIn;
const wordsOf = (words: string, app = "") =>
  words.replace("{computer}", "PC").replace("{app}", app);

/** What the made-up gateway answers to one call: its lines, then it holds the call open until told, or a refusal. */
interface Answer {
  hold?: Promise<unknown>;
  lines: object[];
  status?: number;
}
const DONE: Answer = { lines: [{ status: "done" }] };
const stepOf = (step: object): Answer => ({
  lines: [
    { status: "step", step: { loginId: "login1", stepId: "step1", ...step } },
  ],
});
const QR = stepOf({
  display: { data: "made-up-code", type: "qr" },
  fallbackFlow: "phone",
  type: "display_and_wait",
});
const FORM = stepOf({
  fields: [
    { id: "email", name: "Email", type: "email" },
    { id: "password", name: "Password", type: "password" },
  ],
  instructions: "Sign in with your LINE account.",
  type: "user_input",
});
const COOKIES = stepOf({
  cookies: {
    fields: [
      {
        id: "session",
        required: true,
        sources: [{ cookieDomain: "example.com", name: "sid", type: "cookie" }],
      },
    ],
    url: "https://example.com/login",
    userAgent: "Made up",
    waitForUrlPattern: "^https://example.com/home",
  },
  type: "cookies",
});
const { promise: never } = Promise.withResolvers<undefined>();

let queue: Answer[] = [];
let asked: { input: z.infer<typeof NetworkSignIn>; signal: AbortSignal }[] = [];
let refusals: string[] = [];
const gateway = Bun.serve({
  async fetch(req) {
    // The gateway's own guards: its key, and no page's origin.
    if (
      new URL(req.url).pathname !== "/network/sign-in" ||
      req.headers.get("authorization") !== `Bearer ${localKey()}` ||
      req.headers.has("origin")
    ) {
      refusals.push(req.url);
      return new Response("refused", { status: 403 });
    }
    asked.push({
      input: NetworkSignIn.parse(await req.json()),
      signal: req.signal,
    });
    const {
      hold,
      lines,
      status = 200,
    } = queue.shift() ?? {
      hold: never,
      lines: [],
    };
    if (status !== 200) {
      return Response.json(lines[0], { status });
    }
    return new Response(
      new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          for (const line of lines) {
            controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
          }
          await hold;
          controller.close();
        },
      })
    );
  },
  hostname: "127.0.0.1",
  idleTimeout: 0,
  port: 0,
});

/** The made-up private window: what it answers, and the call it is open for. */
let windowOf: (signal: AbortSignal) => Promise<Map<string, string>> = () =>
  Promise.resolve(new Map<string, string>());
let windowStep: unknown;
let reconciled = 0;
/** The last bridge check dropped, so the rows after it are read anew. */
const forgotten = spyOn(bridgeChecks, "forgetBridgeChecks");
const setup = serveSetup(
  () => Promise.resolve({ code: 0 }),
  () => {
    reconciled += 1;
  },
  createSetupReporter({
    isFinished: () => true,
    read: () => undefined,
    send: () => undefined,
    write: () => undefined,
  }),
  undefined,
  undefined,
  undefined,
  {
    browser: (step, signal) => {
      windowStep = step;
      return windowOf(signal);
    },
    gateway: `http://127.0.0.1:${gateway.port}`,
  }
);
const browser: Browser | null = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch((error: unknown) => {
    // Hosted CI has Chrome: a page nobody opened there would pass unseen.
    if (process.env.GITHUB_ACTIONS === "true") {
      throw error;
    }
    return null;
  });
afterAll(async () => {
  await browser?.close();
  setup.close();
  await gateway.stop(true);
}, 30_000);

const appOf = (id: string, name: string, state: string, more = {}) => ({
  group: "messaging",
  id: `network:${id}`,
  name,
  privacy: `${name} messages are copied to this PC.`,
  state,
  ...more,
});
const APPS = [
  appOf("whatsapp", "WhatsApp", "off"),
  appOf("telegram", "Telegram", "off", { isHomeserverMissing: true }),
  appOf("line", "LINE", "waiting_on_user", {
    needsSignIn: true,
    why: "LINE signed out.",
  }),
  appOf("instagram", "Instagram", "connecting", {
    backfill: "Copying older messages.",
  }),
  appOf("messenger", "Messenger", "broken", {
    why: "The Messenger bridge stopped.",
  }),
  appOf("linkedin", "LinkedIn", "working", { holds: "120 messages" }),
];

const captureOf = async (page: Page, name: string) => {
  const dir = process.env.LIFE_CAPTURE_SETUP_DIR ?? "";
  if (dir === "") {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({
      fullPage: true,
      path: `${dir}/windows-messaging-${name}-${colorScheme}.png`,
    });
  }
};

async function open(
  browserNow: Browser,
  { answers = [] as Answer[], apps = APPS, step = "messaging" } = {}
) {
  queue = [...answers];
  asked = [];
  refusals = [];
  reconciled = 0;
  forgotten.mockClear();
  const page = await browserNow.newPage({
    viewport: { height: 900, width: 980 },
  });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  const ran: string[][] = [];
  const life = {
    /** What an answer to the account question earns, and what the page posted. */
    accountStatus: 204,
    answered: [] as unknown[],
    app: { phonePaired: true, started: true } as object,
    apps,
    restart: "exit: 0",
    whatsapp: { state: "idle" } as object,
  };
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/app", (route) => route.fulfill({ json: life.app }));
  await page.route("**/settings", (route) => route.fulfill({ json: {} }));
  await page.route("**/whatsapp", (route) =>
    route.fulfill({ json: life.whatsapp })
  );
  await page.route("**/whatsapp/account", async (route) => {
    life.answered.push(route.request().postDataJSON());
    await route.fulfill({ status: life.accountStatus });
  });
  await page.route("**/integrations", (route) =>
    route.fulfill({ json: life.apps })
  );
  await page.route("**/run", async (route) => {
    const { args } = z
      .object({ args: z.array(z.string()) })
      .parse(route.request().postDataJSON());
    ran.push(args);
    await route.fulfill({
      body: args[0] === "bridge" ? life.restart : "{}\nexit: 0",
    });
  });
  await page.goto(setupPageUrlOf(setup.url, step));
  const press = (name: string) =>
    page.getByRole("button", { exact: true, name }).click();
  const row = (network: string) => page.locator(`[data-row="${network}"]`);
  const connect = (network: string) => row(network).getByRole("button").click();
  const see = (words: string) =>
    page.getByText(words, { exact: true }).waitFor();
  const seeRows = () =>
    page.locator("h2.q", { hasText: WORDS.title }).waitFor();
  return { connect, errors, life, page, press, ran, row, see, seeRows };
}

const inChrome = (name: string, run: (b: Browser) => Promise<void>) =>
  test.skipIf(browser === null)(
    name,
    async () => {
      expect.hasAssertions();
      if (browser) {
        await run(browser);
      }
    },
    60_000
  );

inChrome(
  "messaging-rows: each network shows how it signs in, its state and the one thing to do, as on the Mac",
  async (b) => {
    const { errors, page, row, seeRows } = await open(b);
    await seeRows();
    const textOf = async (network: string) =>
      (await row(network).innerText()).replaceAll(/\n+/gu, " | ");
    await row("telegram").waitFor();
    expect(await textOf("telegram")).toContain(WORDS.methods.telegram);
    expect(await textOf("telegram")).toEndWith(WORDS.states.connect);
    expect(await textOf("line")).toContain("LINE signed out.");
    expect(await textOf("line")).toEndWith(WORDS.states.signBackIn);
    expect(await textOf("instagram")).toContain("Copying older messages.");
    expect(await textOf("instagram")).toEndWith(WORDS.states.connecting);
    expect(await textOf("messenger")).toContain(
      wordsOf(WORDS.methods.messenger)
    );
    expect(await textOf("messenger")).toEndWith(WORDS.states.restart);
    expect(await textOf("linkedin")).toContain("120 messages");
    expect(await textOf("linkedin")).toEndWith(WORDS.states.ready);
    expect(await textOf("whatsapp")).toContain(WORDS.methods.whatsapp);
    expect(await textOf("whatsapp")).toEndWith(WORDS.states.connect);
    await page.getByRole("button", { name: "Import chat" }).waitFor();
    expect(await page.locator("#whatsapp-account").count()).toBe(0);
    expect(await page.locator("#go").innerText()).toBe("Continue");
    expect(await page.locator("#body").innerText()).not.toMatch(
      /\{\w+\}|undefined|Mac/u
    );
    await captureOf(page, "01-rows");
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "messaging-whatsapp-move: while only the old link reads, WhatsApp's row offers Connect, says the chats stay, and signs in by a code",
  async (b) => {
    const { connect, errors, life, page, row, see, seeRows } = await open(b, {
      answers: [QR, { hold: never, lines: [] }],
      apps: [appOf("whatsapp", "WhatsApp", "working", { holds: "9 messages" })],
    });
    await seeRows();
    await row("whatsapp").getByText(WORDS.states.ready).waitFor();
    life.whatsapp = { canMove: true, state: "connected" };
    await see("Your saved chats stay. Life needs you to scan one new code.");
    await captureOf(page, "15-whatsapp-move");
    await connect("whatsapp");
    await see(SIGN_IN.scan.whatsapp);
    expect(asked[0]?.input).toEqual({ network: "whatsapp" });
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "messaging-whatsapp-account: the question names the number, stays when his answer isn't taken, goes once it is, and comes back if it wasn't saved",
  async (b) => {
    const { errors, life, page, press, see, seeRows } = await open(b);
    const question = page.locator("#whatsapp-account");
    await seeRows();
    life.whatsapp = { account: { number: "+15550100" }, state: "connected" };
    await see("Are your saved WhatsApp chats from this account?");
    await see("+15550100");
    await captureOf(page, "16-whatsapp-account");
    for (const [status, why] of [
      [502, "Life couldn’t sign that account out. Try again."],
      [
        409,
        "Life couldn’t take that answer yet. Check the number, then answer again.",
      ],
      [
        400,
        "Life couldn’t confirm your answer. Check the number, then answer again.",
      ],
    ] as const) {
      life.accountStatus = status;
      await press("No");
      await see(why);
      expect(await question.count()).toBe(1);
    }
    await captureOf(page, "17-whatsapp-account-refused");
    // Taken: a read that still asks about the same number is behind, so the question isn't drawn again.
    life.accountStatus = 204;
    await press("Yes");
    await question.waitFor({ state: "detached" });
    await page.waitForTimeout(2500);
    expect(await question.count()).toBe(0);
    expect(life.answered).toEqual([
      { number: "+15550100", same: false },
      { number: "+15550100", same: false },
      { number: "+15550100", same: false },
      { number: "+15550100", same: true },
    ]);
    // Still asked well after: it wasn't saved, so the question comes back and says so.
    await see(
      "Life couldn’t confirm your answer. Check the number, then answer again."
    );
    await see("+15550100");
    // Another account is another question.
    life.whatsapp = { account: { number: "+15550101" }, state: "connected" };
    await see("+15550101");
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "messaging-none: with no app on, the answer is Skip for now, and it moves on",
  async (b) => {
    const { page, press } = await open(b, {
      apps: [appOf("telegram", "Telegram", "off")],
    });
    await press("Skip for now");
    await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
    expect(asked).toEqual([]);
    await page.close();
  }
);

inChrome(
  "messaging-after-sources: reached from Sources, Back stays after a reload; opened by itself there is none",
  async (b) => {
    const { page, seeRows } = await open(b, { step: "sources" });
    const back = page.locator("#back");
    await page.locator("#go").click();
    await seeRows();
    expect(await back.isVisible()).toBe(true);
    await page.reload();
    await seeRows();
    await back.waitFor();
    await page.goto(setupPageUrlOf(setup.url, "messaging"));
    await back.waitFor({ state: "hidden" });
    await seeRows();
    await page.close();
  }
);

inChrome(
  "messaging-stages: setting up shows its stage and time; Cancel stops the gateway and Try again starts over",
  async (b) => {
    const { connect, errors, page, press, see, seeRows } = await open(b, {
      answers: [{ hold: never, lines: [{ stage: "installing_server" }] }],
    });
    await connect("telegram");
    await see(wordsOf(SIGN_IN.settingUp, "Telegram"));
    await see(SIGN_IN.stages[1]?.words ?? "");
    await page.getByText("Elapsed 0:01").waitFor();
    expect(asked.map(({ input }) => input)).toEqual([{ network: "telegram" }]);
    await captureOf(page, "02-starting");
    await press(SIGN_IN.cancel);
    await see(SIGN_IN.cancelled);
    await page.waitForTimeout(300);
    expect(asked[0]?.signal.aborted).toBe(true);
    await captureOf(page, "03-cancelled");
    await press(SIGN_IN.tryAgain);
    await see(wordsOf(SIGN_IN.firstTime));
    expect(asked.length).toBe(2);
    await press(SIGN_IN.finishLater);
    await seeRows();
    await page.waitForTimeout(300);
    expect(asked[1]?.signal.aborted).toBe(true);
    expect([errors, refusals]).toEqual([[], []]);
    await page.close();
  }
);

inChrome(
  "messaging-qr: the code is drawn, asked for again while he scans, and ends connected with Life reconciled",
  async (b) => {
    const { connect, errors, life, page, row, see, seeRows } = await open(b, {
      answers: [QR, { lines: [{ status: "waiting" }] }],
    });
    await connect("telegram");
    await see(SIGN_IN.scan.telegram);
    expect(
      await page
        .locator("img.qr")
        .evaluate(
          (image: HTMLImageElement) => image.complete && image.naturalWidth > 0
        )
    ).toBe(true);
    expect(await page.locator("#body").innerHTML()).not.toContain(
      "made-up-code"
    );
    await captureOf(page, "04-qr");
    await expect.poll(() => asked.length).toBe(3);
    expect(asked[2]?.input).toEqual({
      loginId: "login1",
      network: "telegram",
      stepId: "step1",
      type: "display_and_wait",
    });
    // Another way starts over on the other flow; that one ends the sign-in.
    queue = [DONE];
    life.apps = [appOf("telegram", "Telegram", "working")];
    await page
      .getByRole("button", { exact: true, name: SIGN_IN.byPhone })
      .click();
    await see(`✓ ${wordsOf(SIGN_IN.connected, "Telegram")}`);
    await captureOf(page, "05-connected");
    expect(asked[3]?.input).toEqual({ flow: "phone", network: "telegram" });
    expect(reconciled).toBe(1);
    expect(forgotten).toHaveBeenCalledTimes(1);
    await seeRows();
    await row("telegram").getByText(WORDS.states.ready).waitFor();
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "messaging-form: fields are asked in full, sent once, never drawn back; a refusal says why and can be tried again",
  async (b) => {
    const { connect, errors, life, page, press, see } = await open(b, {
      answers: [
        FORM,
        { lines: [{ error: "Not done: LINE didn't accept that. Try again." }] },
        FORM,
      ],
    });
    await connect("line");
    await see("Sign in with your LINE account.");
    const go = page.locator("#go");
    expect(await go.isDisabled()).toBe(true);
    await page.getByLabel("Email").fill("someone@example.com");
    expect(await go.isDisabled()).toBe(true);
    expect(await page.getByLabel("Password").getAttribute("type")).toBe(
      "password"
    );
    await page.getByLabel("Password").fill("made-up-secret");
    // A poll redraws the page around what he typed.
    await page.waitForTimeout(3500);
    expect(await page.getByLabel("Email").inputValue()).toBe(
      "someone@example.com"
    );
    await captureOf(page, "06-form");
    // One that draws the whole step anew (a line of speech setup came) puts back what he typed.
    await page.locator("h2.q").click();
    life.app = {
      phonePaired: true,
      speechJob: { line: "Speech is ready.", state: "installed" },
      started: true,
    };
    await see("Speech is ready.");
    expect(await page.getByLabel("Email").inputValue()).toBe(
      "someone@example.com"
    );
    expect(await go.isDisabled()).toBe(false);
    await page.getByLabel("Password").press("Enter");
    await see("LINE didn't accept that. Try again.");
    expect(asked[1]?.input).toEqual({
      answers: { email: "someone@example.com", password: "made-up-secret" },
      loginId: "login1",
      network: "line",
      stepId: "step1",
      type: "user_input",
    });
    await captureOf(page, "07-failed");
    await press(SIGN_IN.tryAgain);
    await page.getByLabel("Email").waitFor();
    expect(await page.getByLabel("Email").inputValue()).toBe("");
    expect(await page.content()).not.toContain("made-up-secret");
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "messaging-app-keys: Telegram's two keys open their page and keep the way he picked",
  async (b) => {
    const keys = stepOf({
      fields: [
        { id: "network.api_id", name: "api_id", type: "number" },
        { id: "network.api_hash", name: "api_hash", type: "password" },
      ],
      instructions: `Telegram needs your own keys from https://my.telegram.org. ${networkNamed("telegram").appKeys?.hint}`,
      opens: "https://my.telegram.org",
      type: "app_keys",
    });
    const { connect, page, press } = await open(b, {
      answers: [QR, { hold: never, lines: [] }, keys, DONE],
    });
    await connect("telegram");
    await press(SIGN_IN.byPhone);
    await page
      .getByText("open API development tools and create an app")
      .waitFor();
    const link = page.getByRole("link", { name: "Open my.telegram.org" });
    expect(await link.getAttribute("href")).toBe("https://my.telegram.org/");
    await captureOf(page, "08-app-keys");
    await page.getByLabel("api_id").fill("12345");
    await page.getByLabel("api_hash").fill("made-up");
    await press(SIGN_IN.next);
    await expect.poll(() => asked.at(-1)?.input.type).toBe("app_keys");
    expect(asked.at(-1)?.input.flow).toBe("phone");
    await page.close();
  }
);

inChrome(
  "messaging-code: a code is shown to copy, and a PIN in the bridge's own words needs none",
  async (b) => {
    const { connect, page, see } = await open(b, {
      answers: [
        stepOf({
          display: { data: "ABCD-1234", type: "code" },
          instructions: "Enter this code on your phone.",
          type: "display_and_wait",
        }),
      ],
    });
    await connect("line");
    await see("ABCD-1234");
    expect(await page.locator("img.qr").count()).toBe(0);
    await see("Enter this code on your phone.");
    await see(wordsOf(SIGN_IN.waiting, "LINE"));
    await page.getByRole("button", { name: SIGN_IN.copyCode }).waitFor();
    await captureOf(page, "09-code");
    await page.close();
  }
);

inChrome(
  "messaging-window: a cookie network is signed in from the private window, and what it read never reaches the page",
  async (b) => {
    const { connect, errors, page, see, seeRows } = await open(b, {
      answers: [COOKIES, DONE],
      apps: [appOf("instagram", "Instagram", "off")],
    });
    const signedIn = Promise.withResolvers<Map<string, string>>();
    windowOf = () => signedIn.promise;
    const seen: string[] = [];
    page.on("response", async (response) => {
      if (response.url().endsWith("/network/sign-in")) {
        seen.push(await response.text().catch(() => ""));
      }
    });
    await connect("instagram");
    await see(SIGN_IN.window.title);
    expect(windowStep).toMatchObject({
      fields: [
        {
          id: "session",
          sources: [{ cookie_domain: "example.com", name: "sid" }],
        },
      ],
      url: "https://example.com/login",
      user_agent: "Made up",
      wait_for_url_pattern: "^https://example.com/home",
    });
    await captureOf(page, "10-window");
    signedIn.resolve(new Map([["session", "made-up-session"]]));
    await see(`✓ ${wordsOf(SIGN_IN.connected, "Instagram")}`);
    expect(asked[1]?.input).toEqual({
      answers: { session: "made-up-session" },
      loginId: "login1",
      network: "instagram",
      stepId: "step1",
      type: "cookies",
    });
    await seeRows();
    expect(seen.join("")).toContain('"done"');
    expect(seen.join("")).not.toMatch(/made-up-session|cookies/u);
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "messaging-window-stops: a closed window and a missing browser say so with a next step; leaving closes the window",
  async (b) => {
    const { connect, page, press, see, seeRows } = await open(b, {
      answers: [COOKIES, COOKIES, COOKIES, COOKIES],
      apps: [appOf("instagram", "Instagram", "off")],
    });
    const fails = (why: string) => () => Promise.reject(new Error(why));
    windowOf = fails(
      "The sign-in window was closed before the sign-in finished"
    );
    await connect("instagram");
    await see("The sign-in window was closed before the sign-in finished.");
    windowOf = fails(
      "Edge isn't signed by Microsoft, so Life didn't open it. Reinstall Edge, then try again."
    );
    await press(SIGN_IN.tryAgain);
    await page.getByText("Reinstall Edge, then try again.").waitFor();
    await captureOf(page, "12-unproven-browser");
    windowOf = fails(NO_SIGN_IN_BROWSER);
    await press(SIGN_IN.tryAgain);
    await see(`${NO_SIGN_IN_BROWSER.replace(/\.$/u, "")}.`);
    await captureOf(page, "11-no-browser");
    let openFor: AbortSignal | undefined;
    windowOf = (signal) => {
      openFor = signal;
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("closed")));
      });
    };
    await press(SIGN_IN.tryAgain);
    await see(SIGN_IN.window.title);
    await press(SIGN_IN.finishLater);
    await seeRows();
    await expect.poll(() => openFor?.aborted).toBe(true);
    // Nothing was sent on for the window he left.
    expect(asked.length).toBe(4);
    await page.close();
  }
);

inChrome(
  "messaging-reopened: the page reloaded mid sign-in stops the old one, shows where it stands and signs in again",
  async (b) => {
    const { connect, errors, life, page, row, see, seeRows } = await open(b, {
      answers: [QR, { hold: never, lines: [] }],
    });
    await connect("telegram");
    await see(SIGN_IN.scan.telegram);
    await expect.poll(() => asked.length).toBe(2);
    life.apps = [
      appOf("telegram", "Telegram", "waiting_on_user", {
        needsSignIn: true,
        why: "Telegram isn’t signed in.",
      }),
    ];
    await page.reload();
    await seeRows();
    await expect.poll(() => asked[1]?.signal.aborted).toBe(true);
    await row("telegram").getByText("Telegram isn’t signed in.").waitFor();
    queue = [QR];
    await connect("telegram");
    await see(SIGN_IN.scan.telegram);
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "messaging-failures: no answer, a refusal, a half answer and a step this Life can't draw each say so, with Try again",
  async (b) => {
    const { connect, page, press, see, seeRows } = await open(b, {
      answers: [
        {
          lines: [{ error: "Not done: messaging can’t start here." }],
          status: 400,
        },
        { lines: [{ stage: "configuring" }] },
        { lines: [{ nothing: "known" }] },
        stepOf({ type: "something_new" }),
      ],
    });
    await connect("telegram");
    for (const words of [
      "Messaging can’t start here.",
      "Life isn’t answering on this PC right now.",
      "Life’s sign-in response couldn’t be read.",
      SIGN_IN.needsUpdate,
    ]) {
      await see(words);
      await press(SIGN_IN.tryAgain);
    }
    await press(SIGN_IN.finishLater);
    await seeRows();
    expect(asked.length).toBe(5);
    await page.close();
  }
);

inChrome(
  "messaging-retry: a restart that fails is tried again by itself, then says what to do; Life's own refusal shows at once",
  async (b) => {
    const { life, page, ran, row, see, seeRows } = await open(b);
    await seeRows();
    const tries = () => ran.filter(([command]) => command === "bridge").length;
    life.restart = "error: the homeserver didn't answer\nexit: 1";
    const retry = row("messenger").getByRole("button");
    await retry.click();
    await see(wordsOf(WORDS.restartAgain, "Messenger"));
    expect(await retry.innerText()).toBe(WORDS.states.restarting);
    expect(await retry.isDisabled()).toBe(true);
    await captureOf(page, "13-retrying");
    // The second try starts it.
    life.restart = "exit: 0";
    await row("messenger")
      .getByText(WORDS.states.restart, { exact: true })
      .waitFor();
    expect(tries()).toBe(2);
    expect(await page.locator("#body").innerText()).not.toContain(
      wordsOf(WORDS.restartAgain, "Messenger")
    );
    life.restart = "error: Not done: Life is updating.\nexit: 1";
    await retry.click();
    await see("Life is updating.");
    expect(tries()).toBe(3);
    life.restart = "exit: 1";
    await retry.click();
    await page
      .getByText(wordsOf(WORDS.restartFailed, "Messenger"))
      .waitFor({ timeout: 20_000 });
    await captureOf(page, "14-retry-failed");
    expect(tries()).toBe(6);
    await page.close();
  }
);

const signInAt = (init: RequestInit) =>
  fetch(new URL("/network/sign-in", setup.url), { method: "POST", ...init });
const ORIGIN = new URL(setup.url).origin;
const KEYED = { authorization: `Bearer ${localKey()}`, origin: ORIGIN };

test("messaging-door: only this page, with the key, a known step and never a page's cookies, reaches the gateway", async () => {
  asked = [];
  const body = JSON.stringify({ network: "telegram" });
  const statusOf = async (init: RequestInit) => (await signInAt(init)).status;
  expect(await statusOf({ body, headers: { origin: ORIGIN } })).toBe(401);
  expect(
    await statusOf({
      body,
      headers: { ...KEYED, origin: "https://example.com" },
    })
  ).toBe(403);
  expect(
    await statusOf({
      body,
      headers: { authorization: KEYED.authorization },
    })
  ).toBe(403);
  for (const refused of [
    "not json",
    JSON.stringify({ network: "unknown" }),
    JSON.stringify({ extra: true, network: "telegram" }),
    JSON.stringify({
      answers: { session: "x" },
      loginId: "a",
      network: "instagram",
      stepId: "b",
      type: "cookies",
    }),
  ]) {
    expect([
      refused,
      await statusOf({ body: refused, headers: KEYED }),
    ]).toEqual([refused, 400]);
  }
  expect(
    await statusOf({ body: "x".repeat(1024 * 1024 + 1), headers: KEYED })
  ).toBe(413);
  expect(asked).toEqual([]);
  queue = [DONE];
  const taken = await signInAt({ body, headers: KEYED });
  expect(await taken.text()).toBe('{"status":"done"}\n');
  expect(asked.length).toBe(1);
});
