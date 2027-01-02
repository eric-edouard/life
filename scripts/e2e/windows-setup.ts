import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { setupPageUrlOf } from "@life/server/src/host/platform/children";
import type {
  TestBrowser as Browser,
  TestPage as Page,
  TestResponse as Response,
} from "@life/server/src/test-data/test-browser";
import jsQR from "jsqr";
import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import type { PairedPhone } from "./pair-fixture";
import {
  assertNativePairingQr,
  pairPhone,
  proveCode,
  readGateway,
} from "./pair-fixture";

// Windows setup's page, driven in Chromium on a disposable Windows runner with synthetic data: the first-run
// flow (Welcome -> You -> AI -> Apps -> Backup -> Pair -> You're connected / Life is running) plus deferred progressive
// steps opened from the closing screen's chips (under "More settings" when not featured): Sources -> Messaging,
// Voice & languages, Backup, Web address, then Teach Life your voice.
// Each step is screenshotted at 1280×800 and 2560×1440 once it settles, fails on layout/opacity/clipping defects, and
// emits structured onboarding timing metrics. Usage: `NODE_ENV=test bun scripts/e2e/windows-setup.ts <setup.url> <screenshots dir>`
// (the installed supervisor writes `setup.url`). With `--pair` the pairing step pairs a loopback phone
// (`pair-fixture.ts`) instead of "Pair later": see `pairStep`. Never run against a real person's Life.

const USAGE =
  "Usage on a disposable runner: NODE_ENV=test bun scripts/e2e/windows-setup.ts <setup.url> <screenshots dir> [--pair]";
const {
  positionals: [urlFile, shots],
  values: { pair: isPairing },
} = parseScriptArgs({
  allowPositionals: true,
  options: { pair: { type: "boolean" } },
  usage: USAGE,
});
if (
  urlFile === undefined ||
  shots === undefined ||
  Bun.env.GITHUB_ACTIONS !== "true"
) {
  throw new Error(USAGE);
}
const SMALL = { height: 800, width: 1280 };
const LARGE = { height: 1440, width: 2560 };
/** How long a step may take to show what it waits for: a command, the state's next read (every 3 s). */
const STEP_MS = 90_000;
/** The pairing step's "Skip, pair later" shows after 3 minutes (`PAIR_LATE_MS`). */
const PAIR_LATE_MS = 200_000;
/** The longest entrance a step plays (`.found .life` finishes at 3.1 s), and the pause for a resize to lay out. */
const ENTRANCE_MS = 4000;
const LAYOUT_MS = 300;
/** Long enough for a step's clock (it ticks every second) to move. */
const CLOCK_MS = 2200;

/** How long entering Pair or tapping a new-code button may take to draw the QR and the code: the pilot never got them. */
const QR_MS = 15_000;
/** A pairing code lives 5 minutes; the page hides it then (`showCode`'s timer). */
const CODE_MS = 300_000;
/** How long the gateway may take to bind its link (the key's 5 s poll) or to come back after a kill (5 s backoff). */
const GATEWAY_MS = 60_000;

/** How much of an element's text names it in a finding. */
const NAME_CHARS = 40;

const failures: string[] = [];

/** What the pilot met, read in the page: visible elements at opacity 0, the page or an element clipped sideways. */
const layoutProblemsOf = (page: Page): Promise<string[]> =>
  page.evaluate((chars: number): string[] => {
    const width = document.documentElement.clientWidth;
    const problems: string[] = [];
    const nameOf = (el: Element): string =>
      `<${el.tagName.toLowerCase()} class="${el.getAttribute("class")}"> "${el.closest(".code") || el.querySelector(".code") ? "[redacted]" : el.textContent.trim().slice(0, chars)}"`;
    if (document.documentElement.scrollWidth > width + 1) {
      problems.push(
        `the page scrolls sideways (${document.documentElement.scrollWidth} > ${width})`
      );
    }
    const shown = [...document.querySelectorAll("main *")].filter((el) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        box.width > 0 &&
        box.height > 0
      );
    });
    for (const el of shown) {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      // The scene of "Let your computer reach you" loops: its parts come and go on purpose.
      if (Number(style.opacity) === 0 && !el.closest(".reach")) {
        problems.push(`stuck at opacity 0: ${nameOf(el)}`);
      }
      if (box.left < -1 || box.right > width + 1) {
        problems.push(
          `outside the window sideways (${Math.round(box.left)} to ${Math.round(box.right)}): ${nameOf(el)}`
        );
      }
      // An indeterminate bar slides its fill past its own edge on purpose.
      if (
        style.overflowX !== "visible" &&
        el.scrollWidth > el.clientWidth + 1 &&
        !el.closest(".bar")
      ) {
        problems.push(
          `clipped sideways (${el.scrollWidth} > ${el.clientWidth}): ${nameOf(el)}`
        );
      }
    }
    return problems;
  }, NAME_CHARS);

