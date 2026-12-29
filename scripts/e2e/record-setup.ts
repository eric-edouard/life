import { readFile, mkdir, writeFile } from "node:fs/promises";

import { chromium } from "playwright-core";
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true")
  throw Error("Disposable Windows runner only");
const [, , url, dir] = process.argv;
const address = (await readFile(url!, "utf8")).trim();
if (new URL(address).hostname !== "127.0.0.1")
  throw Error("Expected local setup");
await mkdir(dir!, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const viewport = { width: 1280, height: 800 };
const page = await browser.newPage({
  viewport,
  recordVideo: { dir: dir!, size: viewport },
});
page.setDefaultTimeout(75000);
const start = Date.now();
const events = [
  process.env.GITHUB_SHA,
  "Installed Windows, offline, pairing QR and code masked",
];
const note = (s: string) =>
  events.push(((Date.now() - start) / 1000).toFixed(1) + " " + s);
const show = async (label: string) => {
  await page.locator("h2.q", { hasText: label }).first().waitFor();
  note(label);
  await page.waitForTimeout(3300);
};
const click = async (selector: string) => {
  const button = page.locator(selector).first();
  await button.hover();
  await page.waitForTimeout(400);
  note("Click " + (await button.innerText()).slice(0, 55));
  await button.click();
};
try {
  await page.goto(address);
  await page.addStyleTag({
    content:
      "#qr,.code-row b {visibility:hidden!important} .qrw:has(#qr) {background:#7773}",
  });
  await show("Welcome to Life");
  await click("#go:enabled");
  await show("Is this you?");
  await page.fill("#name", "Avery Sample");
  await page.waitForTimeout(1200);
  await click("#go:enabled");
  await show("Which AI should Life use?");
  await click("[data-defer-ai]");
  await show("What should Life read?");
  const go = page.locator("#go:visible");
  if (
    (await go.isVisible()) &&
    /^(Continue|Skip for now)/.test(await go.innerText())
  ) {
    await click("#go:enabled");
    await show("Any messaging apps?");
    await click("#go:enabled:visible, #skip:enabled:visible");
  } else await click("[data-skip-sources]");
  await page
    .locator("h2.q", {
      hasText: /Where should Life keep a copy|Now your phone/,
    })
    .first()
    .waitFor();
  await page.waitForTimeout(3500);
  if (
    !(await page.locator("[data-pair-later]:visible").count()) &&
    (await page
      .locator("h2.q", { hasText: "Where should Life keep a copy" })
      .count())
  )
    await click("#skip:visible:enabled");
  await show("Now your phone");
  await click("[data-pair-later]:visible");
  await show("Life is running");
  await page.waitForTimeout(2500);
} catch {
  note(
    "Stopped on " +
      (await page
        .locator("h2.q")
        .first()
        .textContent({ timeout: 2000 })
        .catch(() => "no heading"))
  );
  process.exitCode = 1;
} finally {
  await page.close();
  await browser.close();
  await writeFile(dir + "/steps.txt", events.join("\n"));
}
