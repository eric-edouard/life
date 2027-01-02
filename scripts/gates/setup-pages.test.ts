import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { setupPageUrlOf } from "../../apps/server/src/host/platform/children";
import { hostPlatformFor } from "../../apps/server/src/host/platform/host-platform";
import { isSetupCursor } from "../../apps/server/src/host/windows/setup-cursor";
import {
  FIRST_RUN_STEPS,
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
  // Guided order and explicit visits overlap. History stays inside the connection flow.
  const firstRun: readonly string[] = SETUP_CATALOG.firstRunPages;
  expect(firstRun).toStrictEqual([
    "computer",
    "permissions",
    "ai",
    "computer_screen",
    "sources",
    "messaging",
    "far",
    "backup",
    "pair",
    "unlock",
  ]);
  for (const outsideOnly of [
    "langs",
    "address",
    "power",
    "agents",
    "voice",
  ] as const) {
    expect(firstRun).not.toContain(outsideOnly);
    expect(SETUP_CATALOG.outsidePages).toContain(outsideOnly);
  }
  expect(new Set(ALL_SETUP_PAGES).size).toBe(ALL_SETUP_PAGES.length);
  // A page added here that needs Life started must be one Windows' saved place accepts.
  expect(
    firstRun
      .slice(firstRun.indexOf("ai") + 1)
      .filter((page) => !MAC_ONLY.has(page) && !isSetupCursor(page))
  ).toEqual([]);
  for (const page of [
    "computer_screen",
    "sources",
    "messaging",
    "backup",
    "unlock",
  ] as const) {
    expect(SETUP_CATALOG.outsidePages).toContain(page);
  }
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

test("desktop first run shares the same decisions and leaves power out of identity", () => {
  expect(FIRST_RUN_STEPS).toEqual(
    SETUP_CATALOG.firstRunPages.filter(
      (id) => id !== "permissions" && id !== "unlock"
    )
  );
  const source = (path: string) =>
    readFileSync(new URL(`../../apps/${path}`, import.meta.url), "utf8");
  const windows = [
    source("server/src/host/windows/setup/setup-steps.js"),
    source("server/src/host/windows/setup/setup-steps-done.js"),
    source("server/src/host/windows/setup/index.html"),
  ].join("\n");
  for (const [view, words] of [
    ["Computer", ["Welcome to Life", "Share setup progress", "PostHog EU"]],
    [
      "You",
      [
        "Is this you?",
        "Email (optional)",
        "Add phone number (optional)",
        "Life uses your name, email and phone to know which messages and mail are yours.",
      ],
    ],
    ["AI", ["Which AI should Life use?", "Edit details", "Set up later"]],
    ["Pair", ["Now your phone", "Pair later", "Need the phone app?"]],
  ] as const) {
    const mac = source(`mac/Sources/LifeApp/SetupSteps/${view}Step.swift`);
    for (const word of words) {
      expect(mac).toContain(word);
      expect(windows).toContain(word);
    }
  }
  expect(source("mac/Sources/LifeApp/SetupSteps/YouStep.swift")).not.toMatch(
    /neverSleep|keepsAwake|always on/i
  );
  for (const init of [
    source("mac/Sources/LifeAppCore/SetupAI.swift"),
    source("server/src/host/windows/setup/setup-state.js"),
  ]) {
    expect(init).toMatch(/"--never-sleep",\s*"false"/);
  }
});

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
