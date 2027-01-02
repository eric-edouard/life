import { afterAll, expect, test } from "bun:test";

import { isObject } from "../../core/settings";
import { newSetupPage } from "../../test-data/setup-page-browser";
import type {
  TestBrowser as Browser,
  TestPage as Page,
  TestRoute as Route,
} from "../../test-data/test-browser";
import { launchTestBrowser } from "../../test-data/test-browser";
import { setupPageUrlOf } from "../platform/children";
import { createSetupReporter } from "../setup/setup-reporting";
import { serveSetup } from "./setup-server";
import { trayStepOf } from "./supervise";

interface RunBody {
  args: string[];
  input?: string;
}
interface AgentAsk {
  callback?: string;
  confirmed?: boolean;
  flowId?: string;
  instanceId?: string;
  model?: string;
  op?: string;
}

const codexModelsOutput = `${JSON.stringify([
  { id: "gpt-6.3-astra", name: "gpt-6.3-astra · High list price" },
])}\nexit: 0`;

const runBodyOf = (value: unknown): RunBody | undefined => {
  if (
    typeof value !== "object" ||
    value === null ||
    !("args" in value) ||
    !Array.isArray(value.args)
  ) {
    return undefined;
  }
  const input = "input" in value ? value.input : undefined;
  return {
    args: value.args.filter((arg): arg is string => typeof arg === "string"),
    ...(typeof input === "string" ? { input } : {}),
  };
};

const agentAskOf = (input: string | undefined): AgentAsk | undefined => {
  if (input === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(input);
    if (!isObject(parsed)) {
      return undefined;
    }
    return {
      ...(typeof parsed.op === "string" ? { op: parsed.op } : {}),
      ...(typeof parsed.instanceId === "string"
        ? { instanceId: parsed.instanceId }
        : {}),
      ...(typeof parsed.model === "string" ? { model: parsed.model } : {}),
      ...(typeof parsed.confirmed === "boolean"
        ? { confirmed: parsed.confirmed }
        : {}),
      ...(typeof parsed.flowId === "string" ? { flowId: parsed.flowId } : {}),
      ...(typeof parsed.callback === "string"
        ? { callback: parsed.callback }
        : {}),
    };
  } catch {
    return undefined;
  }
};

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
const browser: Browser | null = await launchTestBrowser({
  throwOnMissing: process.env.GITHUB_ACTIONS === "true",
});
afterAll(async () => {
  await browser?.close();
  setup.close();
}, 30_000);

/** Saves the page in light and dark when `LIFE_CAPTURE_SETUP_DIR` names a folder outside the repo. */
const captureOf = async (page: Page, name: string): Promise<void> => {
  const dir = process.env.LIFE_CAPTURE_SETUP_DIR;
  if (dir === undefined || dir === "") {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({
      fullPage: true,
      path: `${dir}/${name}-${colorScheme}.png`,
    });
  }
};

/** Setup's own AI step on a computer already set up, as a reload finds it: opened from outside it is AI accounts. */
const stayOnAiStep = async (page: Page): Promise<void> => {
  await page.locator("h2.q, [data-ai]").first().waitFor();
  await page.evaluate(() => {
    sessionStorage.setItem("step", "ai");
    sessionStorage.setItem("explicitStep", "ai");
  });
  await page.reload();
};

test.skipIf(browser === null)(
  "the first step draws its mark and its answer with no page error",
  async () => {
    if (browser === null) {
      return;
    }
    const page = await newSetupPage(browser);
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      errors.push(error.stack ?? error.message);
    });
    // The made-up data copy is already set up, so the real read moves on from this step as soon as it lands.
    await page.route("**/app", (route) =>
      route.fulfill({ json: { started: false } })
    );
    await page.goto(setup.url);
    await page.locator("h2.q", { hasText: "Welcome to Life" }).waitFor();
    expect(errors).toEqual([]);
    await page.locator("#go", { hasText: "Start" }).waitFor({ timeout: 5000 });
    await page.locator(".mark svg").waitFor({ timeout: 5000 });
  },
  20_000
);

test.skipIf(!browser)(
  "Claude sign-in resumes in the same tab, masks the code and submits it once",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    let starts = 0;
    let finishes = 0;
    let isReloaded = false;
    try {
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started: true } })
      );
      await page.route("**/run", (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const reply = (data: unknown) =>
          route.fulfill({ body: `${JSON.stringify(data)}\nexit: 0` });
        if (body === undefined || body.args[0] !== "agent-service") {
          return reply({});
        }
        const { input } = body;
        const ask = agentAskOf(input);
        if (ask?.op === "list") {
          return reply([
            {
              instanceId: "claudeAgent",
              label: "Claude",
              enabled: true,
              canSignIn: !finishes,
              signedIn: !!finishes,
              note: finishes ? undefined : "run claude auth login",
            },
          ]);
        }
        if (ask?.op === "sign-in") {
          starts++;
          return reply({ phase: "starting", flowId: "one" });
        }
        if (ask?.op === "sign-in-state") {
          return reply(
            isReloaded
              ? { phase: "waiting", flowId: "one", pasteBack: "code" }
              : { phase: "starting", flowId: "one" }
          );
        }
        if (
          ask?.op === "finish-sign-in" &&
          ask.flowId === "one" &&
          ask.callback === "synthetic#example"
        ) {
          finishes++;
          return reply({ phase: "succeeded" });
        }
        return reply({ phase: "failed" });
      });
      await page.goto(setupPageUrlOf(setup.url, "agents"));
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByText("Preparing to sign in.").waitFor();
      isReloaded = true;
      await page.reload();
      const paste = page.locator("#agent-paste");
      await paste.waitFor({ timeout: 4000 });
      expect(await paste.getAttribute("type")).toBe("password");
      expect(
        await page.getByRole("button", { name: "Done", exact: true }).count()
      ).toBe(0);
      await paste.fill("synthetic#example");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page
        .getByText("Signed in", { exact: true })
        .waitFor({ timeout: 4000 });
      expect([starts, finishes]).toEqual([1, 1]);
      expect(
        await page.evaluate(() => sessionStorage.getItem("signingIn"))
      ).toBeNull();
    } finally {
      await page.context().close();
    }
  },
  15_000
);

test.skipIf(!browser)(
  "Pair an app and AI accounts reopen a finished tab while unrelated checks stall",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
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
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        if (args[0] === "computer" && stall) {
          await computer.promise;
        }
        if (args[0] === "agent-service") {
          const rows = [
            {
              instanceId: "claudeAgent",
              label: "Claude",
              enabled: true,
              canSignIn: true,
            },
          ];
          return await route.fulfill({
            body: `${JSON.stringify(rows)}\nexit: 0`,
          });
        }
        if (args[0] === "pair") {
          pairs++;
        }
        await route.fulfill({
          body:
            args[0] === "pair"
              ? "life://pair?code=EXAMPLE\nexit: 0"
              : "{}\nexit: 0",
        });
      });
      await page.goto(setup.url);
      await page.getByText("You’re connected", { exact: true }).waitFor();
      await page.evaluate(() => sessionStorage.setItem("done", "1"));
      stall = true;
      await page.goto(setupPageUrlOf(setup.url, trayStepOf("agent-accounts")));
      const signIn = page.getByRole("button", { name: "Sign in", exact: true });
      await signIn.waitFor({ timeout: 3000 });
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await page.getByText("More settings", { exact: true }).click();
      await page
        .getByRole("button", { name: "AI accounts", exact: true })
        .click({ timeout: 2000 });
      await signIn.waitFor({ timeout: 3000 });
      await page.getByRole("button", { name: "Done", exact: true }).click();

      await page.route("**/qr", (route) =>
        route.fulfill({
          body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
          contentType: "image/svg+xml",
        })
      );
      await page.goto(setupPageUrlOf(setup.url, trayStepOf("pair-an-app")));
      // WP3: Pair prepares one QR automatically on entry without an extra tap.
      await page.locator("#qr svg").waitFor({ timeout: 3500 });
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
  15_000
);

test.skipIf(!browser)(
  "Google decline and Cancel keep it ticked for another try, Skip still leaves",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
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
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        if (
          args[0] === "sign-in" &&
          args[1] === "codex" &&
          args[2] === "models"
        ) {
          await route.fulfill({ body: codexModelsOutput });
          return;
        }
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
      await page.getByText("Sign-in wasn’t finished.").waitFor();
      expect(await tick.getAttribute("aria-checked")).toBe("true");
      expect(await page.locator("#go").innerText()).toBe("Connect Google");
      expect(await page.locator("#email").inputValue()).toBe(
        "reader@example.com"
      );
      await page.locator("#go").click();
      await page.locator("#cancel").click();
      await page.getByText("Sign-in stopped.").waitFor();
      expect(await tick.getAttribute("aria-checked")).toBe("true");
      await page.locator("[data-skip-sources]").click();
      await tick.waitFor({ state: "detached" });
      connected = true;
      await page.goto(sources);
      await page
        .getByText("Add another Google account", { exact: true })
        .click();
      await page.locator("#extra-google").fill("second@example.com");
      await page.locator("[data-add-google]").click();
      await page.locator("#cancel").waitFor();
      expect(await page.locator("#back").isVisible()).toBe(false);
      await page.locator("#cancel").click();
      await page.getByText("Sign-in stopped.").waitFor();
      finish.resolve();
      await page.goto(sources);
      await page
        .getByText("Add another Google account", { exact: true })
        .click();
      await page.locator("#extra-google").waitFor();
      expect(await tick.getAttribute("aria-checked")).toBe("true");
      expect(attempts).toBe(3);
    } finally {
      finish.resolve();
      await page.close();
    }
  },
  18_000
);

for (const [how, email, reply] of [
  ["refused", "reader@example.com", "error: Sign-in declined\nexit: 1"],
  ["without an address", "", undefined],
  ["cancelled", "reader@example.com", undefined],
] as const) {
  test.skipIf(!browser)(
    `Google ${how} stays ticked while the other ticked source is saved`,
    async () => {
      if (!browser) {
        return;
      }
      const page = await newSetupPage(browser);
      const never = Promise.withResolvers<void>();
      let saved: string[] = ["voice"];
      let asks = 0;
      try {
        page.setDefaultTimeout(4000);
        await page.route("**/app", (route) =>
          route.fulfill({ json: { started: true, owner: { email } } })
        );
        await page.route("**/settings", (route) =>
          route.fulfill({ json: { sources: saved } })
        );
        await page.route("**/integrations", (route) =>
          route.fulfill({
            json: [
              { group: "sources", id: "google", name: "Google", state: "off" },
              {
                group: "sources",
                id: "source:git",
                name: "Git",
                state: saved.includes("git") ? "working" : "off",
              },
            ],
          })
        );
        await page.route("**/run", async (route) => {
          const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
          if (args[0] === "connect-google") {
            asks++;
            if (reply === undefined) {
              await never.promise;
            }
            await route.fulfill({ body: reply ?? "exit: 1" }).catch(() => {
              // The page dropped this request when he cancelled.
            });
            return;
          }
          if (args[0] === "settings" && args[2] === "sources") {
            const sources: unknown = JSON.parse(args[3] ?? "[]");
            saved = Array.isArray(sources) ? sources.map(String) : [];
          }
          await route.fulfill({ body: "{}\nexit: 0" });
        });
        await page.goto(setupPageUrlOf(setup.url, "sources"));
        const google = page.locator('[data-src="google"]');
        await google.click();
        await page.locator('[data-src="source:git"]').click();
        await page.locator("#go", { hasText: "Connect 2" }).click();
        if (how === "cancelled") {
          await page.locator("#cancel").click();
        }
        await page.locator('[data-src="source:git"] .ok').waitFor();
        await page.locator("#go:enabled").waitFor();
        expect(saved).toEqual(["voice", "git"]);
        expect(await google.getAttribute("aria-checked")).toBe("true");
        expect(await google.locator(".why").count()).toBe(1);
        expect(await page.locator("#go").innerText()).toBe("Connect Google");
        expect(asks).toBe(email === "" ? 0 : 1);
        await captureOf(page, `windows-7-google-${how.split(" ")[0]}`);
        await page.locator("[data-skip-sources]").click();
        await google.waitFor({ state: "detached" });
      } finally {
        never.resolve();
        await page.close();
      }
    },
    15_000
  );
}

/** Setup's page over a made-up Life that can stop answering: refused outright, or a hang on his accounts alone. */
const openOverLife = async (browserNow: Browser, step: string, app: object) => {
  const page = await newSetupPage(browserNow);
  const life = { down: false };
  const hung = Promise.withResolvers<void>();
  page.setDefaultTimeout(8000);
  const answers = (json: unknown) => (route: Route) =>
    life.down ? route.abort() : route.fulfill({ json });
  await page.route("**/app", answers(app));
  await page.route("**/settings", answers({}));
  await page.route("**/integrations", answers([]));
  await page.route("**/run", async (route) => {
    const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
    if (args[0] === "agent-service") {
      if (life.down) {
        await hung.promise;
      }
      await route
        .fulfill({
          body: `${JSON.stringify([
            {
              canSignIn: true,
              enabled: true,
              instanceId: "claudeAgent",
              label: "Claude",
            },
          ])}\nexit: 0`,
        })
        .catch(() => {
          // The page closed first.
        });
      return;
    }
    await (life.down
      ? route.abort()
      : route.fulfill({ body: '{"line":"Sample PC"}\nexit: 0' }));
  });
  await page.goto(step === "" ? setup.url : setupPageUrlOf(setup.url, step));
  return { hung, life, page };
};

/** Whether each of `selectors` can be pressed now, once the page says Life is (or is no longer) answering. */
const pressableOf = async (
  page: Page,
  isLost: boolean,
  selectors: string[]
) => {
  await page
    .locator("#status")
    .waitFor({ state: isLost ? "visible" : "hidden" });
  return await Promise.all(
    selectors.map((selector) => page.locator(selector).first().isEnabled())
  );
};

/** Sources with Google and Git off, over a helper whose Google sign-in and settings write wait on the test. */
const openSources = async (browserNow: Browser) => {
  const page = await newSetupPage(browserNow);
  const google: Route[] = [];
  const writes: Route[] = [];
  const seen = { apps: 0, saved: ["voice"] };
  page.setDefaultTimeout(8000);
  await page.route("**/app", (route) => {
    seen.apps += 1;
    return route.fulfill({
      json: { owner: { email: "reader@example.com" }, started: true },
    });
  });
  await page.route("**/settings", (route) =>
    route.fulfill({ json: { sources: seen.saved } })
  );
  await page.route("**/integrations", (route) =>
    route.fulfill({
      json: [
        { group: "sources", id: "google", name: "Google", state: "off" },
        {
          group: "sources",
          id: "source:git",
          name: "Git",
          state: seen.saved.includes("git") ? "working" : "off",
        },
        {
          howFarBack: {
            choices: [{ from: "2026-12-01", hours: 1, label: "3 weeks" }],
          },
          id: "ai",
          state: "working",
        },
      ],
    })
  );
  await page.route("**/run", async (route) => {
    const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
    if (args[0] === "connect-google") {
      google.push(route);
    } else if (args[0] === "settings" && args[2] === "sources") {
      writes.push(route);
    } else {
      await route.fulfill({ body: "{}\nexit: 0" });
    }
  });
  await page.goto(setupPageUrlOf(setup.url, "sources"));
  await page.locator('[data-src="google"]').click();
  return { google, page, seen, writes };
};

/** Waits for `count` more reads of `/integrations`, each drawn before the next one starts. */
const integrationReads = async (page: Page, count: number): Promise<void> => {
  for (let read = 0; read < count; read += 1) {
    await page.waitForResponse("**/integrations", { timeout: 20_000 });
  }
};

/** Messaging comes after Sources: its own answer moves on. */
/** Right after the AI: each use of the screen asked for, and left off. */
const passScreen = async (page: Page): Promise<void> => {
  for (const use of [
    "Find anything you saw",
    "Use this computer from your phone",
  ]) {
    await page.locator("h2.q", { hasText: use }).waitFor();
    await page.locator("#skip", { hasText: "Not now" }).click();
  }
};

const passMessaging = async (page: Page): Promise<void> => {
  await page.locator("h2.q", { hasText: "Any messaging apps?" }).waitFor();
  await page.locator("#go:enabled").click();
};

/** Waits until `isDone` holds. */
const until = async (isDone: () => boolean): Promise<void> => {
  while (!isDone()) {
    await Bun.sleep(20);
  }
};

