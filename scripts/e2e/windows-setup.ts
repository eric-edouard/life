import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { parseScriptArgs } from "../shared/script-cli";

// Windows setup's page, driven in Chromium on a disposable Windows runner with synthetic data (plan
// 2026-12-19-windows-device-free, M3): every step in order, "Set up Claude later", cloud speech, Google's no-client
// state, the closing screen. Each step is screenshotted at 1280×800 and 2560×1440 once it settles, and fails on what
// the pilot met on real PCs: an element stuck at opacity 0, anything clipped sideways, "How far back" without its
// choices, a long step with no progress line. Usage: `bun scripts/e2e/windows-setup.ts <setup.url> <screenshots dir>`
// (the installed supervisor writes `setup.url`). Never run against a real person's Life.

const USAGE =
  "Usage on a disposable runner: bun scripts/e2e/windows-setup.ts <setup.url> <screenshots dir>";
const {
  positionals: [urlFile, shots],
} = parseScriptArgs({ allowPositionals: true, usage: USAGE });
if (!(urlFile && shots) || Bun.env.GITHUB_ACTIONS !== "true") {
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

/** How much of an element's text names it in a finding. */
const NAME_CHARS = 40;

const failures: string[] = [];

/** What the pilot met, read in the page: visible elements at opacity 0, the page or an element clipped sideways. */
const layoutProblemsOf = (page: Page): Promise<string[]> =>
  page.evaluate((chars: number): string[] => {
    const width = document.documentElement.clientWidth;
    const problems: string[] = [];
    const nameOf = (el: Element): string =>
      `<${el.tagName.toLowerCase()} class="${el.getAttribute("class") ?? ""}"> "${(el.textContent ?? "").trim().slice(0, chars)}"`;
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
  await page.evaluate(
    (ms: number): Promise<unknown> =>
      Promise.race([
        Promise.all(
          document
            .getAnimations()
            .filter(
              (a) =>
                a.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY
            )
            // A cancelled entrance (the page drops it at 0.7 s, or redraws) is settled too.
            .map((a) => a.finished.catch(() => a))
        ),
        // In the page: no Bun here.
        new Promise((done) => {
          setTimeout(done, ms);
        }),
      ]),
    ENTRANCE_MS
  );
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
  const clock = page.locator(".steps li.now .clock");
  await page.waitForFunction(
    () =>
      document.querySelector(".steps li.now .clock, .steps li.bad") !== null,
    undefined,
    { timeout: STEP_MS }
  );
  if (!(await clock.isVisible())) {
    process.stdout.write(
      `${where}: the line failed at once, no progress to check\n`
    );
    return;
  }
  const before = await clock.textContent();
  await Bun.sleep(CLOCK_MS);
  const after = await clock.textContent();
  const spins = await page.locator(".steps li.now .spin").isVisible();
  if (!spins || before === after) {
    failures.push(
      `${where}: the running line shows no live progress (clock ${before} then ${after})`
    );
  }
};

await mkdir(shots, { recursive: true });
const address: string = (await readFile(urlFile, "utf8")).trim();
const browser: Browser = await chromium.launch({
  channel: "chrome",
  headless: true,
});
const tab: Page = await browser.newPage({ viewport: SMALL });
tab.on("pageerror", (error) => {
  failures.push(`page error: ${error.message}`);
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
        el.textContent?.includes("Set up Claude later")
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

  // Google with no client in this build: its row says so. Google is the one source Windows offers, so "How far back"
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
    return reply.text();
  });
  if (!/exit: 0\s*$/u.test(planted)) {
    throw new Error(`planting the Gmail source failed: ${planted}`);
  }
  await answer(tab, /^Continue/u);

  await heading(tab, "How far back should Life read?");
  await tab.waitForFunction(
    () =>
      [...document.querySelectorAll("[data-far]")].filter((el) =>
        el.textContent?.trim()
      ).length >= 2,
    undefined,
    { timeout: STEP_MS }
  );
  await settle(tab, "6-far");
  await answer(tab, /^Read /u);

  await heading(tab, "Where should Life keep a copy?");
  await settle(tab, "7-backup");
  await answer(tab, "Skip for now");

  // Pairing is M4's (a loopback phone): here the step draws, and its "pair later" ends setup on the closing screen.
  await heading(tab, "Now your iPhone");
  await settle(tab, "8-pair");
  const pairLater = tab.locator("[data-pair-later]");
  await pairLater.waitFor({ state: "visible", timeout: PAIR_LATE_MS });
  await settle(tab, "8-pair-late");
  await pairLater.click();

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
