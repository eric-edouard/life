import "./only-in-tests";
// Setup's page in a test browser: its 3-second reads come ten times sooner, every other timer keeps its length.
import type {
  TestBrowser,
  TestBrowserContextOptions,
  TestPage,
} from "./test-browser";

/** Long enough for one of the page's reads to come due, with room for a slow machine. */
export const PAST_ONE_READ_MS = 900;

export const newSetupPage = async (
  browser: TestBrowser,
  options?: TestBrowserContextOptions,
  initialStep: string | null = null
): Promise<TestPage> => {
  const page = await browser.newPage(options);
  // Each browser stands for a separate computer. Preserve its cursor across page reloads.
  let step = initialStep;
  await page.route("**/setup-cursor", (route) => {
    if (route.request().method() === "POST") {
      const body: unknown = route.request().postDataJSON();
      if (
        typeof body !== "object" ||
        body === null ||
        !("step" in body) ||
        !(typeof body.step === "string" || body.step === null)
      ) {
        return route.fulfill({ status: 400 });
      }
      step = body.step;
    }
    return route.fulfill({ json: { step } });
  });
  await page.addInitScript(() => {
    const after = globalThis.setTimeout;
    Object.assign(globalThis, {
      setTimeout: (run: () => void, ms?: number) =>
        after(run, ms === 3000 ? 300 : ms),
    });
  });
  return page;
};