test.skipIf(!browser)(
  "Cancel of Google keeps the foot busy until the other source is saved",
  async () => {
    if (!browser) {
      return;
    }
    const { google, page, seen, writes } = await openSources(browser);
    try {
      await page.locator('[data-src="source:git"]').click();
      await page.locator("#go:enabled", { hasText: "Connect 2" }).click();
      await until(() => google.length === 1);
      await page.locator("#cancel").click();
      await until(() => writes.length === 1);
      await page.getByText("Sign-in stopped.").waitFor();
      const skip = page.locator("[data-skip-sources]");
      expect(await skip.isEnabled()).toBe(false);
      expect(await page.locator("#go").isEnabled()).toBe(false);
      expect(await page.locator("#go").textContent()).toContain("Connecting…");
      expect(await page.locator("#cancel").isVisible()).toBe(false);
      expect(await page.locator("#back").isVisible()).toBe(false);
      await captureOf(page, "windows-f2-saving-after-cancel");

      seen.saved = ["voice", "git"];
      await writes[0]?.fulfill({ body: "exit: 0" });
      await page
        .locator("#go:enabled", { hasText: "Connect Google" })
        .waitFor();
      await skip.click();
      await page.locator('[data-src="google"]').waitFor({ state: "detached" });
      expect(await page.locator("#body").textContent()).not.toContain(
        "couldn't save"
      );
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A source save that is refused or hangs says why, and only on its own step",
  async () => {
    if (!browser) {
      return;
    }
    const { page, seen, writes } = await openSources(browser);
    try {
      // The save's own minute, cut short.
      await page.evaluate(() => {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        AbortSignal.timeout = (ms) => timeout(ms === 60_000 ? 1000 : ms);
      });
      await page.locator('[data-src="google"]').click();
      await page.locator('[data-src="source:git"]').click();
      const connect = page.locator("#go:enabled", { hasText: "Connect 1" });
      await connect.click();
      await until(() => writes.length === 1);
      await writes[0]?.fulfill({ body: "error: Disk full\nexit: 1" });
      const refused = page.getByText("Life couldn't save that: Disk full");
      await refused.waitFor();
      await connect.waitFor();
      await captureOf(page, "windows-g3-refused-save");

      await connect.click();
      await until(() => writes.length === 2);
      expect(await refused.count()).toBe(0);
      const late = page.getByText("Life took too long to save that.");
      await late.waitFor();
      await connect.waitFor();
      expect(await page.locator("#back").isVisible()).toBe(false);
      await captureOf(page, "windows-g2-hung-save");

      // It landed after all: the next step, which draws its own refused save, starts clean.
      seen.saved = ["voice", "git"];
      await page.locator("#go:enabled", { hasText: "Continue" }).click();
      await passMessaging(page);
      await page.getByText("Your pick is your OK").waitFor();
      expect(await late.count()).toBe(0);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Google tried again drops the last reason while it signs in",
  async () => {
    if (!browser) {
      return;
    }
    const { google, page } = await openSources(browser);
    try {
      const connect = page.locator("#go:enabled", {
        hasText: "Connect Google",
      });
      await connect.click();
      await until(() => google.length === 1);
      await google[0]?.fulfill({ body: "error: Sign-in declined\nexit: 1" });
      await page.getByText("Sign-in wasn’t finished.").waitFor();
      await connect.click();
      await until(() => google.length === 2);
      expect(await page.getByText("Sign-in wasn’t finished.").count()).toBe(0);
      await captureOf(page, "windows-f3-google-again");
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A running answer keeps its clock and spinner through the polls",
  async () => {
    if (!browser) {
      return;
    }
    const { google, page, seen } = await openSources(browser);
    try {
      await page.locator("#go:enabled").click();
      await until(() => google.length === 1);
      const spinner = await page.locator("#go .spin").elementHandle();
      const reads = seen.apps;
      await until(() => seen.apps >= reads + 2);
      expect(await spinner.evaluate((el) => el.isConnected)).toBe(true);
      expect(await page.locator("#go .clock").textContent()).not.toBe("");
    } finally {
      await page.close();
    }
  },
  25_000
);

for (const [id, name] of [
  ["claude", "Claude"],
  ["codex", "ChatGPT (Codex)"],
  ["openrouter", "OpenRouter"],
] as const) {
  test.skipIf(!browser)(
    `${name} not signed in can wait: setup goes on, and the finished page says why memory is not ready`,
    async () => {
      if (!browser) {
        return;
      }
      const page = await newSetupPage(browser, undefined, "ai");
      let engine = "";
      let state = "waiting_on_user";
      const waiting = "Sample account needs its sign-in.";
      try {
        page.setDefaultTimeout(8000);
        await page.route("**/app", (route) =>
          route.fulfill({ json: { started: true } })
        );
        await page.route("**/settings", (route) =>
          route.fulfill({ json: { engine } })
        );
        await page.route("**/integrations", (route) =>
          route.fulfill({
            json: [
              {
                id: "ai",
                requirements:
                  id === "openrouter"
                    ? [{ done: state === "working", kind: "credits" }]
                    : [],
                state,
                why: waiting,
              },
            ],
          })
        );
        await page.route("**/run", async (route) => {
          const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
          if (args[0] === "ai") {
            engine = args[1] ?? "";
          }
          await route.fulfill({
            body:
              args[1] === "folders"
                ? "[]\nexit: 0"
                : args[0] === "sign-in" && args[2] !== "install"
                  ? "exit: 1"
                  : "{}\nexit: 0",
          });
        });
        await page.goto(setup.url);
        await page.locator(`[data-ai="${id}"]`).click();
        if (id === "openrouter") {
          await page.locator("#go", { hasText: "Continue with" }).click();
        }
        const line = page.locator(".steps li.bad .why");
        await line.waitFor();
        const why = await line.evaluate(
          (el) => el.firstChild?.textContent ?? ""
        );
        expect(why).not.toBe("");
        const later = page.getByRole("button", {
          name: `Set up ${name} later`,
        });
        await later.waitFor();
        const said = (await page.locator("#body").textContent()) ?? "";
        expect(said).toContain(`Memory needs ${name}.`);
        expect(said.split(why).length - 1).toBe(1);
        await captureOf(page, `windows-f1-${id}-later`);
        await later.click();
        await passScreen(page);
        await page.locator("[data-skip-sources]").waitFor();
        await page.reload();
        await page.locator("[data-skip-sources]").click();
        await page.locator("h2.q", { hasText: "Now your phone" }).waitFor();
        await page.locator("[data-pair-later]:visible").first().click();
        await page.locator("h2.q", { hasText: "Life is running" }).waitFor();
        await page
          .locator(".kv", { hasText: "Memory" })
          .getByText(waiting)
          .waitFor();
        await page.locator('[data-open-step="pair"]').waitFor();
        await captureOf(page, `windows-f4-${id}-finished`);
        // Paid or signed in since: the same page says so by itself.
        state = "working";
        const ready = page
          .locator(".kv", { hasText: "Memory" })
          .getByText(/^✓ /u);
        await ready.waitFor();
        await captureOf(page, `windows-g1-${id}-ready`);
        state = "waiting_on_user";
        // Opened again, the page knows it from the server alone.
        await page.reload();
        await page
          .locator(".kv", { hasText: "Memory" })
          .getByText(waiting)
          .waitFor();
        expect(await page.locator("#go").isEnabled()).toBe(true);
      } finally {
        await page.close();
      }
    },
    25_000
  );
}

test.skipIf(!browser)(
  "The finished page reads the agent accounts again, but never in a hidden tab",
  async () => {
    if (!browser) {
      return;
    }
    let reads = 0;
    let states = 0;
    const page = await openOver(
      browser,
      "",
      { app: { phonePaired: true, started: true } },
      (args) => {
        reads += args[0] === "agent-service" ? 1 : 0;
        return Promise.resolve(
          args[0] === "agent-service" ? "[]\nexit: 0" : undefined
        );
      }
    );
    page.on("request", (request) => {
      states += request.url().endsWith("/app") ? 1 : 0;
    });
    const until = async (isDone: () => boolean) => {
      while (!isDone()) {
        await page.waitForTimeout(100);
      }
    };
    const hide = async (isHidden: boolean) => {
      await page.evaluate((value) => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value,
        });
      }, isHidden);
    };
    try {
      await page.locator("#go", { hasText: "Done" }).waitFor();
      await until(() => reads >= 2);
      await hide(true);
      // A poll already running may still ask once.
      let seen = states;
      await until(() => states > seen);
      const before = reads;
      seen = states;
      await until(() => states > seen + 1);
      expect(reads).toBe(before);
      await hide(false);
      await until(() => reads > before);
    } finally {
      await page.close();
    }
  },
  40_000
);

test.skipIf(!browser)(
  "Life stops answering on the finished page: Done still closes it",
  async () => {
    if (!browser) {
      return;
    }
    const { hung, life, page } = await openOverLife(browser, "", {
      phonePaired: true,
      started: true,
    });
    try {
      await page.locator("#go", { hasText: "Done" }).waitFor();
      life.down = true;
      expect(await pressableOf(page, true, ["#go"])).toEqual([true]);
    } finally {
      hung.resolve();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A read that fails after a newer one worked never brings the lost banner back",
  async () => {
    if (!browser) {
      return;
    }
    const { life, page } = await openOverLife(browser, "", { started: false });
    const held: Route[] = [];
    let isHolding = false;
    try {
      await page.route("**/app", async (route) => {
        if (isHolding) {
          held.push(route);
        } else {
          await route.fallback();
        }
      });
      await page.getByText("Sample PC").waitFor();
      life.down = true;
      await pressableOf(page, true, ["#go"]);
      isHolding = true;
      await until(() => held.length === 1);
      isHolding = false;
      life.down = false;
      await page.locator("[data-retry-connection]").click();
      expect(await pressableOf(page, false, ["#go"])).toEqual([true]);
      // Frozen, so no later poll can hide a banner this old answer brought back.
      isHolding = true;
      await held[0]?.abort();
      await page.waitForTimeout(500);
      expect(await page.locator("#status").isVisible()).toBe(false);
      expect(await page.locator("#go").isEnabled()).toBe(true);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Windows AI cards say what a tap does, and a failed setup is never in use and says why once",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const picked = Promise.withResolvers<void>();
    let engine = "claude";
    let fails = true;
    try {
      page.setDefaultTimeout(8000);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started: true } })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({ json: { engine } })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({
          json: [{ id: "ai", state: "working" }],
        })
      );
      await page.route("**/run", async (route) => {
        const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
        if (args[0] === "ai") {
          engine = args[1] ?? "";
        }
        if (args[0] === "sign-in") {
          await picked.promise;
        }
        await route.fulfill({
          body: args[0] === "sign-in" && fails ? "exit: 1" : "{}\nexit: 0",
        });
      });
      await page.goto(setupPageUrlOf(setup.url, "ai"));
      await stayOnAiStep(page);
      const stateOf = (id: string) =>
        page.locator(`[data-ai="${id}"] .state`).textContent();
      await page.locator('[data-ai="claude"]', { hasText: "In use" }).waitFor();
      expect(await stateOf("codex")).toBe("Set up");
      expect(await stateOf("openrouter")).toBe("Set up");
      expect(await page.locator("#body [role=radio]").count()).toBe(0);
      await captureOf(page, "windows-2-cards");

      await page.locator('[data-ai="codex"]').click();
      await page
        .locator('[data-ai="codex"]', { hasText: "Setting up" })
        .waitFor();
      await captureOf(page, "windows-2-setting-up");

      picked.resolve();
      await page.locator(".steps li.bad .why").waitFor();
      // Claude, which works, is still the memory's AI.
      await page
        .locator("[data-ai-readiness]", { hasText: "✓ Claude" })
        .waitFor();
      expect(engine).toBe("claude");
      expect(await page.locator("#go").textContent()).toBe("Continue");
      expect(await page.locator("[data-ai] .state").count()).toBe(0);
      const line = page.locator(".steps li.bad .why");
      const why = await line.evaluate((el) => el.firstChild?.textContent ?? "");
      expect(why).not.toBe("");
      const said = (await page.locator("#body").textContent()) ?? "";
      expect(said.split(why).length - 1).toBe(1);
      await captureOf(page, "windows-2-failed");

      await page.locator("[data-ai-change]").click();
      await page.locator('[data-ai="claude"]', { hasText: "In use" }).waitFor();
      expect(await stateOf("codex")).toBe("Set up");

      // Signed in, ChatGPT takes over.
      fails = false;
      await page.locator('[data-ai="codex"]').click();
      await page
        .locator("[data-ai-readiness]", { hasText: "✓ ChatGPT" })
        .waitFor();
      expect(engine).toBe("codex");
      expect(await page.locator("#go").textContent()).toBe("Continue");
      expect(await page.getByText("Memory needs").count()).toBe(0);
      await captureOf(page, "windows-g1-ai-step-ready");
      await page.locator("[data-ai-change]").click();
      await page.locator('[data-ai="claude"]').waitFor();
      expect(await stateOf("claude")).toBe("Set up");
      expect(await stateOf("codex")).toBe("In use");
    } finally {
      picked.resolve();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Windows backup picks no folder for him, and one found late moves no button",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    let folders: object[] = [];
    const starts: string[][] = [];
    try {
      page.setDefaultTimeout(8000);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { phonePaired: true, started: true } })
      );
      await page.route("**/settings", (route) => route.fulfill({ json: {} }));
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", async (route) => {
        const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
        if (args[0] === "backup" && args[1] === "start") {
          starts.push(args);
          await route.fulfill({ body: "sample-key\nexit: 0" });
          return;
        }
        const isFolders = args[0] === "backup" && args[1] === "folders";
        await route.fulfill({
          body: `${isFolders ? JSON.stringify(folders) : "{}"}\nexit: 0`,
        });
      });
      await page.goto(setupPageUrlOf(setup.url, "backup"));
      await page.locator("[data-refresh-folders]").waitFor();
      const go = page.locator("#go");
      const skip = page.getByRole("button", { name: "Skip for now" });
      expect(await go.isVisible()).toBe(false);
      expect(await skip.isVisible()).toBe(true);
      await captureOf(page, "windows-5-no-folder");

      folders = [
        { name: "OneDrive", path: "C:\\Users\\demo\\OneDrive" },
        { name: "Google Drive", path: "G:\\My Drive" },
      ];
      await page.locator("[data-refresh-folders]").click();
      const cards = page.locator('[data-bk][role="radio"]');
      await cards.first().waitFor();
      expect(await go.isVisible()).toBe(true);
      expect(await go.textContent()).toBe("Back up here");
      expect(await go.isEnabled()).toBe(false);
      expect(await page.locator('[data-bk][aria-checked="true"]').count()).toBe(
        0
      );
      await go.click({ force: true });
      expect(await go.isEnabled()).toBe(false);
      expect(starts).toEqual([]);
      await captureOf(page, "windows-5-folder-found");

      await cards.nth(1).click();
      await captureOf(page, "windows-5-folder-picked");
      await go.click();
      await page.getByText("sample-key").waitFor();
      expect(starts).toEqual([["backup", "start", "G:\\My Drive"]]);
      expect(await skip.isVisible()).toBe(false);
      await go.click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
      expect(await go.isEnabled()).toBe(true);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Life stops answering on Start: nothing that needs it can be pressed, and all of it comes back by itself",
  async () => {
    if (!browser) {
      return;
    }
    const { life, page } = await openOverLife(browser, "", { started: false });
    try {
      const controls = ["#go", "[data-setup-report]"];
      await page.getByText("Sample PC").waitFor();
      expect(await pressableOf(page, false, controls)).toEqual([true, true]);
      life.down = true;
      expect(await pressableOf(page, true, controls)).toEqual([false, false]);
      await page.locator("#go").click({ force: true });
      expect(await page.locator("h2.q").innerText()).toBe("Welcome to Life");
      await captureOf(page, "windows-6-start-lost");
      const retry = page.locator("[data-retry-connection]");
      expect(await retry.isEnabled()).toBe(true);
      life.down = false;
      expect(await pressableOf(page, false, controls)).toEqual([true, true]);
      await page.locator("#go").click();
      await page.locator("h2.q", { hasText: "Is this you?" }).waitFor();
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Life stops answering while he types his name: the answer goes off and stays off, his words and focus stay",
  async () => {
    if (!browser) {
      return;
    }
    const { life, page } = await openOverLife(browser, "", { started: false });
    try {
      await page.getByText("Sample PC").waitFor();
      await page.locator("#go").click();
      const name = page.locator("#name");
      await name.fill("Sample");
      expect(await pressableOf(page, false, ["#go"])).toEqual([true]);
      life.down = true;
      expect(await pressableOf(page, true, ["#go"])).toEqual([false]);
      await name.pressSequentially(" Person");
      expect(await page.locator("#go").isEnabled()).toBe(false);
      await captureOf(page, "windows-6-you-lost");
      await name.focus();
      life.down = false;
      // Nothing is pressed and the field keeps his focus: the next good read alone brings the answer back.
      expect(await pressableOf(page, false, ["#go"])).toEqual([true]);
      expect(await name.inputValue()).toBe("Sample Person");
      expect(await page.evaluate(() => document.activeElement?.id ?? "")).toBe(
        "name"
      );
      await page.locator("#go").click();
      await name.waitFor({ state: "detached" });
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Life stops answering on the accounts page, whose own read hangs: seen, and back without a reload",
  async () => {
    if (!browser) {
      return;
    }
    const { hung, life, page } = await openOverLife(browser, "agents", {
      started: true,
    });
    try {
      const controls = ["[data-agent-sign-in]", "#go"];
      await page.locator("[data-agent-sign-in]").waitFor();
      expect(await pressableOf(page, false, controls)).toEqual([true, true]);
      life.down = true;
      expect(await pressableOf(page, true, controls)).toEqual([false, false]);
      await captureOf(page, "windows-6-accounts-lost");
      life.down = false;
      expect(await pressableOf(page, false, controls)).toEqual([true, true]);
    } finally {
      hung.resolve();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "WhatsApp's old link and imports are independent of Google and never hold Sources",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const actions: string[] = [];
    try {
      page.setDefaultTimeout(4000);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started: true } })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({ json: { sources: actions.length ? ["whatsapp"] : [] } })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      let importFileName: string | undefined;
      let importBody: string | null | undefined;
      await page.route("**/whatsapp/import", async (route) => {
        const req = route.request();
        actions.push("import");
        importFileName = req.headers()["x-file-name"];
        importBody = req.postData();
        await route.fulfill({ json: { imported: 1 } });
      });
      await page.goto(setupPageUrlOf(setup.url, "messaging"));
      await page.locator("#whatsapp-file").setInputFiles({
        name: "chat.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("example"),
      });
      await page.getByText(/Chat saved/).waitFor();
      expect(actions).toEqual(["import"]);
      expect(importFileName).toBe("chat.txt");
      expect(importBody).toBe("example");
    } finally {
      await page.close();
    }
  },
  15_000
);

test.skipIf(!browser)(
  "The web address checks a name as he types, offers others, tries again and keeps his cursor",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    let isReadable = false;
    let isRelayUp = true;
    let status: object = { name: "abcdef2345.hostedbyme.app" };
    let answer: object = { waiting: "the phone's proof" };
    const making = Promise.withResolvers<void>();
    const asked: string[][] = [];
    const answers: Record<string, object | undefined> = {
      bakery: { reason: "company", status: "blocked" },
      garden: { status: "taken", suggestions: ["garden-1", "my-garden"] },
    };
    try {
      page.setDefaultTimeout(8000);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { phonePaired: false, started: true } })
      );
      await page.route("**/settings", (route) => route.fulfill({ json: {} }));
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", async (route) => {
        const [command, op = "", name = ""] =
          runBodyOf(route.request().postDataJSON())?.args ?? [];
        if (command !== "web-address") {
          await route.fulfill({ body: "{}\nexit: 0" });
          return;
        }
        if (op === "status") {
          await route.fulfill({
            body: isReadable
              ? `${JSON.stringify(status)}\nexit: 0`
              : "error: no answer\nexit: 1",
          });
          return;
        }
        asked.push([op, name]);
        if (op === "check") {
          await route.fulfill({
            body: isRelayUp
              ? `${JSON.stringify(answers[name] ?? { status: "free" })}\nexit: 0`
              : "error: no answer\nexit: 1",
          });
          return;
        }
        await making.promise;
        await route.fulfill({ body: `${JSON.stringify(answer)}\nexit: 0` });
      });
      await page.goto(setupPageUrlOf(setup.url, "address"));
      const says = (words: string) => page.getByText(words).waitFor();
      const field = page.locator("#web-name");

      await says("Life couldn’t read the address.");
      await captureOf(page, "windows-p2-address-failed");
      // Life restarting for a moment: the page reads again by itself.
      isReadable = true;
      await says("Ready. Nothing to do.");
      await captureOf(page, "windows-p2-address-ready");

      await page.getByText("Pick my own").click();
      await says("3 to 30 letters, numbers or hyphens.");
      await page.keyboard.type("Gar den!");
      expect(await field.inputValue()).toBe("gar-den");
      await field.fill("");
      await page.keyboard.type("garden", { delay: 20 });
      await says("Someone has garden.");
      expect(asked).toEqual([["check", "garden"]]);
      expect(await page.locator("#go").isDisabled()).toBe(true);
      // The answer redrew the page under him: he types on.
      await page.keyboard.type("s");
      expect(await field.inputValue()).toBe("gardens");
      await says("gardens is free.");
      await field.fill("garden");
      await says("Someone has garden.");
      await captureOf(page, "windows-p2-address-taken");
      await field.fill("bakery");
      await says("Not allowed: it names another company.");
      await field.fill("-x");
      await says("Can’t start or end with a hyphen.");
      expect(asked.at(-1)).toEqual(["check", "bakery"]);

      isRelayUp = false;
      await field.fill("garden");
      await says("Couldn’t reach hostedbyme.app to check.");
      await captureOf(page, "windows-p2-address-unreachable");
      isRelayUp = true;
      await page.getByText("Try again").click();
      await page.getByRole("button", { name: "my-garden" }).click();
      await says("my-garden is free.");
      expect(await field.inputValue()).toBe("my-garden");
      await captureOf(page, "windows-p2-address-free");

      await page.locator("#go", { hasText: "Use this name" }).click();
      await says("Making it yours");
      expect(await page.locator("#go").isDisabled()).toBe(true);
      await captureOf(page, "windows-p2-address-making");
      making.resolve();
      await says("Waiting on your iPhone");
      expect(asked.at(-1)).toEqual(["pick", "my-garden"]);

      status = {
        address: "https://abcdef2345.hostedbyme.app",
        canChange: true,
        expires: new Date(Date.now() - 86_400_000).toISOString(),
      };
      answer = { refused: "too many requests" };
      await page.goto("about:blank");
      await page.goto(setupPageUrlOf(setup.url, "address"));
      await says("Certificate expired");
      await says("Pick my own");
      expect(await page.locator("[data-copy-text]").count()).toBe(0);
      await captureOf(page, "windows-address-expired");
      // Exercise the button while the address is stopped. Renewing first would
      // let the background read remove it just as the click is about to land.
      isReadable = false;
      await page.locator("[data-retry-web]").click();
      await says("Couldn’t check again");
      expect(await page.locator("[data-copy-text]").count()).toBe(0);
      status = {
        ...status,
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      isReadable = true;
      await says("Current address. Nothing to do.");
      await page.getByText("Pick my own").click();
      await page.keyboard.type("meadow");
      await says("meadow is free.");
      await page.locator("#go", { hasText: "Use this name" }).click();
      await says("Couldn’t claim that name: too many requests. Pick another.");
      expect(asked.at(-1)).toEqual(["change", "meadow"]);
    } finally {
      making.resolve();
      await page.close();
    }
  },
  40_000
);

