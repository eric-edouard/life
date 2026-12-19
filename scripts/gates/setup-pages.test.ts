import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { hostPlatformFor } from "../../apps/server/src/host/platform/host-platform";
import { setupPageUrlOf } from "../../apps/server/src/host/windows/children";
import { STEPS } from "../../apps/server/src/host/windows/setup/setup-state.js";
import {
  SETUP_CATALOG,
  SETUP_PAGES,
} from "../../apps/server/src/wire/settings/mac-step-catalog";

/** The cases of Swift's `SetupStep`, as written in its source. Pure. */
const swiftCasesOf = (source: string) =>
  [
    ...(
      source.split("public enum SetupStep")[1]?.split("public static")[0] ?? ""
    ).matchAll(/^\s+case (\w+)(?:\s*=\s*"([^"]+)")?/gmu),
  ].map((m) => m[2] ?? m[1] ?? "");

/** What differs between the catalog's pages and Swift's cases, both ways: empty lists when each has the other's. Pure. */
const pageMismatchOf = (
  pages: readonly string[],
  cases: readonly string[]
) => ({
  notInCatalog: cases.filter((c) => !pages.includes(c)),
  notInSwift: pages.filter((p) => !cases.includes(p)),
});

const swift = readFileSync(
  new URL(
    "../../apps/mac/Sources/LifeAppCore/SetupRules.swift",
    import.meta.url
  ),
  "utf8"
);

test("setup-page-parity: the catalog's pages are exactly Swift's SetupStep cases; Windows targets are exactly its supported pages", (): void => {
  const cases = swiftCasesOf(swift);
  expect(cases.length).toBeGreaterThan(0);
  expect(pageMismatchOf(SETUP_CATALOG.pages, cases)).toStrictEqual({
    notInCatalog: [],
    notInSwift: [],
  });
  expect(
    SETUP_CATALOG.outsidePages.filter(
      (p) => !(SETUP_CATALOG.pages as readonly string[]).includes(p)
    )
  ).toStrictEqual([]);
  expect(
    SETUP_PAGES.filter((p) => hostPlatformFor(true).setupPage(p)).toSorted()
  ).toStrictEqual(SETUP_PAGES.filter((p) => STEPS.includes(p)).toSorted());
  expect(setupPageUrlOf("http://127.0.0.1:1/#key", "backup")).toBe(
    "http://127.0.0.1:1/#key&step=backup"
  );
  expect(setupPageUrlOf("http://127.0.0.1:1/#key")).toBe(
    "http://127.0.0.1:1/#key"
  );
});

test("setup-page-parity rejects a page on one side only, either way", (): void => {
  const cases = swiftCasesOf(
    "public enum SetupStep: String {\n    case computer\n    case extra\n    public static func x() {}"
  );
  expect(cases).toStrictEqual(["computer", "extra"]);
  expect(pageMismatchOf(["computer", "phone"], cases)).toStrictEqual({
    notInCatalog: ["extra"],
    notInSwift: ["phone"],
  });
});
