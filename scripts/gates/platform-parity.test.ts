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