test.skipIf(!browser)(
  "U2 Windows parity: provider marks, visible memory choices, Codex controls gate, persistent Skip, backup refresh, and AI accounts",
  async () => {
    if (!browser) {
      return;
    }
    // 1. Embedded provider SVG assets are served directly by setup-server.
    const origin = new URL(setup.url).origin;
    for (const name of ["claude", "openai", "deepseek"]) {
      const res = await fetch(`${origin}/marks/providers/${name}.svg`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("image/svg+xml");
      expect(await res.text()).toContain("<svg");
    }

    const page = await newSetupPage(browser);
    let folderAttempt = 0;
    let codexFail = true;
    let paired = false;
    const modelSelections: string[][] = [];
    const backupStarts: string[][] = [];
    const googleStarts: string[][] = [];
    const folderGate = Promise.withResolvers<void>();
    try {
      page.setDefaultTimeout(4000);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started: paired, phonePaired: paired } })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({ json: paired ? { sources: ["voice"] } : {} })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({
          json: [
            {
              group: "sources",
              icon: "google",
              id: "google",
              name: "Google",
              privacy: "Local tokens only.",
              requirements: [{ done: false, kind: "sign_in", with: "google" }],
              state: "off",
              value: { answer: "Mail and calendar", ask: "What's on today?" },
            },
          ],
        })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        if (
          args[0] === "sign-in" &&
          args[1] === "codex" &&
          args[2] === "model"
        ) {
          modelSelections.push(args);
          await route.fulfill({ body: "exit: 0" });
          return;
        }
        if (args[0] === "init" && args.includes("codex")) {
          await route.fulfill({
            body: codexFail ? "init failed\nexit: 1" : "ok\nexit: 0",
          });
          return;
        }
        if (
          args[0] === "sign-in" &&
          args[1] === "codex" &&
          args[2] === "models"
        ) {
          await route.fulfill({ body: codexModelsOutput });
          return;
        }
        if (args[0] === "connect-google") {
          googleStarts.push(args);
          await route.fulfill({ body: "exit: 0" });
          return;
        }
        if (args[0] === "backup" && args[1] === "start") {
          backupStarts.push(args);
          await route.fulfill({ body: "sample-key\nexit: 0" });
          return;
        }
        if (args[0] === "backup" && args[1] === "folders") {
          folderAttempt += 1;
          if (folderAttempt === 1) {
            await folderGate.promise;
            await route.fulfill({ body: "permission error\nexit: 1" });
            return;
          }
          const payload =
            folderAttempt === 2
              ? [{ name: "OneDrive", path: "C:\\Users\\demo\\OneDrive" }]
              : [];
          await route.fulfill({ body: `${JSON.stringify(payload)}\nexit: 0` });
          return;
        }
        await route.fulfill({ body: "{}\nexit: 0" });
      });

      // 2. AI step: opening step=ai before init routes through YouStep for identity confirmation, then AI renders standalone memory providers.
      await page.goto(setupPageUrlOf(setup.url, "ai"));
      await page.locator("h2.q", { hasText: "Is this you?" }).waitFor();
      await page.locator("#name").fill("Sample Person");
      await page.locator("#go", { hasText: "That’s me" }).click();
      await page.locator('[data-ai="claude"] .opt-mark').waitFor();
      await page.locator('[data-ai="codex"] .opt-mark').waitFor();
      const flash = page.locator('[data-ai="openrouter"]');
      expect(await flash.isVisible()).toBe(true);
      expect(await flash.textContent()).toContain(
        "Runs everything, no plan needed"
      );
      expect(await flash.textContent()).toContain(
        "What you send isn’t normally stored. Some models are marked “May keep a copy”"
      );
      await page.locator('[data-ai="codex"]').click();
      await page.locator('[data-agent-access="full"]').click();
      await page.locator("#go", { hasText: "Allow Full Access" }).click();
      await page.locator(".steps li.bad").waitFor();
      expect(await page.locator(".codex-advanced").count()).toBe(0);
      expect(await page.locator("[data-codex-update]").count()).toBe(0);

      codexFail = false;
      await page.locator('[data-retry="ai"]').click();
      await page.locator(".codex-advanced").waitFor();
      expect(
        await page.locator(".codex-advanced").getAttribute("open")
      ).toBeNull();

      await page.locator(".codex-advanced summary").click();
      const model = page.getByRole("button", {
        name: "gpt-6.3-astra · High list price",
        exact: true,
      });
      // Trying each model takes a while: only when he asks.
      expect(await model.count()).toBe(0);
      await page.locator("[data-codex-models]").click();
      await model.click();
      await page
        .locator('[data-codex-model="gpt-6.3-astra"][aria-pressed="true"]')
        .waitFor({ state: "attached" });
      expect(modelSelections).toEqual([
        ["sign-in", "codex", "model", "gpt-6.3-astra"],
      ]);

      // 3. Sources step: "Skip for now" stays visible even while Google is ticked and skips without running connect-google.
      await page.goto(setupPageUrlOf(setup.url, "sources"));
      await page.locator('[data-src="google"]').click();
      await page.locator("#email").waitFor();
      expect(await page.locator("#body").textContent()).toContain(
        "permission to send mail"
      );
      await page.locator("[data-skip-sources]").click();
      await page.locator("h2.q", { hasText: "Life is running" }).waitFor();
      expect(googleStarts).toEqual([]);

      // 4. Backup step: loading state -> failed error -> Check again finds OneDrive -> empty rescan clears stale selection so Skip does not run backup start.
      paired = true;
      await page.route("**/integrations", (route) =>
        route.fulfill({
          json: [
            {
              group: "sources",
              icon: "google",
              id: "google",
              name: "Google",
              privacy: "Local tokens only.",
              requirements: [],
              state: "working",
              value: { answer: "Mail and calendar", ask: "What's on today?" },
            },
          ],
        })
      );
      await page.goto(setupPageUrlOf(setup.url, "backup"));
      await page.getByText("Looking for cloud folders…").waitFor();
      folderGate.resolve();
      await page.getByText("Life couldn’t check your cloud folders.").waitFor();
      await page.locator("[data-refresh-folders]").click();
      await page.getByText("OneDrive", { exact: true }).waitFor();
      // Picked, then skipped and entered again in the same session: attempt 3 returns empty and drops the pick.
      await page.locator("[data-bk]").click();
      await page.locator("#go:enabled").waitFor();
      await page.locator("#skip").click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
      await page.locator('[data-open-step="backup"]').click();
      await page.locator("[data-refresh-folders]").waitFor();
      expect(await page.locator("#go").isVisible()).toBe(false);
      await page.locator("#skip").click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
      expect(backupStarts).toEqual([]);
    } finally {
      folderGate.resolve();
      await page.close();
    }
  },
  20_000
);

test.skipIf(!browser)(
  "AI accounts shows verified limit separately from sign-in and requires confirmation before saving or removing backup",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    let backup: { instanceId: string; model: string } | null = null;
    const writes: AgentAsk[] = [];
    try {
      page.setDefaultTimeout(4000);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started: true } })
      );
      await page.route("**/run", (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const reply = (data: unknown) =>
          route.fulfill({ body: `${JSON.stringify(data)}\nexit: 0` });
        if (body === undefined || body.args[0] !== "agent-service") {
          return reply({});
        }
        const ask = agentAskOf(body.input);
        if (ask?.op === "set-backup") {
          writes.push(ask);
          if (
            ask.confirmed === true &&
            ask.instanceId !== undefined &&
            ask.model !== undefined
          ) {
            backup = { instanceId: ask.instanceId, model: ask.model };
          }
        } else if (ask?.op === "clear-backup") {
          writes.push(ask);
          backup = null;
        }
        return reply([
          {
            account: "primary@example.test",
            backupModel:
              backup?.instanceId === "codex" ? backup.model : undefined,
            backupModels: [
              { id: "gpt-6.3-astra", isDefault: true, name: "GPT-6.3-Astra" },
            ],
            canAddAccount: false,
            canInstall: false,
            canRemove: false,
            canSignIn: false,
            canSignOut: true,
            canUpdate: false,
            enabled: true,
            instanceId: "codex",
            label: "Codex",
            limit: {
              kind: "session",
              resetsAt: "2026-12-22T01:30:00Z",
              windowDurationMins: 300,
            },
            ready: true,
            signedIn: true,
          },
          {
            account: "backup@example.test",
            backupModel:
              backup?.instanceId === "claudeAgent" ? backup.model : undefined,
            backupModels: [
              {
                id: "claude-opus-5-5",
                isDefault: true,
                name: "Claude Opus 5.5",
              },
              { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
            ],
            canAddAccount: false,
            canInstall: false,
            canRemove: false,
            canSignIn: false,
            canSignOut: true,
            canUpdate: false,
            enabled: true,
            instanceId: "claudeAgent",
            label: "Claude",
            ready: true,
            signedIn: true,
          },
        ]);
      });

      await page.goto(setupPageUrlOf(setup.url, "agents"));
      await page
        .getByText("Signed in as primary@example.test", { exact: true })
        .waitFor();
      await page.getByText(/Codex reached its 5-hour limit\. Resets/).waitFor();
      await page
        .getByRole("button", { name: "Choose backup", exact: true })
        .click();
      await page.getByRole("button", { name: "Claude", exact: true }).click();
      await page
        .getByRole("button", { name: "Claude Sonnet 5.5", exact: true })
        .click();
      expect(writes).toEqual([]);

      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page
        .getByText(
          "Use Claude · Claude Sonnet 5.5 as your backup agent account?"
        )
        .waitFor();
      await page.getByText(/conversation context/).waitFor();
      await page.getByText(/plan allowance or paid usage/).waitFor();
      expect(writes).toEqual([]);

      await page
        .getByRole("button", { name: "Save backup", exact: true })
        .click();
      await page
        .getByText("Claude · Claude Sonnet 5.5", { exact: true })
        .waitFor();
      expect(writes).toEqual([
        {
          confirmed: true,
          instanceId: "claudeAgent",
          model: "claude-sonnet-5-5",
          op: "set-backup",
        },
      ]);

      await page
        .getByRole("button", { name: "Remove backup", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Choose backup", exact: true })
        .waitFor();
      expect(writes).toHaveLength(2);
      expect(writes[1]).toEqual({ op: "clear-backup" });
    } finally {
      await page.close();
    }
  },
  15_000
);