/** Hide even a newly minted code if the page redraws during capture. */
const saveShot = async (page: Page, file: string): Promise<void> => {
  await page.evaluate(() => {
    const mask = new CSSStyleSheet();
    mask.replaceSync(
      ".qr, .code { transition: none !important; opacity: 0 !important; }"
    );
    document.adoptedStyleSheets.push(mask);
  });
  try {
    await page.screenshot({ fullPage: true, path: join(shots, file) });
  } finally {
    await page.evaluate(() => {
      document.adoptedStyleSheets.pop();
    });
  }
};

/** The step at one size, once its entrance played out: screenshotted, then checked. */
const settleAt = async (
  page: Page,
  shot: string,
  size: typeof SMALL
): Promise<void> => {
  await page.setViewportSize(size);
  // Until no entrance runs, read again each time (a redraw starts new ones), or the deadline: a paused or frozen
  // entrance never ends, so the check below sees it.
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (a) =>
              a.playState !== "running" ||
              a.effect?.getTiming().iterations === Number.POSITIVE_INFINITY
          ),
      undefined,
      { timeout: ENTRANCE_MS }
    )
    .catch(() => undefined);
  await Bun.sleep(LAYOUT_MS);
  const file = `${shot}-${size.width}x${size.height}.png`;
  await saveShot(page, file);
  failures.push(
    ...(await layoutProblemsOf(page)).map((problem) => `${file}: ${problem}`)
  );
};

/** The step settled, checked and screenshotted at both sizes, then back at the small one. */
const settle = async (page: Page, shot: string): Promise<void> => {
  await settleAt(page, shot, SMALL);
  await settleAt(page, shot, LARGE);
  await page.setViewportSize(SMALL);
};

const heading = (page: Page, text: string): Promise<void> =>
  page
    .locator("h2.q", { hasText: text })
    .waitFor({ state: "visible", timeout: STEP_MS });

/** The foot's answer, once it says `label`. */
const answer = async (page: Page, label: RegExp | string): Promise<void> => {
  const go = page.locator("#go", { hasText: label });
  await go.waitFor({ state: "visible", timeout: STEP_MS });
  await go.click();
};

/** Screen access follows AI in first-run setup: answer each use with "Not now" so both stay off. */
const passScreen = async (page: Page): Promise<void> => {
  for (const use of [
    "Find anything you saw",
    "Use this computer from your phone",
  ]) {
    await heading(page, use);
    const skip = page.locator("#skip:enabled", { hasText: "Not now" });
    await skip.waitFor({ state: "visible", timeout: STEP_MS });
    await skip.click();
  }
};

/** Messaging comes after Sources: no network is connected here, so its own answer moves on. */
const passMessaging = async (page: Page): Promise<void> => {
  await heading(page, "Any messaging apps?");
  await settle(page, "6-messaging");
  await answer(page, /^(?:Continue|Skip for now)$/u);
};

/** A line that runs long shows it runs: a spinner and a clock that counts. A line that failed at once ran no long
 * step: said, and nothing to check. */
const expectProgressLine = async (page: Page, where: string): Promise<void> => {
  const clockEl = page.locator(".steps li.now .clock");
  await page.waitForFunction(
    () =>
      document.querySelector(".steps li.now .clock, .steps li.bad") !== null,
    undefined,
    { timeout: STEP_MS }
  );
  if (!(await clockEl.isVisible())) {
    process.stdout.write(
      `${where}: the line failed at once, no progress to check\n`
    );
    return;
  }
  const before = await clockEl.textContent();
  await Bun.sleep(CLOCK_MS);
  const after = await clockEl.textContent();
  const spins = await page.locator(".steps li.now .spin").isVisible();
  if (!spins || before === after) {
    failures.push(
      `${where}: the running line shows no live progress (clock ${before} then ${after})`
    );
  }
};

