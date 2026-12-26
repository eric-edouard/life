import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { setupPageUrlOf } from "../../apps/server/src/host/platform/children";
import { hostPlatformFor } from "../../apps/server/src/host/platform/host-platform";
import {
  MAC_ONLY,
  STEPS,
} from "../../apps/server/src/host/windows/setup/setup-state.js";
import { createStepsUI } from "../../apps/server/src/host/windows/setup/setup-steps.js";
import {
  ALL_SETUP_PAGES,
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
  expect(pageMismatchOf(ALL_SETUP_PAGES, cases)).toStrictEqual({
    notInCatalog: [],
    notInSwift: [],
  });
  // First-run is the minimal seven-page catalog flow (plus the closing screen); optional connections are outside first-run,
  // and `far` stays inline inside the source-connection flow (neither first-run nor a direct outside target).
  const firstRun: readonly string[] = SETUP_CATALOG.firstRunPages;
  expect(firstRun).toStrictEqual([
    "computer",
    "full_disk_access",
    "computer_screen",
    "unlock",
    "you",
    "ai",
    "pair",
  ]);
  for (const outsideOnly of [
    "langs",
    "sources",
    "messaging",
    "backup",
    "address",
    "power",
    "agents",
    "voice",
  ] as const) {
    expect(firstRun).not.toContain(outsideOnly);
    expect(SETUP_CATALOG.outsidePages).toContain(outsideOnly);
  }
  expect(firstRun).not.toContain("far");
  expect(SETUP_CATALOG.outsidePages).not.toContain("far");
  expect(ALL_SETUP_PAGES).toContain("far");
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

// Page names alone: what a page holds (its controls, words and failures) is compared by no test.
test("setup-page-names: every page name of the catalog is drawn on Windows, or listed as the Mac's alone with its reason", (): void => {
  const drawn = Object.keys(createStepsUI({}));
  for (const page of ALL_SETUP_PAGES) {
    expect([page, drawn.includes(page)]).toEqual([page, !MAC_ONLY.has(page)]);
  }
  const pages: readonly string[] = ALL_SETUP_PAGES;
  for (const [page, reason] of MAC_ONLY) {
    expect([page, pages.includes(page), reason.length > 0]).toEqual([
      page,
      true,
      true,
    ]);
  }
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