test.skipIf(!browser)(
  "case-10-windows-ai-overview: Windows AI accounts page renders the shared AI accounts overview projection",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    try {
      page.setDefaultTimeout(4000);
      await page.route("**/app", (route) =>
        route.fulfill({
          json: {
            aiOverview: {
              agents: {
                configured: "Chosen by you",
                effective: "Claude · Claude Opus 5.5",
              },
              askLife: {
                configured: "Follows Agents run on",
                effective: "Codex · GPT-6.3-Astra",
                source: "inherited_agents",
                switch: {
                  reason: "Claude can't run on your computer right now.",
                  status: "failed",
                  target: "Claude",
                },
              },
              at: "2026-12-21T22:30:00Z",
              backup: "Claude · Claude Sonnet 5.5",
              memory: {
                isPausedReserve: true,
                provider: "Codex",
                status: "82% used, paused until tomorrow at 02:15",
              },
            },
            started: true,
          },
        })
      );
      await page.route("**/run", (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        if (body?.args[0] === "agent-service") {
          return route.fulfill({
            body: `${JSON.stringify([
              {
                canAddAccount: false,
                canInstall: false,
                canRemove: false,
                canSignIn: false,
                canSignOut: true,
                canUpdate: false,
                enabled: true,
                instanceId: "codex",
                label: "Codex",
                ready: true,
                signedIn: true,
              },
            ])}\nexit: 0`,
          });
        }
        return route.fulfill({ body: "{}\nexit: 0" });
      });

      await page.goto(setupPageUrlOf(setup.url, "agents"));
      await page.getByText("Ask Life now runs on", { exact: true }).waitFor();
      await page.getByText("Codex · GPT-6.3-Astra", { exact: true }).waitFor();
      await page.getByText("Follows Agents run on", { exact: true }).waitFor();
      await page
        .getByText(
          "Switch to Claude failed: Claude can't run on your computer right now.",
          { exact: true }
        )
        .waitFor();
      await page
        .getByText("82% used, paused until tomorrow at 02:15", { exact: true })
        .waitFor();
      await page
        .getByText("Claude · Claude Opus 5.5", { exact: true })
        .waitFor();
      await page
        .getByText("Claude · Claude Sonnet 5.5", { exact: true })
        .waitFor();
      expect(await page.locator("body").textContent()).toContain(
        "Ask Life now runs on"
      );
    } finally {
      await page.close();
    }
  },
  15_000
);

test.skipIf(!browser)(
  "Windows Welcome shows startup failures and waits for a late backup before identity",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const lookup = Promise.withResolvers<void>();
    const app = {
      started: false,
      phonePaired: false,
      startupRegistration: "failed",
    };
    try {
      page.setDefaultTimeout(4000);
      await page.route("**/app", (route) => route.fulfill({ json: app }));
      await page.route("**/settings", (route) => route.fulfill({ json: {} }));
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", async (route) => {
        const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
        if (args[0] === "move" && args[1] === "discover") {
          await lookup.promise;
          await route.fulfill({
            body: '[{"name":"OneDrive","folder":"backup","activeHost":null}]\nexit: 0',
          });
          return;
        }
        await route.fulfill({ body: '{"line":"Sample PC"}\nexit: 0' });
      });
      await page.goto(setup.url);
      await page
        .getByText("Couldn’t update startup.", { exact: false })
        .waitFor();
      expect(await page.getByText("Can save files").isVisible()).toBe(true);
      app.startupRegistration = "off";
      await page.getByText("Off", { exact: true }).waitFor();
      app.startupRegistration = "registered";
      await page.getByText("Registered", { exact: true }).waitFor();
      await page.locator("#go").click();
      await page
        .getByText("Looking for a Life backup…", { exact: false })
        .first()
        .waitFor();
      lookup.resolve();
      await page.getByText("Move your existing Life here").waitFor();
      expect(await page.locator("#name").count()).toBe(0);
      await page.locator("[data-move-start-fresh]").click();
      await page.locator("#name").waitFor();
    } finally {
      lookup.resolve();
      await page.close();
    }
  },
  15_000
);

test.skipIf(!browser)(
  "D3 Windows YouStep prefills trusted suggested name, folds optional email/phone, and forwards --never-sleep false to init",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const initCommands: string[][] = [];
    try {
      page.setDefaultTimeout(4000);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started: false, phonePaired: false } })
      );
      await page.route("**/settings", (route) => route.fulfill({ json: {} }));
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        if (args[0] === "computer") {
          await route.fulfill({
            body: `${JSON.stringify({
              capable: false,
              line: "PC · x64 · 16 GB · 120 GB free",
              localLanguages: [],
              suggestedName: "Sam Rivera",
            })}\nexit: 0`,
          });
          return;
        }
        if (args[0] === "init") {
          initCommands.push(args);
        }
        await route.fulfill({ body: "{}\nexit: 0" });
      });

      await page.goto(setup.url);
      await page.locator("#go", { hasText: "Start" }).click();
      await page.locator("h2.q", { hasText: "Is this you?" }).waitFor();
      expect(await page.locator("#name").inputValue()).toBe("Sam Rivera");
      // Optional email/phone start folded; power stays in Computer sleep.
      expect(await page.locator(".more-opts").getAttribute("open")).toBeNull();
      const bodyText = (await page.locator("body").textContent()) ?? "";
      expect(bodyText).not.toContain("Keep this PC always on");

      // Expand optional contact details, confirm invalid phone disables continuing, then clear it via button.
      await page.locator(".more-opts > summary").click();
      await page.locator("#phone").fill("0612345678");
      await page.locator("#phone-why").waitFor({ state: "visible" });
      expect(await page.locator("#go").isDisabled()).toBe(true);
      await page.locator("[data-clear-phone]").click();
      await page.locator("#go:enabled", { hasText: "That’s me" }).waitFor();
      expect(await page.locator("#go").isDisabled()).toBe(false);

      expect(await page.locator("#email").getAttribute("autocomplete")).toBe(
        "email"
      );
      await page.locator("#email").fill("sample@example.com");
      await page.locator("#go").click();
      await page.getByRole("button", { name: "Edit details" }).click();
      expect(await page.locator("#email").inputValue()).toBe(
        "sample@example.com"
      );
      expect(initCommands).toHaveLength(0);

      // Back and reload must both return to identity without a sleep decision.
      await page.locator("#go").click();
      await page.locator('[data-ai="claude"]').waitFor();
      await page.locator("#back").click();
      expect(await page.locator("[data-never-sleep]").count()).toBe(0);
      await page.locator("#go", { hasText: "That’s me" }).click();
      await page.locator('[data-ai="claude"]').waitFor();
      await page.reload();
      await page.locator("#name").waitFor();
      expect(await page.locator("[data-never-sleep]").count()).toBe(0);
      await page.locator("#go", { hasText: "That’s me" }).click();
      await page.locator('[data-ai="claude"]').waitFor();
      const drafts = page.locator("[data-draft-replies]");
      expect(await drafts.isChecked()).toBe(true);
      await drafts.uncheck();
      await page.locator("#go", { hasText: "Choose one" }).waitFor();
      expect(await page.locator("#go").isDisabled()).toBe(true);
      await page.locator('[data-agent-access="ask"]').click();
      await page.locator("#go", { hasText: "Ask me first" }).waitFor();
      expect(await page.locator("#go").isDisabled()).toBe(true);
      await page.locator('[data-ai="claude"]').click();
      expect(await page.locator("#go").isEnabled()).toBe(true);
      await page.locator("#go", { hasText: "Ask me first" }).click();
      await page.locator("#go", { hasText: "Continue" }).waitFor();
      expect(initCommands).toHaveLength(1);
      expect(initCommands[0]).toContain("--agent-access");
      expect(
        initCommands[0]?.[initCommands[0].indexOf("--agent-access") + 1]
      ).toBe("ask");
      expect(initCommands[0]).toContain("--never-sleep");
      expect(initCommands[0]).toContain("--draft-replies");
      expect(
        initCommands[0]?.[initCommands[0].indexOf("--draft-replies") + 1]
      ).toBe("false");
      expect(
        initCommands[0]?.[initCommands[0].indexOf("--never-sleep") + 1]
      ).toBe("false");
      // Verify fresh `#<key>&step=pair` before init (and when `/app` fails) hides Back so users cannot walk backward into AI without YouStep.
      for (const failApp of [false, true]) {
        const pairPage = await newSetupPage(browser);
        try {
          pairPage.setDefaultTimeout(4000);
          await pairPage.route("**/app", (route) =>
            failApp
              ? route.abort("failed")
              : route.fulfill({ json: { phonePaired: false, started: false } })
          );
          await pairPage.route("**/settings", (route) =>
            route.fulfill({ json: {} })
          );
          await pairPage.route("**/integrations", (route) =>
            route.fulfill({ json: [] })
          );
          await pairPage.route("**/run", (route) =>
            route.fulfill({ body: "{}\nexit: 0" })
          );
          await pairPage.goto(setupPageUrlOf(setup.url, "pair"));
          await pairPage.locator("h2.q", { hasText: "Pair an app" }).waitFor();
          expect(await pairPage.locator("#back").isHidden()).toBe(true);
          if (!failApp) {
            await pairPage
              .locator("#go", { hasText: "Set up Life…" })
              .waitFor();
          }
        } finally {
          await pairPage.close();
        }
      }
    } finally {
      await page.close();
    }
  },
  20_000
);

test.skipIf(!browser)(
  "D4 Windows AI capability proof: DeepSeek disclosure before init, independent readiness, blocked popup, and reload recovery",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const ranCommands: string[][] = [];
    let claudeAgentReady = false;
    let claudeMemory = "working";
    let holdClaudeSignIn = false;
    let releaseClaudeSignIn: (() => void) | undefined;
    const claudeSignInStarted = Promise.withResolvers<void>();
    try {
      page.setDefaultTimeout(4000);
      await page.addInitScript(() => {
        // Simulate browser popup blocker for window.open.
        window.open = () => null;
      });
      await page.route("**/app", (route) =>
        route.fulfill({
          json: {
            aiOverview: {
              agents: {
                configured: "From setup: Claude",
                effective: "Claude",
                ...(claudeAgentReady
                  ? {}
                  : {
                      status:
                        "Life couldn’t confirm this account is ready. Check it in AI accounts.",
                    }),
              },
              askLife: {
                configured: "From setup: Claude",
                effective: "Claude",
                source: "inherited_setup",
                ...(claudeAgentReady
                  ? {}
                  : {
                      status:
                        "Life couldn’t confirm this account is ready. Check it in AI accounts.",
                    }),
              },
              at: "2026-12-21T22:30:00Z",
              memory: { provider: "Claude" },
            },
            phonePaired: false,
            started: true,
          },
        })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({ json: { engine: "claude" } })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [{ id: "ai", state: claudeMemory }] })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        ranCommands.push(args);
        if (args[0] === "computer") {
          await route.fulfill({
            body: `${JSON.stringify({
              capable: false,
              line: "PC · x64 · 16 GB · 120 GB free",
              localLanguages: [],
            })}\nexit: 0`,
          });
          return;
        }
        if (
          args[0] === "sign-in" &&
          args[1] === "claude" &&
          args.length === 2 &&
          holdClaudeSignIn
        ) {
          claudeSignInStarted.resolve();
          await new Promise<void>((resolve) => {
            releaseClaudeSignIn = resolve;
          });
          await route.abort().catch(() => undefined);
          return;
        }
        if (args[0] === "agent-service" && args[1] === "providers") {
          const ask = agentAskOf(body?.input);
          if (ask?.op === "sign-in") {
            await route.fulfill({
              body: `${JSON.stringify({
                flowId: "f-blocked",
                phase: "waiting",
                url: "https://claude.ai/oauth/authorize",
              })}\nexit: 0`,
            });
            return;
          }
          if (ask?.op === "cancel-sign-in") {
            await route.fulfill({
              body: `${JSON.stringify({ phase: "cancelled" })}\nexit: 0`,
            });
            return;
          }
          await route.fulfill({
            body: `${JSON.stringify([
              {
                canAddAccount: false,
                canInstall: false,
                canRemove: false,
                canSignIn: !claudeAgentReady,
                canSignOut: claudeAgentReady,
                canUpdate: false,
                enabled: true,
                instanceId: "claudeAgent",
                label: "Claude",
                ready: claudeAgentReady,
                signedIn: claudeAgentReady,
              },
            ])}\nexit: 0`,
          });
          return;
        }
        await route.fulfill({ body: "reused\nexit: 0" });
      });

      // 1. Open AI step with memory ready and agent down: independent readiness tile shows both honestly.
      await page.goto(setupPageUrlOf(setup.url, "ai"));
      await stayOnAiStep(page);
      await page.locator("[data-ai-readiness]").waitFor();
      const readinessText =
        (await page.locator("[data-ai-readiness]").textContent()) ?? "";
      expect(readinessText).toContain("✓ Claude");
      expect(readinessText).toContain("Not ready");
      expect(readinessText).toContain("Sign in to Claude in AI accounts");

      // 2. DeepSeek discloses memory-only & costs BEFORE running ai/init or sign-in openrouter;
      //    inactive choices collapse and confirmation sits in the primary cream footer (#go).
      expect(await page.locator('[data-ai="openrouter"]').isVisible()).toBe(
        true
      );
      await page.locator('[data-ai="openrouter"]').click();
      await page.locator("[data-deepseek-disclosure]").waitFor();
      expect(
        await page
          .locator("#go", { hasText: "Continue with OpenRouter" })
          .count()
      ).toBe(1);
      expect(await page.locator('[data-ai="claude"]').count()).toBe(0);
      expect(
        ranCommands.some(
          (cmd) =>
            (cmd[0] === "ai" && cmd[1] === "openrouter") ||
            (cmd[0] === "sign-in" && cmd[1] === "openrouter")
        )
      ).toBe(false);
      await page.locator("[data-ai-cancel-confirm]").click();

      // 3. Open AI accounts inline -> blocked popup guidance -> Cancel -> Done returns cleanly to AI step.
      await page.locator("[data-ai-readiness] [data-accounts]").click();
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByText(/Your browser blocked the sign-in tab/).waitFor();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      claudeAgentReady = true;
      await page.locator("#go", { hasText: "Done" }).click();
      await page.locator("[data-ai-readiness]").waitFor();
      await page
        .locator("[data-ai-readiness]")
        .getByText("✓ Claude")
        .nth(1)
        .waitFor();

      // 4. Real reload during an active Claude sign-in surfaces provider-named interrupted notice and recovers on Try again.
      // Claude works, so its card does nothing; once it broke, a tap sets it up again.
      await page.locator('[data-ai="claude"]').click();
      expect(ranCommands.some((cmd) => cmd[0] === "ai")).toBe(false);
      claudeMemory = "broken";
      holdClaudeSignIn = true;
      await page.locator('[data-ai="claude"]', { hasText: "Set up" }).click();
      await claudeSignInStarted.promise;
      holdClaudeSignIn = false;
      claudeMemory = "working";
      await page.reload();
      releaseClaudeSignIn?.();
      await page.locator("[data-ai-interrupted]").waitFor();
      expect(
        await page.locator("[data-ai-interrupted]").textContent()
      ).toContain("Claude sign-in was interrupted when this page reloaded.");
      await page.locator("[data-resume-ai]").click();
      await page.locator("#go", { hasText: "Continue" }).waitFor();
      expect(await page.locator("[data-ai-interrupted]").count()).toBe(0);
      // Change account returns to the full provider list once no flow is running.
      await page.locator("[data-ai-change]").click();
      expect(await page.locator('[data-ai="openrouter"]').count()).toBe(1);
    } finally {
      releaseClaudeSignIn?.();
      await page.close();
    }
  },
  20_000
);

