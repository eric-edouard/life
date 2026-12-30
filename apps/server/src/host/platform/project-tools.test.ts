import { expect, test } from "bun:test";

import { installedBrowserReadiness } from "./project-tools";

test("installedBrowserReadiness treats dev checkout as idle without requiring an attached personal browser", () => {
  expect(installedBrowserReadiness()).toBe("idle");
});
