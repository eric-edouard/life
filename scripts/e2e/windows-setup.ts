import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import type { Browser, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import type { PairedPhone } from "./pair-fixture";
import { pairPhone, proveCode, readGateway } from "./pair-fixture";

// Windows setup's page, driven in Chromium on a disposable Windows runner with synthetic data (plan
// 2026-12-19-windows-device-free, M3): every step in order, "Set up Claude later", cloud speech, Google's no-client
// state, the closing screen. Each step is screenshotted at 1280×800 and 2560×1440 once it settles, and fails on what
// the pilot met on real PCs: an element stuck at opacity 0, anything clipped sideways, "How far back" without its
// choices, a long step with no progress line. Usage: `bun scripts/e2e/windows-setup.ts <setup.url> <screenshots dir>`
// (the installed supervisor writes `setup.url`). With `--pair` (M4) the pairing step pairs a loopback phone
// (`pair-fixture.ts`) instead of "pair later": see `pairStep`. Never run against a real person's Life.

const USAGE =
  "Usage on a disposable runner: bun scripts/e2e/windows-setup.ts <setup.url> <screenshots dir> [--pair]";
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
/** The longest entrance a step plays, and the pause for a resize to lay out. */
const ENTRANCE_MS = 2000;
const LAYOUT_MS = 300;
/** Long enough for a step's clock (it ticks every second) to move. */
const CLOCK_MS = 2200;

/** How long a tap on "Show the code" may take to draw the QR and the code: the pilot never got them. */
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
      `<${el.tagName.toLowerCase()} class="${el.getAttribute("class")}"> "${el.textContent.trim().slice(0, chars)}"`;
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
      if (Number(style.opacity) === 0) {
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
  await page.screenshot({ fullPage: true, path: join(shots, file) });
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

/** The page's `/run` of `pair --link` on a tap of `[data-code]`: its link, once the QR and the code show within `QR_MS`. */
const mintCode = async (page: Page, where: string): Promise<string> => {
  const minted = page.waitForResponse(
    (r) =>
      r.url().endsWith("/run") &&
      (r.request().postData() ?? "").includes('"pair","--link"'),
    { timeout: QR_MS }
  );
  const tapped = clock().getTime();
  await page.locator("[data-code]").first().click();
  const said = await (await minted).text();
  const link = /life:\/\/pair\?\S+/u.exec(said)?.[0];
  if (link === undefined) {
    throw new Error(
      `${where}: no pairing link from pair --link (the pilot's "error on the pairing"): ${said.replaceAll(/phoneProof=[\w-]+/gu, "phoneProof=…").slice(-400)}`
    );
  }
  await page
    .locator("#qr svg")
    .waitFor({
      state: "visible",
      timeout: QR_MS - (clock().getTime() - tapped),
    })
    .catch(async () => {
      const why = await page.locator(".why").allTextContents();
      throw new Error(
        `${where}: no QR within ${QR_MS / 1000} s of the tap; the page says: ${why.join(" | ")}`
      );
    });
  const code = await page.locator(".code b").textContent();
  if (code === null || !link.includes(`code=${code}`)) {
    throw new Error(`${where}: the code shown (${code}) is not the QR's`);
  }
  process.stdout.write(
    `${where}: QR and code drawn ${clock().getTime() - tapped} ms after the tap\n`
  );
  return link;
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

/** The closing screen must not show: a failed pairing leaves the page waiting. */
const expectStillWaiting = async (page: Page, where: string) => {
  if (await page.locator("h2.q", { hasText: "Life is set up" }).isVisible()) {
    failures.push(`${where}: the closing screen showed with no phone paired`);
  }
  if ((await appOf(page)).phonePaired !== false) {
    failures.push(`${where}: /app says a phone is paired`);
  }
};

/**
 * M4's pairing, with `life.exe` blocked from the internet: the code from the page within `QR_MS`; a stopped gateway
 * fails the phone cleanly and the page keeps waiting, then says "Not paired yet"; the code, expired, is refused; a new
 * code pairs the loopback phone through the sign-in, `phonePaired` flips and the closing screen shows; then one read
 * and one `search` (the compiled search worker, #2693) over `/mcp`.
 */
const pairStep = async (page: Page): Promise<void> => {
  const first = await mintCode(page, "8-pair-code");
  const mintedAt = clock().getTime();
  await settle(page, "8-pair-code");
  const gateway = await gatewayOf(first);
  process.stdout.write(
    `gateway ${gateway.pid}: ${gateway.addresses.length} direct addresses\n`
  );

  // A stopped gateway: killed outright, then dialed where it was before the supervisor starts another.
  const kill = execSyncResult(["taskkill", "/F", "/PID", String(gateway.pid)], {
    timeout: 10_000,
  });
  if (kill.code !== 0) {
    failures.push(`a stopped gateway: taskkill exited ${kill.code}`);
  }
  const refused = await proveCode(first, gateway.addresses).then(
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
  await settle(page, "8-pair-not-paired");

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

  const link = await mintCode(page, "8-pair-new-code");
  const phone: PairedPhone = await pairPhone(link, back.addresses);
  try {
    await heading(page, "Life is set up");
    if ((await appOf(page)).phonePaired !== true) {
      failures.push("paired: /app does not say phonePaired");
    }
    const status = await phone.call("read_life_status");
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
const browser: Browser = await chromium.launch({
  channel: "chrome",
  headless: true,
});
const tab: Page = await browser.newPage({ viewport: SMALL });
tab.on("pageerror", (error) => {
  failures.push(`page error: ${error.stack ?? error.message}`);
});
try {
  await tab.goto(address);

  await heading(tab, "Welcome to Life");
  await tab
    .locator(".kv b", { hasNotText: "Reading this PC" })
    .waitFor({ timeout: STEP_MS });
  await settle(tab, "1-computer");
  await answer(tab, "Start");

  await heading(tab, "Is this you?");
  await tab.fill("#name", "Avery Sample");
  await tab.fill("#email", "avery@example.com");
  await settle(tab, "2-you");
  await answer(tab, "That’s me");

  // Claude: Life starts on it, then its install and sign-in lines run, each with a spinner and a clock.
  await heading(tab, "Which AI should Life use for memory?");
  await settle(tab, "3-ai");
  await tab.click('[data-ai="claude"]');
  await expectProgressLine(tab, "3-ai");
  await settle(tab, "3-ai-running");
  // Cancelled while it runs, or failed by itself, the step offers "Set up Claude later".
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
  const later = tab.locator("[data-skip]", {
    hasText: "Set up Claude later",
  });
  await later.waitFor({ state: "visible", timeout: STEP_MS });
  await settle(tab, "3-ai-later");
  await later.click();

  // Cloud speech: no model to download. Without an OpenRouter key its answer is "Skip for now".
  await heading(tab, "Which languages are spoken around you?");
  // This build has local speech (`LIFE_WINDOWS_LOCAL_SPEECH=1`), so the choice is there.
  await tab.click('[data-speech="mai"]');
  await tab
    .locator('[data-speech="mai"][aria-pressed="true"]')
    .waitFor({ timeout: STEP_MS });
  await settle(tab, "4-langs");
  await tab.click("[data-skip]");

  // Google with no client in this build: its row says so. "How far back"
  // gets its choices from a planted Gmail source (setup's own `settings set sources`): Google on, no account signed in.
  await heading(tab, "What should Life read?");
  await settle(tab, "5-sources");
  await tab.click('[data-src="google"]');
  await answer(tab, "Connect 1");
  await tab
    .locator(".irow .why", { hasText: "no Google client" })
    .waitFor({ state: "visible", timeout: STEP_MS });
  await settle(tab, "5-sources-google");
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
  await answer(tab, /^(Continue|Skip for now)/u);

  await heading(tab, "How far back should Life read?");
  await tab.waitForFunction(
    () =>
      [...document.querySelectorAll("[data-far]")].filter(
        (el) => el.textContent.trim() !== ""
      ).length >= 2,
    undefined,
    { timeout: STEP_MS }
  );
  await settle(tab, "6-far");
  await answer(tab, /^Read /u);

  await heading(tab, "Where should Life keep a copy?");
  await settle(tab, "7-backup");
  await answer(tab, "Skip for now");

  await heading(tab, "Your web address");
  await tab
    .getByRole("button", { name: "Keep random address" })
    .waitFor({ timeout: STEP_MS });
  await settle(tab, "7-address");
  // Stay offline. Save a local choice before proof, then return and switch back to random.
  await tab.locator("#web-name").fill("garden-path");
  await tab.getByRole("button", { name: "Save for pairing" }).click();
  await heading(tab, "Now your iPhone");
  await tab.locator("#back").click();
  await heading(tab, "Your web address");
  await tab
    .getByText("garden-path.hostedbyme.app", { exact: true })
    .waitFor({ timeout: STEP_MS });
  await tab.getByRole("button", { name: "Use a random name" }).click();

  await heading(tab, "Now your iPhone");
  await settle(tab, "8-pair");
  if (isPairing === true) {
    await pairStep(tab);
  } else {
    // Without `--pair`, "pair later" ends setup on the closing screen.
    const pairLater = tab.locator("[data-pair-later]");
    await pairLater.waitFor({ state: "visible", timeout: PAIR_LATE_MS });
    await settle(tab, "8-pair-late");
    await pairLater.click();
  }

  await heading(tab, "Life is set up");
  await settle(tab, "9-done");
} catch (error) {
  await tab
    .screenshot({ fullPage: true, path: join(shots, "failed.png") })
    .catch(() => undefined);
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
  "Windows setup page: every step drawn, settled and screenshotted\n"
);