test.skipIf(!browser)(
  "D5 Windows pair-first closing state: Pair later shows Life is running, pairing confirms into You're connected with honest background web address and next action",
  async () => {
    if (!browser) {
      return;
    }
    const captureDir = process.env.LIFE_CAPTURE_D5_DIR;
    const page = await newSetupPage(browser, {
      viewport: { height: 760, width: 920 },
    });
    let paired = false;
    let certReady = false;
    let pairMints = 0;
    try {
      page.setDefaultTimeout(4000);
      await page.route("**/app", (route) =>
        route.fulfill({
          json: {
            aiOverview: {
              agents: { configured: "Claude", effective: "Claude" },
              askLife: {
                configured: "Claude",
                effective: "Claude",
                instanceId: "claudeAgent",
                source: "inherited_agents",
              },
              at: "2026-12-21T22:00:00Z",
              memory: { provider: "Claude" },
            },
            phonePaired: paired,
            started: true,
          },
        })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({
          json: { engine: "claude", sources: [] },
        })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({
          json: [{ group: "ai", id: "ai", name: "Claude", state: "working" }],
        })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        if (args[0] === "computer") {
          return await route.fulfill({
            body: `${JSON.stringify({ capable: false, line: "PC · x64 · 16 GB · 120 GB free" })}\nexit: 0`,
          });
        }
        if (args[0] === "pair") {
          pairMints += 1;
          return await route.fulfill({
            body: `life://pair?code=ABC12${pairMints}\nexit: 0`,
          });
        }
        if (args[0] === "agent-service") {
          return await route.fulfill({
            body: `${JSON.stringify([{ canAddAccount: false, canInstall: false, canRemove: false, canSignIn: false, canSignOut: true, canUpdate: false, enabled: true, instanceId: "claudeAgent", label: "Claude", ready: true, signedIn: true }])}\nexit: 0`,
          });
        }
        if (args[0] === "web-address" && args[1] === "status") {
          return await route.fulfill({
            body: `${JSON.stringify(
              certReady
                ? {
                    address: "https://k7p2m9x4qa.hostedbyme.app",
                    canChange: true,
                    expires: new Date(
                      Date.now() + 30 * 86_400_000
                    ).toISOString(),
                  }
                : {
                    address: "https://k7p2m9x4qa.hostedbyme.app",
                    expires: null,
                  }
            )}\nexit: 0`,
          });
        }
        await route.fulfill({ body: "{}\nexit: 0" });
      });

      await page.route("**/qr", (route) =>
        route.fulfill({
          body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
          contentType: "image/svg+xml",
        })
      );
      // 1. Pair step prepares one QR automatically on entry + immediate Pair later option.
      await page.goto(setupPageUrlOf(setup.url, "pair"));
      await page.locator("#qr svg").waitFor();
      await page.locator("[data-pair-later]").first().waitFor();
      if (captureDir !== undefined && captureDir !== "") {
        await page.waitForTimeout(750);
        await page.screenshot({
          fullPage: true,
          path: `${captureDir}/windows-pair-waiting.png`,
        });
      }

      // 2. Pair later -> Life is running (neutral, exposes AI, Connect apps, Backup and Pair directly, Show Life primary).
      await page.locator("[data-pair-later]").first().click();
      await page.locator("h2.q", { hasText: "Life is running" }).waitFor();
      expect(await page.locator("body").innerText()).not.toContain(
        "You’re connected"
      );
      await page.locator("#go", { hasText: "Show Life" }).waitFor();
      if (captureDir !== undefined && captureDir !== "") {
        await page.waitForTimeout(750);
        await page.screenshot({
          fullPage: true,
          path: `${captureDir}/windows-almost-ready.png`,
        });
      }

      // 3. Click Pair -> mints exactly ONE new code (never 2 competing codes) -> pairing confirms -> You're connected.
      expect(pairMints).toBe(1);
      await page.getByRole("button", { name: "Pair", exact: true }).click();
      await page.locator("h2.q", { hasText: "Now your phone" }).waitFor();
      await page.locator("#qr svg").waitFor();
      expect(pairMints).toBe(2);
      paired = true;
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor({
        timeout: 6000,
      });
      await page.getByText("Connect your sources").waitFor({ timeout: 4000 });
      const pendingText = await page.locator("body").innerText();
      expect(pendingText).toContain("✓ Claude");
      expect(pendingText).toContain("Setting up…");
      expect(pendingText).not.toContain("https://k7p2m9x4qa.hostedbyme.app");
      expect(pendingText).toContain("Connect your sources");
      expect(await page.locator("#qr").count()).toBe(0);
      if (captureDir !== undefined && captureDir !== "") {
        await page.waitForTimeout(750);
        await page.screenshot({
          fullPage: true,
          path: `${captureDir}/windows-connected.png`,
        });
      }

      // 4. Once certificate lands, live URL appears automatically on poll.
      certReady = true;
      await page
        .getByText("https://k7p2m9x4qa.hostedbyme.app", { exact: true })
        .waitFor({ timeout: 6000 });
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "D6 Windows progressive setup: verified backup check, Google disclosure, inline sources -> far flow, and deferred langs entry",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const captureDir = process.env.LIFE_CAPTURE_D6_DIR;
    let backupReady = false;
    let backupChecks = 0;
    let savedBackfillFrom = "";
    try {
      page.setDefaultTimeout(5000);
      await page.setViewportSize({ height: 820, width: 640 });
      await page.route("**/app", (route) =>
        route.fulfill({
          json: {
            owner: { name: "Sam Example" },
            phonePaired: true,
            started: true,
            transcriptionStatus: "needed",
          },
        })
      );
      // Settings already has a backup entry and "voice" source, simulating an incomplete restore/voice config.
      await page.route("**/settings", (route) =>
        route.fulfill({
          json: {
            backup: { repository: "C:\\Users\\demo\\OneDrive\\Life" },
            engine: "claude",
            sources: ["gmail", "voice"],
          },
        })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({
          json: [
            {
              group: "ai",
              howFarBack: {
                choices: [
                  { from: "2026-09-21", hours: 2, label: "The last 3 months" },
                  {
                    from: "2025-12-21",
                    hours: 6,
                    label: "The last year",
                    pick: true,
                  },
                  { from: "2022-01-01", hours: 18, label: "Everything" },
                ],
                picked: savedBackfillFrom || undefined,
              },
              icon: "ai",
              id: "ai",
              name: "Claude",
              privacy: "Your own account.",
              requirements: [],
              state: "working",
            },
            {
              group: "sources",
              holds: "1,240 emails",
              icon: "google",
              id: "google",
              name: "Google",
              privacy: "Reads Gmail and Calendar on this PC.",
              requirements: [],
              state: "working",
              value: { answer: "Mail and calendar", ask: "What's on today?" },
            },
          ],
        })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        if (args[0] === "computer") {
          await route.fulfill({
            body: `${JSON.stringify({
              capable: false,
              line: "16 GB · 210 GB free",
              localLanguages: [
                "English",
                "French",
                "German",
                "Spanish",
                "Italian",
                "Portuguese",
              ],
              speech: { model: undefined },
            })}\nexit: 0`,
          });
          return;
        }
        if (args[0] === "backup" && args[1] === "check") {
          backupChecks += 1;
          await route.fulfill({
            body: `${JSON.stringify({ ready: backupReady })}\nexit: 0`,
          });
          return;
        }
        if (args[0] === "backup" && args[1] === "folders") {
          await route.fulfill({
            body: `${JSON.stringify([
              { name: "OneDrive", path: "C:\\Users\\demo\\OneDrive" },
            ])}\nexit: 0`,
          });
          return;
        }
        if (args[0] === "agent-service" && args[1] === "providers") {
          await route.fulfill({
            body: `${JSON.stringify([
              {
                canAddAccount: false,
                canInstall: false,
                canSignIn: false,
                canSignOut: true,
                canUpdate: false,
                enabled: true,
                instanceId: "claudeAgent",
                label: "Claude",
                ready: true,
                signedIn: true,
              },
            ])}\nexit: 0`,
          });
          return;
        }
        if (args[0] === "voice" && args[1] === "status") {
          await route.fulfill({
            body: `${JSON.stringify({ openRouterKey: false })}\nexit: 0`,
          });
          return;
        }
        if (args[0] === "web-address" && args[1] === "status") {
          await route.fulfill({
            body: `${JSON.stringify({
              address: "https://k7p2m9x4qa.hostedbyme.app",
              canChange: true,
              expires: new Date(Date.now() + 30 * 86_400_000).toISOString(),
            })}\nexit: 0`,
          });
          return;
        }
        if (
          args[0] === "settings" &&
          args[1] === "set" &&
          args[2] === "backfillFrom"
        ) {
          const parsed: unknown = JSON.parse(args[3] ?? '""');
          if (typeof parsed === "string") {
            savedBackfillFrom = parsed;
          }
          await route.fulfill({ body: "exit: 0" });
          return;
        }
        await route.fulfill({ body: "{}\nexit: 0" });
      });

      // 1. Tray landing screen (`You're connected`) checks `backup check` (never trusting settings.backup alone),
      // surfaces `Turn on encrypted backup` (never nagging about voice transcription without a paired pendant),
      // and keeps persistent Sources and Voice & languages chips under More settings without bypassing discovery via direct URLs.
      await page.goto(setup.url);
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
      expect(backupChecks).toBeGreaterThan(0);
      await page.getByText("Turn on encrypted backup").waitFor();
      await page.getByText("More settings", { exact: true }).click();
      await page
        .locator('[data-open-step="sources"]', { hasText: "Sources" })
        .waitFor();
      await page
        .locator('[data-open-step="langs"]', { hasText: "Voice & languages" })
        .waitFor();
      if (captureDir !== undefined && captureDir !== "") {
        await page.waitForTimeout(750);
        await page.screenshot({
          fullPage: true,
          path: `${captureDir}/windows-connected-d6.png`,
        });
      }

      // 2. Open deferred `langs` directly from the tray landing screen, then skip back to `You're connected`.
      await page.locator('[data-open-step="langs"]').first().click();
      await page
        .locator("h2.q", { hasText: "Which languages are spoken around you?" })
        .waitFor();
      if (captureDir !== undefined && captureDir !== "") {
        await page.waitForTimeout(750);
        await page.screenshot({
          fullPage: true,
          path: `${captureDir}/windows-langs.png`,
        });
      }
      await page.locator("[data-skip]").click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();

      // 3. Open deferred `sources` via More settings on `You're connected` (even though Google is already working):
      // shows Google unverified/Workspace disclosure, chains inline into Messaging and `far`, Back returns through them to `sources`, saving `far` returns to `You're connected`.
      await page.getByText("More settings", { exact: true }).click();
      await page
        .locator('[data-open-step="sources"]', { hasText: "Sources" })
        .click();
      await page
        .locator("h2.q", { hasText: "What should Life read?" })
        .waitFor();
      expect(await page.locator("#body").textContent()).toContain(
        "permission to send mail"
      );
      expect(await page.locator("#body").textContent()).toContain(
        "Google Workspace"
      );
      if (captureDir !== undefined && captureDir !== "") {
        await page.waitForTimeout(750);
        await page.screenshot({
          fullPage: true,
          path: `${captureDir}/windows-sources-google.png`,
        });
      }
      await page.locator("#go", { hasText: "Continue" }).click();
      await passMessaging(page);
      await page
        .locator("h2.q", { hasText: "How far back should Life read?" })
        .waitFor();
      if (captureDir !== undefined && captureDir !== "") {
        await page.waitForTimeout(750);
        await page.screenshot({
          fullPage: true,
          path: `${captureDir}/windows-far.png`,
        });
      }
      // Back from inline `far` returns cleanly through Messaging to `sources`.
      await page.locator("#back").click();
      await page.locator("h2.q", { hasText: "Any messaging apps?" }).waitFor();
      await page.locator("#back").click();
      await page
        .locator("h2.q", { hasText: "What should Life read?" })
        .waitFor();
      await page.locator("#go", { hasText: "Continue" }).click();
      await passMessaging(page);
      await page
        .locator("h2.q", { hasText: "How far back should Life read?" })
        .waitFor();
      // A real choice keeps its radio.
      expect(await page.locator('[data-far][role="radio"]').count()).toBe(3);
      await page.locator("#go", { hasText: "Read the last year" }).click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
      expect(savedBackfillFrom).toBe("2025-12-21");

      // 4. Open deferred `backup` via the featured next action on `You're connected`:
      // the copy Life already keeps, and that it can't be opened now; verified backupCheck=true removes backup action.
      await page
        .locator('[data-open-step="backup"]', { hasText: "Set up backup" })
        .click();
      await page
        .locator("h2.q", { hasText: "Life already keeps a copy" })
        .waitFor();
      await page
        .getByText(
          "Life can’t open it right now. Check that C:\\Users\\demo\\OneDrive\\Life is still there."
        )
        .waitFor();
      if (captureDir !== undefined && captureDir !== "") {
        await page.waitForTimeout(750);
        await page.screenshot({
          fullPage: true,
          path: `${captureDir}/windows-backup.png`,
        });
      }
      backupReady = true;
      await page.locator("#go", { hasText: "Continue" }).click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "WP3 Windows auto-QR after origin repair, QR-only reload without reminting, and Check again",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    let origin = "";
    let pairCalls = 0;
    let qrCalls = 0;
    let failFirstQr = true;
    try {
      page.setDefaultTimeout(5000);
      await page.route("**/app", (route) =>
        route.fulfill({
          json: {
            phonePairProblem:
              origin === "" ? "Set a reachable https:// address first." : null,
            phonePaired: false,
            started: true,
          },
        })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({
          json: {
            connector: origin === "" ? {} : { origin },
            engine: "claude",
            sources: [],
          },
        })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/qr*", (route) => {
        qrCalls += 1;
        if (failFirstQr) {
          failFirstQr = false;
          return route.fulfill({ status: 500, body: "boom" });
        }
        return route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
        });
      });
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        if (args[0] === "computer") {
          await route.fulfill({
            body: `${JSON.stringify({ capable: true, line: "16 GB · 200 GB free" })}\nexit: 0`,
          });
          return;
        }
        if (
          args[0] === "settings" &&
          args[1] === "set" &&
          args[2] === "connector.origin"
        ) {
          origin = "https://life.example.test";
          await route.fulfill({ body: "exit: 0" });
          return;
        }
        if (args[0] === "pair" && args[1] === "--link") {
          pairCalls += 1;
          await route.fulfill({
            body: "life://pair?code=AUTO99\nexit: 0",
          });
          return;
        }
        await route.fulfill({ body: "{}\nexit: 0" });
      });

      // 1. Missing HTTPS origin blocks auto-QR until saved.
      await page.goto(setupPageUrlOf(setup.url, "pair"));
      await page.locator("#origin").waitFor();
      expect(pairCalls).toBe(0);
      await page.locator("#origin").fill("https://life.example.test");
      await page.locator("[data-save-origin]").click();

      // 2. Saving origin automatically mints one pairing code; first /qr failure shows Reload QR while keeping code valid.
      await page.locator("[data-reload-qr]").waitFor();
      expect(pairCalls).toBe(1);
      expect(await page.locator(".code").innerText()).toContain("AUTO99");

      // 3. Reload QR fetches /qr again WITHOUT reminting pair --link.
      await page.locator("[data-reload-qr]").click();
      await page.locator("#qr svg").waitFor();
      expect(pairCalls).toBe(1);
      expect(qrCalls).toBe(2);

      // 4. Check again refreshes pairing honestly without minting a second code.
      await page.locator("[data-check-pair]").click();
      await page.getByText(/hasn’t confirmed pairing yet/).waitFor();
      expect(pairCalls).toBe(1);
    } finally {
      await page.close();
    }
  },
  20_000
);

