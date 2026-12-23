import "./only-in-tests";
// Setup's page in a test browser: its 3-second reads come ten times sooner, every other timer keeps its length.
import type { Browser, BrowserContextOptions, Page } from "playwright-core";

/** Long enough for one of the page's reads to come due, with room for a slow machine. */
export const PAST_ONE_READ_MS = 900;

export const newSetupPage = async (
  browser: Browser,
  options?: BrowserContextOptions
): Promise<Page> => {
  const page = await browser.newPage(options);
  await page.addInitScript(() => {
    const after = globalThis.setTimeout;
    Object.assign(globalThis, {
      setTimeout: (run: () => void, ms?: number) =>
        after(run, ms === 3000 ? 300 : ms),
    });
  });
  return page;
};
