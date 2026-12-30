import { afterAll, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

import { z } from "zod";

import type { TestPage } from "./test-browser";
import { findTestBrowserExecutable, launchTestBrowser } from "./test-browser";
import { isElementVisibleExpr } from "./test-browser-locator";

test("findTestBrowserExecutable finds standard Linux Chrome/Chromium paths when no Life or desktop sign-in browser exists", () => {
  expect(
    findTestBrowserExecutable({
      exists: (path) => path === "/usr/bin/google-chrome",
      platform: "linux",
    })
  ).toBe("/usr/bin/google-chrome");

  expect(
    findTestBrowserExecutable({
      exists: (path) => path === "/usr/bin/chromium",
      platform: "linux",
    })
  ).toBe("/usr/bin/chromium");

  expect(
    findTestBrowserExecutable({
      exists: () => false,
      platform: "linux",
    })
  ).toBeUndefined();

  expect(
    findTestBrowserExecutable({
      exists: (path) => path === "/usr/bin/google-chrome",
      platform: "darwin",
    })
  ).toBeUndefined();
});

test("isElementVisibleExpr treats a closed <details> itself as visible while hiding its non-summary children", () => {
  class FakeElement {
    checkVisibility() {
      return true;
    }
    closest(_selector: string): FakeElement | null {
      return null;
    }
    getBoundingClientRect() {
      return { height: 24, width: 120 };
    }
    parentElement: FakeElement | null = null;
  }
  const evalVisible = (el: unknown): boolean =>
    z.boolean().parse(
      runInNewContext(`(${isElementVisibleExpr})(el)`, {
        Element: FakeElement,
        el,
        getComputedStyle: () => ({ display: "block", visibility: "visible" }),
      })
    );

  const makeEl = (
    overrides: Partial<{
      closest: (selector: string) => FakeElement | null;
      parentElement: FakeElement | null;
    }>
  ) => Object.assign(new FakeElement(), overrides);

  const closedDetails = makeEl({
    closest: (selector) =>
      selector === "details:not([open])" ? closedDetails : null,
  });
  const summary = makeEl({
    closest: (selector) =>
      selector === "summary"
        ? summary
        : selector === "details:not([open])"
          ? closedDetails
          : null,
    parentElement: closedDetails,
  });
  const hiddenChild = makeEl({
    closest: (selector) =>
      selector === "details:not([open])" ? closedDetails : null,
    parentElement: closedDetails,
  });
  const nestedDetails = makeEl({
    closest: (selector) =>
      selector === "details:not([open])" ? nestedDetails : null,
    parentElement: closedDetails,
  });

  expect(evalVisible(closedDetails)).toBe(true);
  expect(evalVisible(summary)).toBe(true);
  expect(evalVisible(hiddenChild)).toBe(false);
  expect(evalVisible(nestedDetails)).toBe(false);
});

const browser = await launchTestBrowser({
  throwOnMissing: process.env.GITHUB_ACTIONS === "true",
});
afterAll(() => browser?.close());
const testWithBrowser = browser === null ? test.skip : test;

const pageOf = async (html: string): Promise<TestPage> => {
  if (browser === null) {
    throw new Error("No test browser");
  }
  const page = await browser.newPage({ viewport: { height: 400, width: 400 } });
  page.setDefaultTimeout(300);
  await page.evaluate((body: string) => {
    document.body.innerHTML = body;
  }, html);
  return page;
};

testWithBrowser(
  "a click never reaches a covered button, and lands once the cover is gone",
  async () => {
    const page = await pageOf(
      `<button id="go" onclick="this.textContent = 'clicked'">Go</button><div id="cover" style="position:fixed;inset:0"></div>`
    );
    const go = page.locator("#go");
    await expect(go.click()).rejects.toThrow("covered by <div id=cover>");
    expect(await go.textContent()).toBe("Go");
    const later = go.click({ timeout: 5000 });
    await page.evaluate(() => document.querySelector("#cover")?.remove());
    await later;
    expect(await go.textContent()).toBe("clicked");
    await page.close();
  }
);

testWithBrowser(
  "reading a missing control or picking a missing option fails",
  async () => {
    const page = await pageOf("<select><option>One</option></select>");
    await expect(page.locator("#gone").isEnabled()).rejects.toThrow(
      "timed out"
    );
    await expect(page.locator("#gone").isChecked()).rejects.toThrow(
      "timed out"
    );
    await expect(page.locator("select").selectOption("Two")).rejects.toThrow(
      "no option"
    );
    await page.close();
  }
);

testWithBrowser("a field nobody can type in is never filled", async () => {
  const page = await pageOf(
    `<input id="off" disabled><input id="fixed" readonly><input id="on">`
  );
  await expect(page.locator("#off").fill("a")).rejects.toThrow("edited");
  await expect(page.locator("#fixed").fill("a")).rejects.toThrow("edited");
  await page.locator("#on").fill("a");
  expect(await page.locator("#on").inputValue()).toBe("a");
  await page.close();
});

testWithBrowser("a window the page opens is reported", async () => {
  const page = await pageOf(
    `<button onclick="window.open('about:blank')">Open</button>`
  );
  const opened = Promise.withResolvers<string>();
  page.context().on("page", () => {
    opened.resolve("opened");
  });
  await page.locator("button").click();
  expect(await opened.promise).toBe("opened");
  await page.close();
});

testWithBrowser("the address follows what the page did to it", async () => {
  const page = await pageOf("");
  const server = Bun.serve({
    fetch: () =>
      new Response("<script>history.replaceState(null, '', '/kept')</script>", {
        headers: { "content-type": "text/html" },
      }),
    hostname: "127.0.0.1",
    port: 0,
  });
  try {
    await page.goto(`${server.url.origin}/asked#secret`, { timeout: 5000 });
    expect(page.url()).toBe(`${server.url.origin}/kept`);
  } finally {
    await page.close();
    await server.stop(true);
  }
});

testWithBrowser(
  "ambiguous locators fail strict mode instead of picking the first match",
  async () => {
    const page = await pageOf(
      `<button class="dup">One</button><button class="dup">Two</button><input class="in"><input class="in">`
    );
    await expect(page.locator(".dup").click()).rejects.toThrow(
      "strict mode violation"
    );
    await expect(page.locator(".dup").textContent()).rejects.toThrow(
      "strict mode violation"
    );
    await expect(page.locator(".in").fill("x")).rejects.toThrow(
      "strict mode violation"
    );
    await expect(page.locator(".dup").waitFor()).rejects.toThrow(
      "strict mode violation"
    );
    expect(await page.locator(".dup").first().textContent()).toBe("One");
    await page.close();
  }
);