test.skipIf(!browser)(
  "WP3 R2 Windows failed reporting opt-out retries with false and failed QR renewal clears stale code",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const reportWrites: string[] = [];
    const save = Promise.withResolvers<void>();
    let failFirstReport = true;
    let pairAttempts = 0;
    try {
      page.setDefaultTimeout(5000);
      await page.route("**/app", (route) =>
        route.fulfill({
          json: { phonePaired: false, started: true },
        })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({
          json: {
            engine: "claude",
            reporting: { setup: true },
            sources: [],
          },
        })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        const args = body?.args ?? [];
        if (args[0] === "computer") {
          await route.fulfill({
            body: `${JSON.stringify({ capable: true, line: "16 GB · 200 GB free" })}\nexit: 0`,
          });
          return;
        }
        if (
          args[0] === "settings" &&
          args[1] === "set" &&
          args[2] === "reporting.setup"
        ) {
          reportWrites.push(args[3] ?? "");
          if (failFirstReport) {
            failFirstReport = false;
            await save.promise;
            await route.fulfill({ body: "error: disk busy\nexit: 1" });
            return;
          }
          await route.fulfill({ body: "exit: 0" });
          return;
        }
        if (args[0] === "pair" && args[1] === "--link") {
          pairAttempts += 1;
          if (pairAttempts === 1) {
            await route.fulfill({ body: "life://pair?code=FIRST1\nexit: 0" });
            return;
          }
          await route.fulfill({ body: "error: relay down\nexit: 1" });
          return;
        }
        await route.fulfill({ body: "{}\nexit: 0" });
      });

      // 1. Unchecking setup reporting fails -> checkbox stays unchecked and Try again retries with "false".
      await page.goto(setupPageUrlOf(setup.url, "computer"));
      const box = page.locator("[data-setup-report]");
      await box.waitFor();
      expect(await box.getAttribute("role")).toBe("switch");
      await page.locator("[data-setup-report]:checked").waitFor();
      expect(await box.isChecked()).toBe(true);
      await box.uncheck();
      expect(await box.isDisabled()).toBe(true);
      expect(await page.locator("#go").isDisabled()).toBe(false);
      save.resolve();
      await page.locator("[data-retry-report]").waitFor();
      expect(reportWrites).toEqual(["false"]);
      expect(await box.isChecked()).toBe(false);
      await page.locator("[data-retry-report]").click();
      await page.locator("[data-retry-report]").waitFor({ state: "detached" });
      expect(reportWrites).toEqual(["false", "false"]);

      await page.route("**/qr", (route) =>
        route.fulfill({
          body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
          contentType: "image/svg+xml",
        })
      );
      // 2. Navigating to Pair mints FIRST1; clicking New code when renewal fails clears FIRST1 and shows Try again.
      await page.goto(setupPageUrlOf(setup.url, "pair"));
      await page.locator("#qr svg").waitFor();
      expect(await page.locator(".code").innerText()).toContain("FIRST1");
      await page.evaluate(() => {
        const late = document.querySelector(".tile.late");
        if (late instanceof HTMLElement) {
          late.hidden = false;
        }
      });
      await page.locator(".tile.late [data-code]").click();
      await page.getByText("Could not create a pairing code.").waitFor();
      expect(await page.locator("#qr").count()).toBe(0);
      expect(await page.locator(".code").count()).toBe(0);
      await page
        .getByRole("button", { name: "Try again", exact: true })
        .waitFor();
    } finally {
      await page.close();
    }
  },
  20_000
);

/** `step` over a helper whose `/app`, `/settings` and `/integrations` read `state` at each poll, and whose commands
 * `run` answers (nothing: an empty success). */
const openOver = async (
  browserNow: Browser,
  step: string,
  state: { app: object; integrations?: object[]; settings?: object },
  run: (args: string[], route: Route) => Promise<string | undefined>,
  limitMs?: number
) => {
  const page = await newSetupPage(browserNow);
  page.setDefaultTimeout(8000);
  if (limitMs !== undefined) {
    // The page's two minutes, cut short.
    await page.addInitScript((ms) => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (asked) => timeout(asked === 120_000 ? ms : asked);
    }, limitMs);
  }
  await page.route("**/app", (route) => route.fulfill({ json: state.app }));
  await page.route("**/settings", (route) =>
    route.fulfill({ json: state.settings ?? {} })
  );
  await page.route("**/integrations", (route) =>
    route.fulfill({ json: state.integrations ?? [] })
  );
  await page.route("**/run", async (route) => {
    const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
    const body = await run(args, route);
    await route.fulfill({ body: body ?? "{}\nexit: 0" }).catch(() => {
      // The page stopped waiting, or closed.
    });
  });
  await page.goto(setupPageUrlOf(setup.url, step));
  return page;
};
const DRIVE = { name: "Google Drive", path: "G:\\My Drive" };

