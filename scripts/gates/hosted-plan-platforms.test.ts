import { describe, expect, test as it } from "bun:test";

import {
  isMacPackagedPlanned,
  isWindowsCheckPlanned,
  MAC_PROMOTE_PACKAGED_SLOT_GROUP,
  macConcurrencyGroupOf,
  planHostedMatrix,
} from "./hosted-plan";

describe("Windows install proof planning", () => {
  const dispatch = { eventName: "workflow_dispatch" };
  it.each([
    ["a promotion or full run (no diff)", { ...dispatch }, true],
    [
      "a branch run touching the Windows host",
      { ...dispatch, changedFiles: ["apps/server/src/host/windows/update.ts"] },
      true,
    ],
    [
      "a branch run touching the send guard",
      {
        ...dispatch,
        changedFiles: ["apps/server/src/agent-service/runtimes/send-guard.ts"],
      },
      true,
    ],
    ...[
      "apps/server/src/core/lock.ts",
      "apps/server/src/core/process-start.ts",
      "apps/server/src/host/connector/mac-link.ts",
      "apps/server/src/host/connector/oauth-store.ts",
      "apps/server/src/host/status/app-answer.ts",
      "apps/server/src/host/http/event-stream.ts",
      "apps/server/src/host/health/update-checks-policy.ts",
      "apps/server/src/host/platform/host-platform-windows.ts",
      "apps/server/src/host/updates/startup-admission.ts",
      "apps/server/src/models/providers/codex/codex-package.ts",
      "apps/server/src/host/remote-control/computer-screen.ts",
      "apps/windows-screen/src/main.rs",
      "scripts/e2e/windows-setup.ts",
      "scripts/e2e/windows-install.ps1",
      "scripts/packaging/check-windows-tray.ps1",
      "scripts/packaging/check-windows-speech.ts",
      "scripts/packaging/bundled-tools.ts",
      "apps/server/src/sources/shared/networks.ts",
    ].map(
      (file) =>
        [
          `a branch run touching ${file}`,
          { ...dispatch, changedFiles: [file] },
          true,
        ] as const
    ),
    [
      "a branch run touching other host HTTP code",
      {
        ...dispatch,
        changedFiles: ["apps/server/src/host/http/status-reads.ts"],
      },
      false,
    ],
    [
      "a branch run touching Windows packaging",
      { ...dispatch, changedFiles: ["scripts/packaging/windows-t3.ts"] },
      true,
    ],
    [
      "a branch run touching another e2e script",
      { ...dispatch, changedFiles: ["scripts/e2e/simulator.ts"] },
      false,
    ],
    [
      "a branch run elsewhere",
      { ...dispatch, changedFiles: ["apps/ios/Life/App.swift", "docs/x.md"] },
      false,
    ],
    [
      "the windows group alone",
      { ...dispatch, dispatchGroup: "windows" },
      true,
    ],
    ["another group", { ...dispatch, dispatchGroup: "voice" }, false],
    [
      "a filtered run",
      { ...dispatch, filter: "scripts/packaging/windows-t3.test.ts" },
      false,
    ],
    ["a push to main", { eventName: "push" }, false],
  ] as const)("%s: %p", (_, input, planned) => {
    expect(isWindowsCheckPlanned(input)).toBe(planned);
  });
  it("plans no Linux or Mac group for the windows group alone", () => {
    expect(
      planHostedMatrix({
        dispatchGroup: "windows",
        eventName: "workflow_dispatch",
      })
    ).toStrictEqual([]);
  });
});

describe("hosted CI Mac packaged onboarding proof planning (M5)", () => {
  const dispatch = { eventName: "workflow_dispatch" } as const;
  it.each([
    [
      "promotion run on promote/* ref",
      {
        ...dispatch,
        changedFiles: ["docs/README.md"],
        ref: "refs/heads/promote/v0.15.0",
      },
      true,
    ],
    [
      "titled promotion run",
      {
        ...dispatch,
        changedFiles: ["docs/README.md"],
        title: "Promote v0.15.0",
      },
      true,
    ],
    [
      "explicit mac-e2e group",
      {
        ...dispatch,
        changedFiles: ["docs/README.md"],
        dispatchGroup: "mac-e2e",
      },
      true,
    ],
    [
      "full all dispatch (no diff)",
      { ...dispatch, dispatchGroup: "all" },
      true,
    ],
    [
      "scoped branch touching apps/mac",
      {
        ...dispatch,
        changedFiles: ["apps/mac/Sources/LifeApp/SetupView.swift"],
      },
      true,
    ],
    [
      "scoped branch touching release DMG gate",
      { ...dispatch, changedFiles: ["scripts/release/check-mac-dmg.ts"] },
      true,
    ],
    [
      "scoped branch touching Mac helper packaging",
      { ...dispatch, changedFiles: ["scripts/packaging/helper.ts"] },
      true,
    ],
    [
      "scoped branch touching bundled tools packaging",
      { ...dispatch, changedFiles: ["scripts/packaging/bundled-tools.ts"] },
      true,
    ],
    ...[
      "apps/server/src/host/bridges/bridges.ts",
      "apps/server/src/host/health/safe-read.ts",
      "apps/server/src/host/http/event-poll.ts",
      "apps/server/src/host/platform/computer-handoffs.ts",
      "apps/server/src/host/updates/recovery-handshake.ts",
    ].map(
      (file) =>
        [
          `scoped branch touching ${file}`,
          { ...dispatch, changedFiles: [file] },
          true,
        ] as const
    ),
    [
      "scoped branch touching unrelated docs",
      { ...dispatch, changedFiles: ["docs/glossary.md"] },
      false,
    ],
    ["unrelated group (voice)", { ...dispatch, dispatchGroup: "voice" }, false],
    [
      "filtered test run",
      { ...dispatch, filter: "scripts/release/check-mac-dmg.test.ts" },
      false,
    ],
    ["push to main (cache refresh only)", { eventName: "push" }, false],
  ] as const)("%s: %p", (_, input, planned) => {
    expect(isMacPackagedPlanned(input)).toBe(planned);
  });

  it("plans empty matrix for mac-e2e alone and binds promote/* macOS runner to mac-slot-promote-packaged", () => {
    expect(
      planHostedMatrix({
        dispatchGroup: "mac-e2e",
        eventName: "workflow_dispatch",
      })
    ).toStrictEqual([]);
    expect(
      macConcurrencyGroupOf({
        ref: "refs/heads/promote/v0.15.0",
        runner: "macos-26",
      })
    ).toBe(MAC_PROMOTE_PACKAGED_SLOT_GROUP);
  });
});
