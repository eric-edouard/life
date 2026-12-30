import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

import { z } from "zod";

import { findTestBrowserExecutable } from "./test-browser";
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