test.skipIf(!browser)(
  "Backup finds a cloud folder that shows up later, and Stop waiting lets him go on",
  async () => {
    if (!browser) {
      return;
    }
    const folders: object[] = [];
    const making = Promise.withResolvers<undefined>();
    const page = await openOver(
      browser,
      "backup",
      { app: { phonePaired: true, started: true } },
      (args) => {
        if (args[1] === "folders") {
          return Promise.resolve(`${JSON.stringify(folders)}\nexit: 0`);
        }
        return args[1] === "start"
          ? making.promise
          : Promise.resolve(undefined);
      }
    );
    try {
      await page.getByText("Life checks again automatically.").waitFor();
      await captureOf(page, "windows-p2-backup-none");
      folders.push(DRIVE);
      const card = page.locator('[data-bk][role="radio"]');
      await card.click();
      await page.locator("#go:enabled").click();
      await page.getByText("Creating encrypted backup…").waitFor();
      expect(await page.locator(".opts").getAttribute("inert")).toBe("");
      await captureOf(page, "windows-p2-backup-making");
      await page.getByRole("button", { name: "Stop waiting" }).click();
      await page
        .getByText("Backup setup continues in the background")
        .waitFor();
      expect(await page.locator("#skip").isEnabled()).toBe(true);
    } finally {
      making.resolve(undefined);
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "How far back is checked again on his ask, and its ranges can't change while one is saved",
  async () => {
    if (!browser) {
      return;
    }
    const ai: Record<string, unknown> = {
      group: "ai",
      id: "ai",
      name: "Claude",
      state: "working",
    };
    const state = {
      app: { phonePaired: true, started: true },
      integrations: [
        ai,
        { group: "sources", id: "google", name: "Google", state: "working" },
      ],
      settings: { sources: ["google"] },
    };
    const saving = Promise.withResolvers<undefined>();
    const page = await openOver(browser, "sources", state, (args) =>
      args[2] === "backfillFrom" ? saving.promise : Promise.resolve(undefined)
    );
    try {
      // Without this, Retry can still be rising in while a poll redraws the step.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.locator("#go:enabled", { hasText: "Continue" }).click();
      await passMessaging(page);
      const again = page.getByRole("button", { name: "Retry", exact: true });
      await again.waitFor();
      await captureOf(page, "windows-p2-far-reading");
      const recheck = page.waitForRequest((req) =>
        req.url().includes("/integrations")
      );
      await again.click();
      await recheck;
      ai.howFarBack = {
        choices: ["2026-12-01", "2026-06-01", "2025-01-01"].map((from, i) => ({
          from,
          hours: 6 * (i + 1),
          label: `Sample range ${i + 1}`,
          pick: i === 0,
        })),
      };
      await page.getByText("Sample range 2").click();
      await page.locator("#go:enabled").click();
      await page.locator(".opts[inert]").waitFor();
      expect(await page.locator("#go").isDisabled()).toBe(true);
      await captureOf(page, "windows-p2-far-saving");
    } finally {
      saving.resolve(undefined);
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "The recovery key comes back after a reload, until he says he saved it",
  async () => {
    if (!browser) {
      return;
    }
    const state = {
      app: { backupKeyUnsaved: true, phonePaired: true, started: true },
      settings: { backup: { repository: DRIVE.path } },
    };
    let isRefused = true;
    const page = await openOver(browser, "backup", state, (args) => {
      if (args[1] === "unsaved-key") {
        return Promise.resolve("sample-recovery-key\nexit: 0");
      }
      if (args[1] === "key-saved") {
        if (isRefused) {
          return Promise.resolve("error: disk full\nexit: 1");
        }
        state.app.backupKeyUnsaved = false;
      }
      return Promise.resolve(undefined);
    });
    try {
      const key = page.getByText("sample-recovery-key");
      await key.waitFor();
      await page.reload();
      await key.waitFor();
      expect(await page.locator("#back").isVisible()).toBe(false);
      expect(await page.locator("#skip").isVisible()).toBe(false);
      await captureOf(page, "win-p1-backup-key");

      const saved = page.locator("#go:enabled", { hasText: "I saved it" });
      await saved.click();
      await page.getByText("Life couldn't save that. Try again.").waitFor();
      expect(await key.isVisible()).toBe(true);
      isRefused = false;
      await saved.click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();

      await page.goto("about:blank");
      await page.goto(setupPageUrlOf(setup.url, "backup"));
      await page.getByText("Life already keeps a copy").waitFor();
      expect(await key.count()).toBe(0);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A recovery key that can't be read says so, lets him leave it for later, and shows once it can",
  async () => {
    if (!browser) {
      return;
    }
    let isReadable = false;
    let reads = 0;
    const page = await openOver(
      browser,
      "backup",
      {
        app: { backupKeyUnsaved: true, phonePaired: true, started: true },
        settings: { backup: { repository: DRIVE.path } },
      },
      (args) => {
        if (args[1] !== "unsaved-key") {
          return Promise.resolve(undefined);
        }
        reads += 1;
        return Promise.resolve(
          isReadable ? "sample-recovery-key\nexit: 0" : "exit: 1"
        );
      }
    );
    try {
      await page
        .getByText("Life couldn’t show your recovery key. Trying again…")
        .waitFor();
      expect(await page.getByText("Life already keeps a copy").count()).toBe(0);
      expect(await page.locator("#go").isVisible()).toBe(false);
      await captureOf(page, "windows-backup-key-unread");

      await page.getByRole("button", { name: "Skip for now" }).click();
      const closing = page.locator("h2.q", { hasText: "You’re connected" });
      await closing.waitFor();
      // Still asked for behind the closing screen, which stays until there is a key to show.
      const before = reads;
      await until(() => reads >= before + 2);
      expect(await closing.isVisible()).toBe(true);
      isReadable = true;
      await page.getByText("sample-recovery-key").waitFor();
      await page.locator("#go:enabled", { hasText: "I saved it" }).waitFor();
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A backup that hangs lets him go on, and its key still shows when it lands late",
  async () => {
    if (!browser) {
      return;
    }
    const state: Parameters<typeof openOver>[2] & { settings: object } = {
      app: { phonePaired: true, started: true },
      settings: {},
    };
    const page = await openOver(
      browser,
      "backup",
      state,
      async (args) => {
        if (args[1] === "folders") {
          return `${JSON.stringify([DRIVE])}\nexit: 0`;
        }
        if (args[1] === "start") {
          await Bun.sleep(3000);
        }
        return args[1] === "unsaved-key"
          ? "late-recovery-key\nexit: 0"
          : undefined;
      },
      800
    );
    try {
      await page.locator('[data-bk][role="radio"]').click();
      await page.locator("#go:enabled").click();
      await page.getByText("Stopped waiting.").waitFor();
      const skip = page.getByRole("button", { name: "Skip for now" });
      expect(await skip.isEnabled()).toBe(true);
      await captureOf(page, "win-p1-backup-stopped-waiting");
      await skip.click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();

      state.app = { ...state.app, backupKeyUnsaved: true };
      state.settings = { backup: { repository: DRIVE.path } };
      await page.getByText("late-recovery-key").waitFor();
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Backup opened again says a copy is kept, and starts nothing",
  async () => {
    if (!browser) {
      return;
    }
    const ran: string[][] = [];
    const page = await openOver(
      browser,
      "backup",
      {
        app: { phonePaired: true, started: true },
        settings: { backup: { repository: DRIVE.path } },
      },
      (args) => {
        ran.push(args);
        return Promise.resolve(
          args[1] === "check" ? '{"ready":true}\nexit: 0' : undefined
        );
      }
    );
    try {
      await page.getByText("Life already keeps a copy").waitFor();
      expect(await page.locator("#back").isVisible()).toBe(false);
      expect(await page.locator("#skip").isVisible()).toBe(false);
      await captureOf(page, "win-p1-backup-again");
      await page.locator("#go:enabled", { hasText: "Continue" }).click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
      expect(ran.some((args) => args[1] === "start")).toBe(false);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Languages opened again starts from the saved ones, and a save that hangs says so",
  async () => {
    if (!browser) {
      return;
    }
    const page = await openOver(
      browser,
      "langs",
      {
        app: {
          owner: { languages: ["French", "German"] },
          phonePaired: true,
          started: true,
        },
      },
      async (args) => {
        if (args[0] === "computer") {
          return '{"localLanguages":["English","French"],"speech":{"model":"ultra"}}\nexit: 0';
        }
        if (args[0] === "setup-languages") {
          await Bun.sleep(3000);
        }
        return undefined;
      },
      800
    );
    try {
      await page.locator('[data-lang="French"][aria-pressed="true"]').waitFor();
      expect(
        await page
          .locator('[data-lang][aria-pressed="true"]')
          .evaluateAll((pills) => pills.map((pill) => pill.textContent))
      ).toEqual(["French", "German"]);
      expect(await page.locator("#back").isVisible()).toBe(false);
      await captureOf(page, "win-p1-languages-again");
      await page.locator("#go:enabled").click();
      await page.getByText("Life took too long to save that.").waitFor();
      expect(await page.locator("#go").isEnabled()).toBe(true);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A broken source says why, and one still connecting can be unticked: neither holds Sources",
  async () => {
    if (!browser) {
      return;
    }
    const git = {
      group: "sources",
      id: "source:git",
      name: "Git",
      state: "broken",
      why: "Life can’t find Git on this PC.",
    };
    const notes = {
      group: "sources",
      id: "source:notes",
      name: "Notes",
      state: "connecting",
    };
    const writes: string[] = [];
    const page = await openOver(
      browser,
      "sources",
      {
        app: { phonePaired: true, started: true },
        integrations: [git, notes],
        settings: { sources: ["git", "notes"] },
      },
      (args) => {
        if (args[0] === "settings" && args[2] === "sources") {
          writes.push(args[3] ?? "");
          notes.state = "off";
        }
        return Promise.resolve(undefined);
      }
    );
    try {
      await page.getByText("Life can’t find Git on this PC.").waitFor();
      await page
        .locator("#go:enabled", { hasText: "Continue, finish 2 later" })
        .waitFor();
      await captureOf(page, "win-p1-source-broken");
      await page.locator('[data-src="source:notes"]').click();
      await page
        .locator('[data-src="source:notes"][aria-checked="false"]')
        .waitFor();
      expect(writes).toEqual(['["git"]']);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "An old AI failure goes once memory works, and Cancel during a save starts no sign-in",
  async () => {
    if (!browser) {
      return;
    }
    const ai = { id: "ai", state: "off" };
    const saved = Promise.withResolvers<void>();
    const ran: string[] = [];
    const page = await openOver(
      browser,
      "ai",
      { app: { started: true }, integrations: [ai] },
      async (args) => {
        ran.push(args.join(" "));
        if (args[0] === "ai") {
          await saved.promise;
        }
        return args[0] === "sign-in" ? "error: sample\nexit: 1" : undefined;
      }
    );
    try {
      await stayOnAiStep(page);
      await page.locator('[data-ai="claude"]').click();
      await page.locator('[data-cancel="ai"]').click();
      expect(await page.locator('[data-cancel="ai"]').count()).toBe(0);
      saved.resolve();
      await page
        .getByText("Cancelled. Try again, or press Change account.")
        .waitFor();
      expect(ran.some((line) => line.startsWith("sign-in"))).toBe(false);
      expect(await page.locator("[data-ai-change]").innerText()).toBe(
        "Change account"
      );
      await captureOf(page, "win-p1-ai-cancelled");

      ai.state = "working";
      await page.locator(".steps li.bad").waitFor({ state: "detached" });
      expect(await page.getByText("Cancelled.").count()).toBe(0);
      expect(await page.locator("#go").textContent()).toBe("Continue");
      await captureOf(page, "win-p1-ai-recovered");
    } finally {
      saved.resolve();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A working AI stays until the new one is signed in: a cancel or a closed page halfway saves nothing",
  async () => {
    if (!browser) {
      return;
    }
    const settings = { engine: "claude" };
    const asked: string[] = [];
    let held = Promise.withResolvers<void>();
    const openChange = async () => {
      const page = await openOver(
        browser,
        "ai",
        {
          app: { started: true },
          integrations: [{ id: "ai", state: "working" }],
          settings,
        },
        async (args) => {
          if (args[0] === "ai") {
            settings.engine = args[1] ?? "";
          }
          if (args.join(" ") === "sign-in codex") {
            asked.push(args.join(" "));
            await held.promise;
          }
          return undefined;
        }
      );
      await stayOnAiStep(page);
      await page.locator('[data-ai="claude"]', { hasText: "In use" }).waitFor();
      await page.locator('[data-ai="codex"]').click();
      return page;
    };

    // Cancelled while his browser waits, even if the sign-in ends well just after.
    const cancelled = await openChange();
    try {
      await until(() => asked.length === 1);
      await cancelled.locator('[data-cancel="ai"]').click();
      held.resolve();
      await cancelled.getByText("Cancelled.").first().waitFor();
      await cancelled
        .locator("[data-ai-readiness]", { hasText: "✓ Claude" })
        .waitFor();
      expect(settings.engine).toBe("claude");
      await captureOf(cancelled, "windows-ai-change-cancelled");
    } finally {
      held.resolve();
      await cancelled.close();
    }

    // Closed halfway, then opened again: Claude is still the one in use.
    held = Promise.withResolvers<void>();
    const closed = await openChange();
    await until(() => asked.length === 2);
    await closed.close();
    held.resolve();
    // The new page's own sign-in waits, so only the closed page could have saved.
    held = Promise.withResolvers<void>();
    const again = await openChange();
    try {
      await until(() => asked.length === 3);
      expect(settings.engine).toBe("claude");
      // Signed in, it is saved.
      held.resolve();
      await until(() => settings.engine === "codex");
    } finally {
      held.resolve();
      await again.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A change to DeepSeek waits for his credits before it is saved, and needs its own first word",
  async () => {
    if (!browser) {
      return;
    }
    const settings = { engine: "claude" };
    const ai: { id: string; requirements: object[]; state: string } = {
      id: "ai",
      requirements: [],
      state: "working",
    };
    const credits = Promise.withResolvers<void>();
    const ran: string[] = [];
    const page = await openOver(
      browser,
      "ai",
      { app: { started: true }, integrations: [ai], settings },
      async (args) => {
        if (args[0] === "sign-in" || args[0] === "ai") {
          ran.push(args.join(" "));
        }
        if (args[2] === "credits") {
          await credits.promise;
        }
        if (args[0] === "ai") {
          settings.engine = args[1] ?? "";
          // Saved, but not read again yet: "working" is still the word of the AI before it, which has no credits.
        }
        return undefined;
      }
    );
    try {
      await stayOnAiStep(page);
      // OpenRouter's own payment page stays closed.
      await page.evaluate(() => {
        window.open = () => null;
      });
      await page.locator('[data-ai="openrouter"]').click();
      await page
        .locator("#go", { hasText: "Continue with OpenRouter" })
        .click();
      await until(() => ran.length === 2);
      expect(settings.engine).toBe("claude");
      credits.resolve();
      await until(() => settings.engine === "openrouter");
      await integrationReads(page, 3);
      await page.getByText("Asking…").waitFor();
      expect(await page.locator("#go").isVisible()).toBe(false);
      ai.requirements = [{ done: true, kind: "credits" }];
      await page.locator("#go", { hasText: "Continue" }).waitFor();
      expect(ran).toEqual([
        "sign-in openrouter",
        "sign-in openrouter credits",
        "ai openrouter",
      ]);
      expect(settings.engine).toBe("openrouter");
    } finally {
      credits.resolve();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A Cancel that lands just as the sign-in ends well still saves nothing",
  async () => {
    if (!browser) {
      return;
    }
    const settings = { engine: "claude" };
    const ran: string[] = [];
    const page = await openOver(
      browser,
      "ai",
      {
        app: { started: true },
        integrations: [{ id: "ai", state: "working" }],
        settings,
      },
      (args) => {
        ran.push(args.join(" "));
        return Promise.resolve(undefined);
      }
    );
    try {
      await stayOnAiStep(page);
      // His tap comes once the sign-in's answer is read whole: too late to stop the command itself.
      await page.evaluate(() => {
        const { prototype } = ReadableStreamDefaultReader;
        const read: typeof prototype.read = Reflect.get(prototype, "read");
        Object.assign(prototype, {
          async read(this: ReadableStreamDefaultReader) {
            const part = await read.call(this);
            if (part.done) {
              document
                .querySelector<HTMLButtonElement>('[data-cancel="ai"]')
                ?.click();
            }
            return part;
          },
        });
      });
      await page.locator('[data-ai="codex"]').click();
      await page.getByText("Cancelled.").first().waitFor();
      expect(ran).toContain("sign-in codex");
      expect(ran.filter((line) => line.startsWith("ai "))).toEqual([]);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Claude and DeepSeek over DeepSeek is saved after Claude's sign-in: a cancel leaves DeepSeek alone in use",
  async () => {
    if (!browser) {
      return;
    }
    const settings = { engine: "openrouter" };
    const ran: string[] = [];
    const claude = Promise.withResolvers<void>();
    const page = await openOver(
      browser,
      "ai",
      {
        app: { started: true },
        integrations: [
          {
            id: "ai",
            requirements: [{ done: true, kind: "credits" }],
            state: "working",
          },
        ],
        settings,
      },
      async (args) => {
        if (args[0] === "sign-in" || args[0] === "ai") {
          ran.push(args.join(" "));
        }
        if (args.join(" ") === "sign-in claude") {
          await claude.promise;
        }
        return undefined;
      }
    );
    try {
      await stayOnAiStep(page);
      await page.evaluate(() => {
        window.open = () => null;
      });
      await page.getByText("More options").click();
      await page.locator('[data-ai="both"]').click();
      await until(() => ran.includes("sign-in claude"));
      await page.locator('[data-cancel="ai"]').click();
      await page.getByText("Cancelled.").first().waitFor();
      await integrationReads(page, 2);
      // DeepSeek works, which says nothing of Claude's sign-in.
      expect(await page.locator(".steps li.bad").count()).toBe(1);
      expect(ran).toEqual(["sign-in claude install", "sign-in claude"]);

      claude.resolve();
      await page.locator('[data-retry="ai"]').click();
      await until(() => ran.includes("ai both"));
      await page.locator("#go", { hasText: "Continue" }).waitFor();
      expect(ran.slice(2)).toEqual([
        "sign-in claude",
        "sign-in openrouter",
        "sign-in openrouter credits",
        "ai both",
      ]);
    } finally {
      claude.resolve();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "DeepSeek with a balance nobody could read is kept until the new AI is signed in",
  async () => {
    if (!browser) {
      return;
    }
    const ran: string[] = [];
    const claude = Promise.withResolvers<void>();
    const page = await openOver(
      browser,
      "ai",
      {
        app: { started: true },
        integrations: [
          {
            id: "ai",
            requirements: [{ done: false, isUnread: true, kind: "credits" }],
            state: "waiting_on_user",
          },
        ],
        settings: { engine: "openrouter" },
      },
      async (args) => {
        ran.push(args.join(" "));
        if (args.join(" ") === "sign-in claude") {
          await claude.promise;
        }
        return undefined;
      }
    );
    try {
      await stayOnAiStep(page);
      await page.locator('[data-ai="claude"]').click();
      await until(() => ran.includes("sign-in claude"));
      await page.locator('[data-cancel="ai"]').click();
      await page.getByText("Cancelled.").first().waitFor();
      expect(ran.filter((line) => line.startsWith("ai "))).toEqual([]);
    } finally {
      claude.resolve();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "A stopped setup ends well only once DeepSeek's credits are seen, and never for Claude's own sign-in",
  async () => {
    if (!browser) {
      return;
    }
    const credits = [{ done: true, kind: "credits" }];
    const endOf = async (
      choice: "both" | "openrouter",
      failsAt: "claude" | "credits",
      requirements: object[]
    ) => {
      const ai: { id: string; requirements: object[]; state: string } = {
        id: "ai",
        requirements: [],
        state: "off",
      };
      const page = await openOver(
        browser,
        "ai",
        { app: { started: true }, integrations: [ai] },
        (args) =>
          Promise.resolve(
            failsAt === "claude" && args.join(" ") === "sign-in claude"
              ? "error: sample\nexit: 1"
              : undefined
          )
      );
      try {
        await stayOnAiStep(page);
        await page.evaluate(() => {
          window.open = () => null;
        });
        if (choice === "both") {
          await page.getByText("More options").click();
        }
        await page.locator(`[data-ai="${choice}"]`).click();
        if (choice === "openrouter") {
          await page
            .locator("#go", { hasText: "Continue with OpenRouter" })
            .click();
        }
        if (failsAt === "credits") {
          await page.getByText("Waiting for your credits…").waitFor();
          await page.locator('[data-cancel="ai"]').click();
        }
        await page.locator(".steps li.bad").waitFor();
        ai.requirements = requirements;
        ai.state = "working";
        await integrationReads(page, 3);
        return await page.locator(".steps li.bad").count();
      } finally {
        await page.close();
      }
    };
    expect(
      await Promise.all([
        endOf("both", "claude", credits),
        endOf("both", "credits", credits),
        endOf("openrouter", "credits", []),
        endOf("openrouter", "credits", credits),
      ])
    ).toEqual([1, 0, 1, 0]);
  },
  25_000
);

test.skipIf(!browser)(
  "A language this PC doesn't cover goes to the cloud only on his own choice, which names it",
  async () => {
    if (!browser) {
      return;
    }
    const saves: string[][] = [];
    const page = await openOver(
      browser,
      "langs",
      {
        app: {
          owner: { languages: ["English", "Thai"] },
          phonePaired: true,
          started: true,
        },
        settings: { sources: ["voice"], voice: { transcriber: "local" } },
      },
      (args) => {
        if (args[0] === "setup-languages") {
          saves.push(args);
        }
        return Promise.resolve(
          args[0] === "computer"
            ? '{"localLanguages":["English","French","German","Spanish","Italian","Portuguese"],"speech":{"model":"ultra"}}\nexit: 0'
            : args[0] === "voice"
              ? '{"openRouterKey":true}\nexit: 0'
              : undefined
        );
      }
    );
    try {
      const mixed = page.locator('[data-speech="hybrid"]');
      await mixed.waitFor();
      expect(await mixed.getAttribute("aria-pressed")).toBe("false");
      await captureOf(page, "windows-langs-this-pc");
      await page.locator("#go:enabled").click();
      await until(() => saves.length === 1);
      expect(saves[0]?.at(-1)).toBe("local");

      await page.getByText("More settings").click();
      await page.locator('[data-open-step="langs"]').click();
      await mixed.click();
      await page.getByText("Thai and other unsupported languages").waitFor();
      await captureOf(page, "windows-langs-mixed");
      // Another model is still the mixed choice; the PC alone is one tap away.
      await page.locator(".more-opts summary").click();
      await page.locator('.more-opts [data-speech="v3"]').click();
      expect(await mixed.getAttribute("aria-pressed")).toBe("true");
      await page.locator("[data-only-here]").click();
      expect(await mixed.getAttribute("aria-pressed")).toBe("false");
      await mixed.click();
      await page
        .locator("#go", { hasText: "Use local and cloud transcription" })
        .click();
      await until(() => saves.length === 2);
      expect(saves[1]).toEqual([
        "setup-languages",
        '["English","Thai"]',
        "hybrid",
      ]);
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "The AI step opened after setup is AI accounts, which changes the memory AI, Claude and DeepSeek included",
  async () => {
    if (!browser) {
      return;
    }
    const ran: string[] = [];
    const claude = Promise.withResolvers<void>();
    const memoryAi = { id: "ai", state: "working" };
    const account = {
      canAddAccount: false,
      canInstall: false,
      canRemove: false,
      canSignIn: true,
      canSignOut: false,
      canUpdate: false,
      enabled: true,
      instanceId: "claudeAgent",
      label: "Claude",
      ready: false,
      signedIn: false,
    };
    const page = await openOver(
      browser,
      "ai",
      {
        app: { phonePaired: true, started: true },
        integrations: [memoryAi],
        settings: { engine: "codex" },
      },
      async (args) => {
        if (args[0] === "agent-service") {
          return `${JSON.stringify([account])}\nexit: 0`;
        }
        if (args[0] === "ai" || args[0] === "sign-in") {
          ran.push(args.join(" "));
        }
        if (args.join(" ") === "sign-in claude") {
          await claude.promise;
        }
        return args[1] === "openrouter" && args[0] === "sign-in"
          ? "error: Sample refusal.\nexit: 1"
          : undefined;
      }
    );
    try {
      await page.locator("h2.q", { hasText: "AI accounts" }).waitFor();
      await page.getByText("Memory and summaries").waitFor();
      await page.locator('[data-ai="codex"]', { hasText: "In use" }).waitFor();
      const signIn = page.locator("[data-agent-sign-in]");
      await signIn.waitFor();
      await captureOf(page, "windows-accounts-memory");

      // DeepSeek still says what it covers first, and Cancel starts nothing.
      await page.locator('[data-ai="openrouter"]').click();
      await page
        .getByRole("button", { exact: true, name: "Continue with OpenRouter" })
        .waitFor();
      expect(await page.locator("#go").textContent()).toBe("Done");
      await page.locator("[data-ai-cancel-confirm]").click();
      expect(ran).toEqual([]);

      const both = page.locator('[data-ai="both"]');
      expect(await both.isVisible()).toBe(false);
      await page.getByText("More options").click();
      await captureOf(page, "windows-accounts-more-options");
      await both.click();
      await until(() => ran.length === 2);
      expect(ran).toEqual(["sign-in claude install", "sign-in claude"]);
      // One sign-in at a time, and nothing to answer until it ends.
      expect(
        await page.locator(".tile[inert] [data-agent-sign-in]").count()
      ).toBe(1);
      expect(await page.locator("#go").isVisible()).toBe(false);
      await captureOf(page, "windows-accounts-both-running");
      claude.resolve();
      await page
        .locator(".steps li.bad", { hasText: "Sample refusal." })
        .waitFor();
      // Refused before the end: "Both" was never saved, so memory stays on ChatGPT.
      expect(ran.at(-1)).toBe("sign-in openrouter");
      expect(ran.some((line) => line.startsWith("ai "))).toBe(false);
      expect(await page.locator(".tile[inert]").count()).toBe(0);
      expect(await page.locator("#go").textContent()).toBe("Done");
    } finally {
      claude.resolve();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Setup focuses h2.q on step entry, submits inputs on Enter, and navigates radiogroups with arrow keys",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const originSaves: string[][] = [];
    try {
      await page.route("**/app", (route) =>
        route.fulfill({ json: { phonePaired: false, started: false } })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({
          json: {
            host: { screenOnPhone: false },
            screen: { remembersWords: false },
          },
        })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({
          json: [
            {
              group: "sources",
              id: "google",
              name: "Google",
              state: "working",
            },
            {
              howFarBack: {
                choices: [
                  {
                    from: "2026-12-01",
                    hours: 2,
                    label: "1 month",
                    pick: true,
                  },
                  { from: "2026-06-01", hours: 10, label: "6 months" },
                  { from: "2025-12-01", hours: 24, label: "1 year" },
                ],
              },
              id: "ai",
              name: "Claude",
              state: "working",
            },
          ],
        })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        if (body?.args[0] === "computer") {
          await route.fulfill({
            body: `${JSON.stringify({
              capable: true,
              line: "Windows PC",
              suggestedName: "Sam Rivera",
            })}\nexit: 0\n`,
            contentType: "text/plain",
          });
          return;
        }
        if (
          body?.args[0] === "settings" &&
          body.args[1] === "set" &&
          body.args[2] === "connector.origin"
        ) {
          originSaves.push(body.args);
        }
        await route.fulfill({
          body: "{}\nexit: 0\n",
          contentType: "text/plain",
        });
      });

      await page.goto(setup.url);
      await page.locator("h2.q", { hasText: "Welcome to Life" }).waitFor();
      // Step entry focuses h2.q with tabindex="-1" and applies DM Sans to h2.q vs system sans to body.
      const entryInfo = await page.evaluate(() => ({
        activeClass: document.activeElement?.className,
        activeTabIndex: document.activeElement?.getAttribute("tabindex"),
        activeTag: document.activeElement?.tagName,
        bodyFont: getComputedStyle(document.body).fontFamily,
        headingFont: getComputedStyle(
          document.querySelector("h2.q") ?? document.body
        ).fontFamily,
      }));
      expect(entryInfo.activeTag).toBe("H2");
      expect(entryInfo.activeClass).toContain("q");
      expect(entryInfo.activeTabIndex).toBe("-1");
      expect(entryInfo.bodyFont).not.toContain("DM Sans");
      expect(entryInfo.headingFont).toContain("DM Sans");

      // Advance to You step: heading gets focus.
      await page.locator("#go", { hasText: "Start" }).click();
      await page.locator("h2.q", { hasText: "Is this you?" }).waitFor();
      expect(
        await page.evaluate(() => document.activeElement?.textContent)
      ).toBe("Is this you?");

      // Pressing Enter in #name submits the step cleanly and lands on AI step with h2.q focused.
      await page.locator("#name").focus();
      await page.keyboard.press("Enter");
      await page
        .locator("h2.q", { hasText: "Which AI should Life use?" })
        .waitFor();
      expect(
        await page.evaluate(() => document.activeElement?.textContent)
      ).toBe("Which AI should Life use?");

      // Radiogroup arrow navigation on How far back step.
      await page.route("**/app", (route) =>
        route.fulfill({ json: { phonePaired: false, started: true } })
      );
      await page.evaluate(() => {
        sessionStorage.setItem("step", "far");
        sessionStorage.setItem("explicitStep", "far");
      });
      await page.reload();
      await page
        .locator("h2.q", { hasText: "How far back should Life read?" })
        .waitFor();
      const radios = page.locator('[role="radiogroup"] .opt[role="radio"]');
      await radios.first().waitFor();
      expect(await radios.count()).toBe(3);
      await radios.nth(0).focus();
      expect(await radios.nth(0).getAttribute("aria-checked")).toBe("true");

      await page.keyboard.press("ArrowDown");
      expect(await radios.nth(1).getAttribute("aria-checked")).toBe("true");
      expect(
        await page.evaluate(() =>
          document.activeElement instanceof HTMLElement
            ? document.activeElement.dataset.far
            : undefined
        )
      ).toBe("2026-06-01");

      await page.keyboard.press("ArrowRight");
      expect(await radios.nth(2).getAttribute("aria-checked")).toBe("true");

      await page.keyboard.press("ArrowDown");
      expect(await radios.nth(0).getAttribute("aria-checked")).toBe("true");

      await page.keyboard.press("ArrowUp");
      expect(await radios.nth(2).getAttribute("aria-checked")).toBe("true");

      // Enter in #origin on Pair step submits [data-save-origin] once.
      await page.route("**/app", (route) =>
        route.fulfill({
          json: {
            phonePairProblem: "Set your custom HTTPS tunnel address.",
            phonePaired: false,
            started: true,
          },
        })
      );
      await page.evaluate(() => {
        sessionStorage.setItem("step", "pair");
        sessionStorage.setItem("explicitStep", "pair");
      });
      await page.reload();
      await page.locator("#origin").waitFor();
      await page.locator("#origin").fill("https://life.example.com");
      await page.keyboard.press("Enter");
      await until(() => originSaves.length === 1);
      expect(originSaves).toEqual([
        [
          "settings",
          "set",
          "connector.origin",
          JSON.stringify("https://life.example.com"),
          "--setup",
        ],
      ]);

      // Screen access opens separately on a started PC.
      await page.goto(setupPageUrlOf(setup.url, "computer_screen"));
      await page
        .locator("h2.q", { hasText: "Find anything you saw" })
        .waitFor();
      expect(
        await page.evaluate(() => document.activeElement?.textContent)
      ).toBe("Find anything you saw");
      await page.locator("#skip", { hasText: "Not now" }).click();
      await page
        .locator("h2.q", { hasText: "Use this computer from your phone" })
        .waitFor();
      await page.locator("#skip", { hasText: "Not now" }).click();
      await page.locator("h2.reach-title").waitFor({ state: "detached" });
    } finally {
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Pair step keeps #origin focused when the background computer probe redraws the page",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const originSaves: string[][] = [];
    let releaseComputer: (() => void) | undefined;
    const computerReleased = new Promise<void>((resolve) => {
      releaseComputer = resolve;
    });
    try {
      await page.route("**/app", (route) =>
        route.fulfill({
          json: {
            phonePairProblem: "Set your custom HTTPS tunnel address.",
            phonePaired: false,
            started: true,
          },
        })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({
          json: {
            host: { screenOnPhone: false },
            screen: { remembersWords: false },
          },
        })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        if (body?.args[0] === "computer") {
          await computerReleased;
          await route.fulfill({
            body: `${JSON.stringify({
              capable: true,
              line: "Windows PC",
              suggestedName: "Sam Rivera",
            })}\nexit: 0\n`,
            contentType: "text/plain",
          });
          return;
        }
        if (
          body?.args[0] === "settings" &&
          body.args[1] === "set" &&
          body.args[2] === "connector.origin"
        ) {
          originSaves.push(body.args);
        }
        await route.fulfill({
          body: "{}\nexit: 0\n",
          contentType: "text/plain",
        });
      });

      await page.goto(`${setup.url}&step=pair`);
      await page.locator("#origin").waitFor();
      await page.locator("#origin").fill("https://life.example.com");
      releaseComputer?.();
      // Wait for the background computer probe and mark fetch to redraw the page.
      await page.locator(".mark svg").waitFor();
      expect(await page.evaluate(() => document.activeElement?.id)).toBe(
        "origin"
      );
      await page.keyboard.press("Enter");
      await until(() => originSaves.length === 1);
      expect(originSaves).toEqual([
        [
          "settings",
          "set",
          "connector.origin",
          JSON.stringify("https://life.example.com"),
          "--setup",
        ],
      ]);
    } finally {
      releaseComputer?.();
      await page.close();
    }
  },
  25_000
);

test.skipIf(!browser)(
  "Connected closing screen keeps the next-action button steady when web address finishes checking",
  async () => {
    if (!browser) {
      return;
    }
    const page = await newSetupPage(browser);
    const webGate = Promise.withResolvers<void>();
    try {
      page.setDefaultTimeout(4000);
      // Without this, `before` can be read while the step still rises in.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/app", (route) =>
        route.fulfill({ json: { phonePaired: true, started: true } })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({ json: { sources: ["voice"] } })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({
          json: [
            {
              group: "sources",
              icon: "google",
              id: "google",
              name: "Google",
              privacy: "Local tokens only.",
              requirements: [],
              state: "working",
              value: { answer: "Mail and calendar", ask: "What's on today?" },
            },
          ],
        })
      );
      await page.route("**/run", async (route) => {
        const body = runBodyOf(route.request().postDataJSON());
        if (body?.args[0] === "web" && body.args[1] === "status") {
          await webGate.promise;
          await route.fulfill({ body: "{}\nexit: 0" });
          return;
        }
        await route.fulfill({ body: "[]\nexit: 0" });
      });

      await page.goto(setupPageUrlOf(setup.url, "backup"));
      await page.locator("#skip").click();
      await page.locator("h2.q", { hasText: "You’re connected" }).waitFor();
      const backupButton = page.locator('[data-open-step="backup"]');
      const before = await backupButton.boundingBox();
      expect(before).not.toBeNull();
      webGate.resolve();
      await page.locator('[data-web="open"]').first().waitFor();
      const after = await backupButton.boundingBox();
      expect(after?.y).toBe(before?.y);
    } finally {
      webGate.resolve();
      await page.close();
    }
  },
  20_000
);

test.skipIf(!browser)(
  "AI later reaches pairing without installing or signing in",
  async () => {
    if (!browser) return;
    const page = await newSetupPage(browser);
    const calls: string[][] = [];
    let started = false;
    let failFolders = false;
    try {
      page.setDefaultTimeout(4500);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started, phonePaired: false } })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({
          json: started ? { aiDeferred: true, engine: "claude" } : {},
        })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", (route) => {
        const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
        calls.push(args);
        if (args[0] === "init") started = true;
        if (args[1] === "folders" && failFolders)
          return route.fulfill({ body: "denied\nexit: 1" });
        if (args[1] === "folders")
          return route.fulfill({ body: "[]\nexit: 0" });
        return route.fulfill({ body: "{}\nexit: 0" });
      });
      await page.goto(setup.url);
      await page.locator("#go", { hasText: "Start" }).click();
      await page.locator("#name").fill("Sample Owner");
      await page.locator("#go", { hasText: "That’s me" }).click();
      await page.locator("[data-defer-ai]").click();
      await passScreen(page);
      await page.locator("[data-skip-sources]").waitFor();
      await page.reload();
      await page.locator("[data-skip-sources]").click();
      await page.locator(".foot [data-pair-later]").waitFor();
      await page.reload();
      await page.locator(".foot [data-pair-later]").waitFor();
      failFolders = true;
      await page.locator("#back").click();
      await page.getByText(/Check drive access/).waitFor();
      failFolders = false;
      await page.locator("[data-refresh-folders]").click();
      await passMessaging(page);
      await page.locator(".foot [data-pair-later]").waitFor();
      expect(await page.locator("[data-pair-later]").count()).toBe(1);
      expect(
        (await page.locator("body").innerText()).match(/Scan this code/g)
      ).toHaveLength(1);
      await page.locator("[data-pair-later]").click();
      await page.locator("#go", { hasText: "Show Life" }).waitFor();
      expect(await page.locator("body").innerText()).not.toContain(
        "Setting up"
      );
      expect(await page.locator(".done-actions").innerText()).toContain(
        "Memory and Ask Life need an account."
      );
      expect(await page.locator("body").innerText()).not.toContain(
        "What’s ready"
      );
      await page.locator("[data-close-page]").waitFor();
      await captureOf(page, "windows-ai-and-phone-later");
      await page.route("**/overview", (route) =>
        route.fulfill({ body: "Overview" })
      );
      await page.locator("#go").click();
      await page.waitForURL("**/overview");
      expect(calls.filter((a) => a[0] === "init")).toHaveLength(1);
      expect(calls.find((a) => a[0] === "init")).toContain("later");
      expect(
        calls.some((a) =>
          ["ai", "sign-in", "install-claude", "install-codex"].includes(
            a[0] ?? ""
          )
        )
      ).toBe(false);
    } finally {
      await page.close();
    }
  },
  15000
);

for (const cursor of ["sources", "backup", "recovery"]) {
  const standalone = cursor !== "recovery";
  test.skipIf(!browser)(
    standalone
      ? `Standalone backup resumes from ${cursor}`
      : "Restart during first-run key recovery continues to Pair",
    async () => {
      if (!browser) return;
      const page = await newSetupPage(
        browser,
        undefined,
        standalone ? cursor : "backup"
      );
      let pending = !standalone;
      let verified = false;
      try {
        page.setDefaultTimeout(4500);
        await page.route("**/app", (route) =>
          route.fulfill({
            json: {
              started: true,
              phonePaired: false,
              backupKeyUnsaved: pending,
            },
          })
        );
        await page.route("**/settings", (route) =>
          route.fulfill({ json: { aiDeferred: true } })
        );
        await page.route("**/integrations", (route) =>
          route.fulfill({ json: [] })
        );
        await page.route("**/run", (route) => {
          const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
          let out = "{}";
          if (args[0] === "backup") {
            if (args[1] === "folders") out = JSON.stringify([DRIVE]);
            if (args[1] === "start") pending = true;
            if (args[1] === "start" || args[1] === "unsaved-key")
              out = "sample-recovery-key";
            if (args[1] === "key-saved") {
              pending = false;
              verified = true;
            }
            if (args[1] === "check") out = JSON.stringify({ ready: verified });
          }
          return route.fulfill({ body: `${out}\nexit: 0` });
        });
        await page.goto(
          standalone ? setupPageUrlOf(setup.url, "backup") : setup.url
        );
        if (standalone) {
          await page.locator('[data-bk][role="radio"]').click();
          await page.locator("#go:enabled").click();
        }
        await page.getByText("sample-recovery-key").waitFor();
        await page.locator("#go:enabled", { hasText: "I saved it" }).click();
        if (standalone) {
          await page.locator("#go", { hasText: "Show Life" }).waitFor();
          await page.goto(setup.url);
          await page
            .locator(
              cursor === "sources"
                ? "[data-skip-sources]"
                : ".foot [data-pair-later]"
            )
            .waitFor();
        } else {
          await page.locator(".foot [data-pair-later]").waitFor();
        }
        expect(pending).toBe(false);
      } finally {
        await page.close();
      }
    },
    15000
  );
}

test.skipIf(!browser)(
  "A first-run backup goes on to Pair with no key page; Pair later shows the key, and saving it ends setup",
  async () => {
    if (!browser) return;
    const page = await newSetupPage(browser, undefined, "backup");
    const app = {
      backupKeyUnsaved: false,
      backupKeyWaitsForPhone: false,
      phonePaired: false,
      started: true,
    };
    const settings: { aiDeferred: boolean; backup?: object } = {
      aiDeferred: true,
    };
    const ran: string[] = [];
    let isReadable = false;
    try {
      page.setDefaultTimeout(4500);
      await page.route("**/app", (route) => route.fulfill({ json: app }));
      await page.route("**/settings", (route) =>
        route.fulfill({ json: settings })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", (route) => {
        const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
        if (args[0] !== "backup") {
          return route.fulfill({ body: "{}\nexit: 0" });
        }
        ran.push(args.slice(1).join(" "));
        if (args[1] === "folders") {
          return route.fulfill({
            body: `${JSON.stringify([DRIVE])}\nexit: 0`,
          });
        }
        if (args[1] === "start") {
          app.backupKeyWaitsForPhone = true;
          settings.backup = { repository: DRIVE.path };
          return route.fulfill({ body: "\nexit: 0" });
        }
        if (args[1] === "unsaved-key") {
          if (!isReadable) return route.fulfill({ body: "exit: 1" });
          app.backupKeyWaitsForPhone = false;
          app.backupKeyUnsaved = true;
          return route.fulfill({ body: "sample-recovery-key\nexit: 0" });
        }
        if (args[1] === "key-saved") app.backupKeyUnsaved = false;
        return route.fulfill({ body: "{}\nexit: 0" });
      });
      await page.goto(setup.url);
      await page.locator('[data-bk][role="radio"]').click();
      await page.locator("#go:enabled").click();
      const pairLater = page.locator(".foot [data-pair-later]");
      await pairLater.waitFor();
      expect(ran).toContain(`start ${DRIVE.path} --until-paired`);
      expect(ran).not.toContain("unsaved-key");

      await pairLater.click();
      await page.getByText("Life couldn’t show your recovery key.").waitFor();
      isReadable = true;
      await pairLater.click();
      await page.getByText("sample-recovery-key").waitFor();
      await page.locator("#go:enabled", { hasText: "I saved it" }).click();
      await page.locator("#go", { hasText: "Show Life" }).waitFor();
    } finally {
      await page.close();
    }
  },
  15000
);

test.skipIf(!browser)(
  "Resume past completed History skips Backup with one click",
  async () => {
    if (!browser) return;
    const page = await newSetupPage(browser, undefined, "far");
    try {
      page.setDefaultTimeout(3500);
      await page.route("**/app", (route) =>
        route.fulfill({ json: { started: true, phonePaired: false } })
      );
      await page.route("**/settings", (route) =>
        route.fulfill({
          json: { aiDeferred: true, backfillFrom: "2026-10-01" },
        })
      );
      await page.route("**/integrations", (route) =>
        route.fulfill({ json: [] })
      );
      await page.route("**/run", (route) => {
        const args = runBodyOf(route.request().postDataJSON())?.args ?? [];
        return route.fulfill({
          body: `${args[1] === "folders" ? JSON.stringify([DRIVE]) : "{}"}\nexit: 0`,
        });
      });
      await page.goto(setup.url);
      await page.locator('[data-bk][role="radio"]').waitFor();
      await page.locator("#skip").click();
      const pairLater = page.locator(".foot [data-pair-later]");
      await pairLater.waitFor();
      expect(await pairLater.isVisible()).toBe(true);
    } finally {
      await page.close();
    }
  },
  15000
);

test.skipIf(!browser)(
  "Start advances before a delayed optional save and stays advanced after failure",
  async () => {
    if (!browser) return;
    const save = Promise.withResolvers<string>();
    const writes: string[] = [];
    const settings = { reporting: { setup: false } };
    const page = await openOver(
      browser,
      "",
      { app: { started: false }, settings },
      (args) => {
        if (args[0] === "computer")
          return Promise.resolve(
            '{"capable":true,"line":"Sample PC"}\nexit: 0'
          );
        if (args[2] === "reporting.setup") {
          writes.push(args[3] ?? "");
          if (writes.length === 1) return save.promise;
          settings.reporting.setup = args[3] === "true";
          return Promise.resolve("exit: 0");
        }
        return Promise.resolve(undefined);
      }
    );
    try {
      await page.locator("[data-setup-report]").check();
      expect(writes).toEqual([]);
      await page.locator("#go").click();
      await page.locator("h2.q", { hasText: "Is this you?" }).waitFor();
      expect(writes).toEqual(["true"]);
      save.resolve("exit: 1");
      await page.locator("#back").click();
      await page.locator("[data-retry-report]").click();
      await page.locator("[data-setup-report]:checked:enabled").waitFor();
      expect(writes).toEqual(["true", "true"]);
      await page.locator("[data-setup-report]").uncheck();
      await page.locator("[data-setup-report]:enabled").waitFor();
      expect(writes).toEqual(["true", "true", "false"]);
    } finally {
      save.resolve("exit: 1");
      await page.close();
    }
  },
  20_000
);
