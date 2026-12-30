import { expect, test } from "bun:test";

import { findTestBrowserExecutable } from "./test-browser";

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
