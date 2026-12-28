import { expect, test } from "bun:test";

import { platformParityIssuesOf } from "./platform-parity";

test("passes when no platform-specific files changed", () => {
  expect(
    platformParityIssuesOf(
      ["apps/server/src/core/paths.ts", "scripts/gates/changed-lint.ts"],
      ""
    )
  ).toEqual([]);
});

test("fails when only one phone platform changes, and passes when both do", () => {
  const iosOnly = platformParityIssuesOf(["apps/ios/Life/App.swift"], "");
  expect(iosOnly).toHaveLength(1);
  expect(iosOnly[0]).toContain("changed iOS");
  expect(iosOnly[0]).toContain("without touching Android");

  const androidOnly = platformParityIssuesOf(
    ["apps/android/app/src/main/kotlin/App.kt"],
    ""
  );
  expect(androidOnly).toHaveLength(1);
  expect(androidOnly[0]).toContain("changed Android");
  expect(androidOnly[0]).toContain("without touching iOS");

  expect(
    platformParityIssuesOf(
      ["apps/ios/Life/App.swift", "apps/android/app/src/main/kotlin/App.kt"],
      ""
    )
  ).toEqual([]);
});

test("fails when only one host platform changes, and passes when both do", () => {
  const macOnly = platformParityIssuesOf(
    ["apps/mac/Sources/LifeApp/Menu.swift"],
    ""
  );
  expect(macOnly).toHaveLength(1);
  expect(macOnly[0]).toContain("changed Mac");
  expect(macOnly[0]).toContain("without touching Windows");

  const winOnly = platformParityIssuesOf(
    ["apps/server/src/host/windows/tray.ts"],
    ""
  );
  expect(winOnly).toHaveLength(1);
  expect(winOnly[0]).toContain("changed Windows");
  expect(winOnly[0]).toContain("without touching Mac");

  expect(
    platformParityIssuesOf(
      [
        "apps/server/src/host/platform/power-mac.ts",
        "apps/server/src/host/platform/power-windows.ts",
      ],
      ""
    )
  ).toEqual([]);
});

test("ignores doc-only edits and honors Parity-exempt trailer", () => {
  expect(
    platformParityIssuesOf(["apps/ios/AGENTS.md", "apps/mac/README.md"], "")
  ).toEqual([]);

  expect(
    platformParityIssuesOf(
      ["apps/ios/Life/LiveActivity.swift"],
      "fix(ios): Live Activity crash\n\nParity-exempt: iOS-only ActivityKit crash"
    )
  ).toEqual([]);

  // Blank reason does not exempt.
  expect(
    platformParityIssuesOf(
      ["apps/ios/Life/LiveActivity.swift"],
      "fix(ios): tweak\n\nParity-exempt:   "
    )
  ).toHaveLength(1);
});

test("shared mac-link connector file does not trigger host parity", () => {
  expect(
    platformParityIssuesOf(["apps/server/src/host/connector/mac-link.ts"], "")
  ).toEqual([]);
});

test("watchOS and Wear OS are paired separately from phone apps", () => {
  const watchOnly = platformParityIssuesOf(
    ["apps/ios/Watch/LifeWatch/App.swift"],
    ""
  );
  expect(watchOnly).toHaveLength(1);
  expect(watchOnly[0]).toContain("platform parity (watch)");
  expect(watchOnly[0]).toContain("changed watchOS");
  expect(watchOnly[0]).toContain("without touching Wear OS");

  // Editing iOS Watch + Android phone does not satisfy either pair.
  const mismatched = platformParityIssuesOf(
    [
      "apps/ios/Watch/LifeWatch/App.swift",
      "apps/android/app/src/main/kotlin/App.kt",
    ],
    ""
  );
  expect(mismatched).toHaveLength(2);

  expect(
    platformParityIssuesOf(
      [
        "apps/ios/Watch/LifeWatch/App.swift",
        "apps/android/wear/src/main/kotlin/App.kt",
      ],
      ""
    )
  ).toEqual([]);
});

test("Parity-exempt trailers are scoped and never short-circuit unrelated pairs", () => {
  // Unscoped trailer does not exempt multiple unrelated one-sided pairs.
  const both = platformParityIssuesOf(
    ["apps/ios/Life/LiveActivity.swift", "apps/mac/Sources/LifeApp/Menu.swift"],
    "fix(ios): Live Activity crash\n\nParity-exempt: iOS-only ActivityKit crash"
  );
  expect(both).toHaveLength(2);
  expect(both[0]).toContain("Parity-exempt(phone)");
  expect(both[1]).toContain("Parity-exempt(host)");

  // Scoped trailer exempts only its matching pair.
  const hostRemaining = platformParityIssuesOf(
    ["apps/ios/Life/LiveActivity.swift", "apps/mac/Sources/LifeApp/Menu.swift"],
    "fix(ios): Live Activity crash\n\nParity-exempt(phone): iOS-only ActivityKit crash"
  );
  expect(hostRemaining).toHaveLength(1);
  expect(hostRemaining[0]).toContain("platform parity (host)");

  // Scoped trailer for another pair does not exempt a single unrelated pair.
  const wrongScope = platformParityIssuesOf(
    ["apps/mac/Sources/LifeApp/Menu.swift"],
    "fix(ios): tweak\n\nParity-exempt(phone): iOS-only"
  );
  expect(wrongScope).toHaveLength(1);
  expect(wrongScope[0]).toContain("platform parity (host)");

  // Explicit scoped trailers for each pair clear all.
  expect(
    platformParityIssuesOf(
      [
        "apps/ios/Life/LiveActivity.swift",
        "apps/mac/Sources/LifeApp/Menu.swift",
      ],
      "fix: platform tweaks\n\nParity-exempt(phone): ActivityKit\nParity-exempt(host): AppKit"
    )
  ).toEqual([]);
});

test("ignores Mac Catalyst-only files in apps/ios/ for phone parity while keeping shared files gated", () => {
  expect(
    platformParityIssuesOf(
      [
        "apps/ios/Life/Root/Mac/MacShell.swift",
        "apps/ios/Life/Settings/Mac/DesktopSettings.swift",
        "apps/ios/Catalyst.entitlements",
      ],
      ""
    )
  ).toEqual([]);

  const shared = platformParityIssuesOf(
    ["apps/ios/Life/Root/RootView.swift"],
    ""
  );
  expect(shared).toHaveLength(1);
  expect(shared[0]).toContain("platform parity (phone)");
});