/** Opens a deferred step from the closing screen, expanding "More settings" when the link lives inside it. */
const openClosingStep = async (
  page: Page,
  selector: string,
  expectedHeading?: string
): Promise<void> => {
  const target = page.locator(selector).first();
  if (!(await target.isVisible())) {
    const more = page.locator("details.more-opts:not([open]) summary", {
      hasText: "More settings",
    });
    if (await more.isVisible()) {
      await more.click();
    }
  }
  await target.waitFor({ state: "visible", timeout: STEP_MS });
  await target.click();
  if (expectedHeading === undefined) {
    return;
  }
  // A background poll can replace the closing screen's DOM between TestLocator's hit check and CDP's mouse event.
  const next = page.locator("h2.q", { hasText: expectedHeading });
  try {
    await next.waitFor({ state: "visible", timeout: 3000 });
  } catch {
    await target.waitFor({ state: "visible", timeout: STEP_MS });
    await target.click();
  }
};

const isPairLinkResponse = (r: Response): boolean =>
  r.url().endsWith("/run") &&
  (r.request().postData() ?? "").includes('"pair","--link"');

/** Decodes the rendered `#qr svg` into its pairing link, proving the QR image carries the code and proofs. */
const readQrLink = async (page: Page, where: string): Promise<string> => {
  const rendered = await page.evaluate(
    async (): Promise<{ data: number[]; height: number; width: number }> => {
      const svg = document.querySelector("#qr svg");
      if (svg === null) {
        throw new Error("no #qr svg element");
      }
      const viewBox = svg.getAttribute("viewBox")?.split(/\s+/u).map(Number);
      const rawWidth = viewBox?.[2] ?? 0;
      const rawHeight = viewBox?.[3] ?? 0;
      const width = rawWidth > 0 ? Math.ceil(rawWidth) : 256;
      const height = rawHeight > 0 ? Math.ceil(rawHeight) : 256;
      const clone = svg.cloneNode(true);
      if (!(clone instanceof SVGElement)) {
        throw new Error("#qr svg clone is not an SVGElement");
      }
      if (!clone.hasAttribute("width")) {
        clone.setAttribute("width", String(width));
      }
      if (!clone.hasAttribute("height")) {
        clone.setAttribute("height", String(height));
      }
      const markup = new XMLSerializer().serializeToString(clone);
      const blob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (ctx === null) {
          throw new Error("no 2d canvas context");
        }
        // `setup-server.ts` renders white modules transparent: paint white first so jsQR sees black-on-white.
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const image = ctx.getImageData(0, 0, width, height);
        return { data: [...image.data], height, width };
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  );
  const decoded = jsQR(
    new Uint8ClampedArray(rendered.data),
    rendered.width,
    rendered.height
  );
  if (decoded === null || !decoded.data.startsWith("life://pair?")) {
    throw new Error(`${where}: #qr svg did not decode to a pairing link`);
  }
  return decoded.data;
};

/** A `pair --link` response (auto-minted on Pair entry or from a new-code tap): its link, once `#qr svg` and `.code b` show within `QR_MS`. */
const waitForCode = async (
  page: Page,
  minted: Promise<Response | Error>,
  startedAt: number,
  where: string
): Promise<string> => {
  const reply = await minted;
  if (reply instanceof Error) {
    throw reply;
  }
  const said = await reply.text();
  const remaining = Math.max(1000, QR_MS - (clock().getTime() - startedAt));
  await page
    .locator("#qr svg")
    .waitFor({ state: "visible", timeout: remaining });
  const code = await page.locator(".code b").textContent();
  const link = await readQrLink(page, where);
  assertNativePairingQr(said, code, link);
  process.stdout.write(
    `${where}: QR and code drawn ${clock().getTime() - startedAt} ms after request start\n`
  );
  return link;
};

/** The page's `/run` of `pair --link` on a tap of the visible `[data-code]` button. */
const mintCode = async (page: Page, where: string): Promise<string> => {
  const button = page.locator("[data-code]:visible").first();
  await button.waitFor({ state: "visible", timeout: QR_MS });
  const minted = page
    .waitForResponse(isPairLinkResponse, { timeout: QR_MS })
    .catch((error: unknown) =>
      error instanceof Error ? error : new Error(String(error))
    );
  const tapped = clock().getTime();
  await button.click();
  return await waitForCode(page, minted, tapped, where);
};

/** The gateway's process and direct addresses once its link is bound, other than `not`'s. */
const gatewayOf = async (link: string, not = 0) => {
  const until = clock().getTime() + GATEWAY_MS;
  while (clock().getTime() < until) {
    const found = await readGateway(link);
    if (found && found.pid !== not) {
      return found;
    }
    await Bun.sleep(500);
  }
  throw new Error(
    `the gateway bound no link within ${GATEWAY_MS / 1000} s (pid other than ${not})`
  );
};

/** `/app`'s answer, read with the page's own key. */
const appOf = async (page: Page): Promise<{ phonePaired?: boolean }> =>
  z.object({ phonePaired: z.boolean().optional() }).parse(
    await page.evaluate(async (): Promise<unknown> => {
      const reply = await fetch("/app", {
        headers: { authorization: `Bearer ${sessionStorage.getItem("key")}` },
        signal: AbortSignal.timeout(15_000),
      });
      return await reply.json();
    })
  );

/** Closing heading when paired with an unconfigured capability (this script skips Claude in step 3). */
const PAIRED_CLOSING_HEADING = "Connected — a few things still need you";

/** The closing screen must not show: a failed pairing leaves the page waiting. */
const expectStillWaiting = async (page: Page, where: string) => {
  if (
    (await page.locator("h2.q", { hasText: "You’re connected" }).isVisible()) ||
    (await page
      .locator("h2.q", { hasText: PAIRED_CLOSING_HEADING })
      .isVisible()) ||
    (await page.locator("h2.q", { hasText: "Life is set up" }).isVisible())
  ) {
    failures.push(`${where}: the closing screen showed with no phone paired`);
  }
  if ((await appOf(page)).phonePaired !== false) {
    failures.push(`${where}: /app says a phone is paired`);
  }
};

interface WindowsSetupMetrics {
  /** Elapsed time from page navigation until Welcome renders hardware probe results. */
  launchToFirstActionMs: number;
  /** Elapsed time from page navigation until the Pair step appears (excludes deliberate negative expiry wait). */
  launchToPairStepMs: number | null;
  /** Elapsed time of the positive pairing attempt (minting a fresh code -> confirmed "You're connected"). */
  pairAttemptToPairedMs: number | null;
  /** Elapsed time from pairing confirmation to the first authenticated `/mcp` `read_life_status` reply. */
  pairToFirstStatusReadMs: number | null;
  /** Actual count of first-run user UI submissions performed during this run. */
  userInterventions: number;
  /** Observed browser tabs/popups opened during the run (monitored via `context.on("page")`). */
  windowSwitches: number;
}

const metrics: WindowsSetupMetrics = {
  launchToFirstActionMs: 0,
  launchToPairStepMs: null,
  pairAttemptToPairedMs: null,
  pairToFirstStatusReadMs: null,
  userInterventions: 0,
  windowSwitches: 0,
};

/**
 * M4's pairing, with `life.exe` blocked from the internet: the code from the page within `QR_MS`; a stopped gateway
 * fails the phone cleanly and the page keeps waiting, then says "Not paired yet"; the code, expired, is refused; a new
 * code pairs the loopback phone through the sign-in, `phonePaired` flips and the closing screen shows; then one read
 * and one `search` (the compiled search worker, #2693) over `/mcp`.
 */
const pairStep = async (
  page: Page,
  autoMinted: Promise<Response | Error>,
  enteredAt: number
): Promise<void> => {
  const first = await waitForCode(page, autoMinted, enteredAt, "4-pair-code");
  const mintedAt = enteredAt;
  await settle(page, "4-pair-code");
  const gateway = await gatewayOf(first);
  process.stdout.write(
    `gateway ${gateway.pid}: ${gateway.addresses.length} direct addresses\n`
  );

  // A stopped gateway: killed outright, then dialed where it was before the supervisor starts another (5 s backoff).
  const kill = execSyncResult(["taskkill", "/F", "/PID", String(gateway.pid)], {
    timeout: 10_000,
  });
  if (kill.code !== 0) {
    failures.push(`a stopped gateway: taskkill exited ${kill.code}`);
  }
  const refused = await proveCode(first, gateway.addresses, 2500).then(
    (ok) => `answered ${ok ? "ok" : "refused"}`,
    (error: unknown) => (error instanceof Error ? error.message : String(error))
  );
  if (
    !(
      refused.includes("dialing the host") &&
      refused.includes("no answer within")
    )
  ) {
    failures.push(`a stopped gateway: the phone ${refused}`);
  }
  process.stdout.write(`a stopped gateway: ${refused.slice(-80)}\n`);
  await expectStillWaiting(page, "a stopped gateway");

  // The page's own word for a pairing that never came: "Not paired yet" after 3 minutes, with a new code.
  await page
    .locator(".late", { hasText: "Not paired yet" })
    .waitFor({ state: "visible", timeout: PAIR_LATE_MS });
  await settle(page, "4-pair-not-paired");

  // The first code, expired: the page takes it down, and the gateway (back by now) refuses it.
  await page.locator("#qr").waitFor({
    state: "detached",
    timeout: CODE_MS - (clock().getTime() - mintedAt) + STEP_MS,
  });
  const back = await gatewayOf(first, gateway.pid);
  if (await proveCode(first, back.addresses)) {
    failures.push("an expired code: the gateway took it");
  }
  await expectStillWaiting(page, "an expired code");

  const pairAttemptStartedAt = clock().getTime();
  const link = await mintCode(page, "4-pair-new-code");
  const phone: PairedPhone = await pairPhone(link, back.addresses);
  const pairedAt = clock().getTime();
  try {
    await heading(page, PAIRED_CLOSING_HEADING);
    metrics.pairAttemptToPairedMs = Math.max(
      0,
      clock().getTime() - pairAttemptStartedAt
    );
    if ((await appOf(page)).phonePaired !== true) {
      failures.push("paired: /app does not say phonePaired");
    }
    const status = await phone.call("read_life_status");
    metrics.pairToFirstStatusReadMs = Math.max(0, clock().getTime() - pairedAt);
    const found = await phone.call("search", { query: "dinner" });
    // Cross-version shipped iPhone TestFlight MCP compatibility reads on the live packaged host.
    const agents = await phone.call("read_registered_agents", { limit: 100 });
    const people = await phone.call("read_people_and_organizations", {
      limit: 100,
    });
    const instructions = await phone.call("read_instructions", { limit: 100 });
    process.stdout.write(
      `paired over loopback; read_life_status ${status.length} chars; agents ${agents.length}; people ${people.length}; instructions ${instructions.length}; search: ${found.slice(0, 120).replaceAll("\n", " ")}\n`
    );
  } finally {
    await phone.close();
  }
};

await mkdir(shots, { recursive: true });
const address: string = (await readFile(urlFile, "utf-8")).trim();
const { launchTestBrowser } =
  await import("@life/server/src/test-data/test-browser");
const browser: Browser | null = await launchTestBrowser({
  throwOnMissing: true,
});
if (browser === null) {
  throw new Error("No Chromium browser installed for windows-setup E2E");
}
const tab: Page = await browser.newPage({ viewport: SMALL });
tab.context().on("page", () => {
  metrics.windowSwitches += 1;
});
tab.on("pageerror", (error) => {
  failures.push(`page error: ${error.stack ?? error.message}`);
});
try {
  const launchAt = clock().getTime();
  await tab.goto(address);

  // 1. Welcome
  await heading(tab, "Welcome to Life");
  await tab
    .locator(".kv", { hasText: "This PC" })
    .locator("b", { hasNotText: "Reading this PC" })
    .waitFor({ timeout: STEP_MS });
  metrics.launchToFirstActionMs = Math.max(0, clock().getTime() - launchAt);
  await settle(tab, "1-computer");
  await answer(tab, "Start");
  metrics.userInterventions += 1;

  // Identity follows Welcome. Screen access and power are optional settings.
  await heading(tab, "Is this you?");
  await tab.fill("#name", "Avery Sample");
  await tab.locator("#email:visible").waitFor({ timeout: STEP_MS });
  if (await tab.locator("#phone").isVisible())
    failures.push("Phone should start folded");
  await tab.fill("#email", "avery@example.com");
  if (await tab.locator("[data-never-sleep]").count()) {
    failures.push("Identity must not change the computer’s sleep settings");
  }
  await settle(tab, "2-you");
  await answer(tab, "That’s me");
  metrics.userInterventions += 1;

  // 3. How Life thinks: Claude starts, runs with spinner + clock, cancels cleanly -> "Set up Claude later".
  await heading(tab, "Which AI should Life use?");
  await settle(tab, "3-ai");
  let later = tab.locator("[data-defer-ai]");
  await later.waitFor({ state: "visible", timeout: STEP_MS });
  // Exercise both an untouched picker and cancellation after a provider choice.
  if (isPairing === true) {
    await tab.click('[data-ai="claude"]');
    await expectProgressLine(tab, "3-ai");
    await settle(tab, "3-ai-running");
    await tab.waitForFunction(
      () =>
        document.querySelector('[data-cancel="ai"]') !== null ||
        [...document.querySelectorAll("[data-skip]")].some((el) =>
          el.textContent.includes("Set up Claude later")
        ),
      undefined,
      { timeout: STEP_MS }
    );
    const cancel = tab.locator('[data-cancel="ai"]');
    if (await cancel.isVisible()) {
      await cancel.click();
    }
    later = tab.locator("[data-skip]", {
      hasText: "Set up Claude later",
    });
    await later.waitFor({ state: "visible", timeout: STEP_MS });
    await settle(tab, "3-ai-later");
  }
  await later.click();
  metrics.userInterventions += 1;

  // 3b. Screen access follows AI in first-run setup; decline both uses for this automated run.
  await passScreen(tab);

  // 4. Apps and backup come between screen access and Pair. "Set up later" on Sources goes to Backup, which leaves by itself
  // when this PC has no cloud folder.
  await heading(tab, "What should Life read?");
  await settle(tab, "4-apps");
  // Watch before leaving Sources so the auto-minted `pair --link` response on Pair entry can never race ahead of the listener.
  const autoMinted =
    isPairing === true
      ? tab
          .waitForResponse(isPairLinkResponse, { timeout: QR_MS })
          .catch((error: unknown) =>
            error instanceof Error ? error : new Error(String(error))
          )
      : undefined;
  let pairEnteredAt = clock().getTime();
  await tab.click("[data-skip-sources]");
  metrics.userInterventions += 1;
  const phoneStep = tab.locator("h2.q", { hasText: "Now your phone" });
  await phoneStep
    .or(tab.locator("[data-bk], [data-refresh-folders]"))
    .first()
    .waitFor({ state: "visible", timeout: STEP_MS });
  if (!(await phoneStep.isVisible())) {
    await settle(tab, "4-backup");
    pairEnteredAt = clock().getTime();
    await tab.locator("#skip:enabled").click({ timeout: STEP_MS });
    metrics.userInterventions += 1;
  }

  // 5. Connect your phone.
  await heading(tab, "Now your phone");
  metrics.launchToPairStepMs = Math.max(0, clock().getTime() - launchAt);
  await settle(tab, "4-pair");
  if (isPairing === true) {
    if (autoMinted === undefined) {
      throw new Error("4-pair-code: missing auto-mint response listener");
    }
    await pairStep(tab, autoMinted, pairEnteredAt);
  } else {
    // Without `--pair`, "Pair later" is available immediately and ends on "Life is running".
    const pairLater = tab.locator("[data-pair-later]:visible").first();
    await pairLater.waitFor({ state: "visible", timeout: STEP_MS });
    await settle(tab, "4-pair-later");
    await pairLater.click();
  }
  metrics.userInterventions += 1;

  // 6. Closing screen ("Connected — a few things still need you" when paired without AI set up, "Life is running" when pair-later).
  const closingHeading =
    isPairing === true ? PAIRED_CLOSING_HEADING : "Life is running";
  await heading(tab, closingHeading);
  await settle(tab, "5-done");

  // 7. Deferred progressive setup: open each optional flow from the closing screen (or its "More settings" drawer).
  // 7a. Sources (Google refused: this build has no client + planted Gmail source -> wait for poll -> Messaging). History
  // needs a ready Memory AI, deferred here, so it is not asked.
  await openClosingStep(tab, '[data-open-step="sources"]');
  await heading(tab, "What should Life read?");
  await settle(tab, "6-sources");
  // A published build carries Life's real Google client: a click there would start a real sign-in.
  if ((Bun.env.RELEASE ?? "") === "") {
    await tab.click('[data-src="google"]');
    await answer(tab, "Connect Google");
    await tab
      .locator(".irow .why", {
        hasText: "Google sign-in isn’t available in this build",
      })
      .waitFor({ state: "visible", timeout: STEP_MS });
    await settle(tab, "6-sources-google");
    // Refused, Google stays ticked and asked for: Skip is what leaves, back to the closing screen.
    await tab
      .locator("#go:enabled", { hasText: "Connect Google" })
      .waitFor({ timeout: STEP_MS });
    await tab.click("[data-skip-sources]");
    await heading(tab, closingHeading);
    await openClosingStep(tab, '[data-open-step="sources"]');
    await heading(tab, "What should Life read?");
  }
  const planted = await tab.evaluate(async (): Promise<string> => {
    const reply = await fetch("/run", {
      body: JSON.stringify({
        args: ["settings", "set", "sources", '["gmail"]', "--setup"],
      }),
      headers: {
        authorization: `Bearer ${sessionStorage.getItem("key")}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
    return await reply.text();
  });
  if (!/exit: 0\s*$/u.test(planted)) {
    throw new Error(`planting the Gmail source failed: ${planted}`);
  }
  // Wait for the page's 3 s poll to observe the planted Gmail source (footer flips from Skip/Connect to Continue
  // or "Continue, finish 1 later") so `nextStep()` transitions into Messaging instead of closing early.
  const continueSources = /^Continue(?:, finish \d+ later)?$/u;
  await tab
    .locator("#go", { hasText: continueSources })
    .waitFor({ state: "visible", timeout: STEP_MS });
  await answer(tab, continueSources);
  await passMessaging(tab);

  await heading(tab, closingHeading);

  // 7b. Voice & languages (works on both local-speech builds and cloud-only builds; skip back to closing screen).
  await openClosingStep(tab, '[data-open-step="langs"]');
  await heading(tab, "Which languages are spoken around you?");
  const cloudSpeechBtn = tab.locator('[data-speech="mai"]');
  if (await cloudSpeechBtn.isVisible()) {
    await cloudSpeechBtn.click();
    await tab
      .locator('[data-speech="mai"][aria-pressed="true"]')
      .waitFor({ timeout: STEP_MS });
  }
  await settle(tab, "8-langs");
  await tab.locator("[data-skip]").first().click();
  await heading(tab, closingHeading);

  // 7c. Encrypted backup: no folder is picked for him, so the answer stays off and Skip in the foot leaves.
  await openClosingStep(tab, '[data-open-step="backup"]');
  await heading(tab, "Where should Life keep a copy?");
  await settle(tab, "9-backup");
  if (await tab.locator("[data-refresh-folders]").isVisible()) {
    if (await tab.locator("#go").isVisible())
      failures.push("No backup destination yet, but a save action is visible");
  } else {
    await tab
      .locator("#go:disabled", { hasText: "Back up here" })
      .waitFor({ timeout: STEP_MS });
  }
  await tab.locator("#skip:enabled").click({ timeout: STEP_MS });
  await heading(tab, closingHeading);

  // 7d. Custom web address (Settings-only, reachable via Web address chip).
  await openClosingStep(
    tab,
    '[data-web="open"], [data-open-step="address"]',
    "Your Life’s web address"
  );
  await heading(tab, "Your Life’s web address");
  await settle(tab, "10-address");
  // Its random name is kept and asked for; it comes by itself once a real phone confirms this PC, which none does here.
  await answer(tab, "Continue");
  await answer(tab, "Done");
  await heading(tab, closingHeading);

  // 7e. Teach Life your voice, as the tray opens it. Languages were skipped: it says what comes first, and he can leave.
  await tab.goto("about:blank");
  await tab.goto(setupPageUrlOf(address, "voice"));
  await heading(tab, "Set up voice transcription first");
  await settle(tab, "11-voice");
  await tab.locator("#skip:enabled").click({ timeout: STEP_MS });
  await heading(tab, closingHeading);
} catch (error) {
  await saveShot(tab, "failed.png").catch(() => undefined);
  failures.push(
    `stopped: ${error instanceof Error ? error.message : String(error)}`
  );
} finally {
  await browser.close();
}
if (failures.length > 0) {
  throw new Error(`Windows setup page:\n  ${failures.join("\n  ")}`);
}
process.stdout.write(
  `Windows setup page: every step drawn, settled and screenshotted\nmetrics=${JSON.stringify(metrics)}\n`
);
