import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import { platformsOf, windowsBaseline } from "./release-platforms";

test("select only the platforms that consume each input", () => {
  const none = { mac: false, windows: false, ios: false };
  const hosts = { mac: true, windows: true, ios: false };
  const all = { ...hosts, ios: true };
  expect(platformsOf([])).toEqual(none);
  expect(
    platformsOf([
      "docs/use/windows.md",
      "pilot-ios.json",
      "scripts/release/pilot-feed.ts",
      "apps/mac/Tests/AppTests.swift",
      "apps/server/src/a.test.ts",
      ".github/workflows/release.yml",
      "apps/push-relay/image/bun.lock",
      "scripts/release/release-assets.ts",
      "scripts/release/release-cut-state.ts",
      "scripts/release/release-cut-fixture.ts",
      "scripts/release/test-support/testflight-delivery-fixture.ts",
      "scripts/release/release-platforms.ts",
      "scripts/packaging/check-windows-install.ps1",
      "apps/voice-server/scripts/test_retrain_wake_model.py",
      "tools/promote.sh",
      "scripts/release/embed-release-notes.ts",
      "scripts/doors/promotion.ts",
      "apps/ios/AGENTS.md",
      "apps/mac/README.md",
    ])
  ).toEqual(none);
  expect(platformsOf(["apps/mac/Sources/LifeApp/MacUpdates.swift"])).toEqual({
    ...none,
    mac: true,
  });
  // The Windows files beside the Mac's in platform/ are Windows' alone, as when they sat in windows/.
  for (const file of [
    "apps/server/src/host/windows/tray.ps1",
    "apps/server/src/host/platform/host-platform-windows.ts",
    "apps/server/src/host/platform/open-page.ps1",
  ]) {
    expect(platformsOf([file])).toEqual({ ...none, windows: true });
  }
  expect(
    platformsOf(["apps/server/src/host/platform/host-platform.ts"])
  ).toEqual(hosts);
  expect(platformsOf(["apps/ios/Life/HeyLife/HeyLifePage.swift"])).toEqual({
    ...none,
    ios: true,
  });
  expect(platformsOf(["apps/ios/LifeWire/Sources/Wire.swift"])).toEqual({
    ...none,
    ios: true,
    mac: true,
  });
  for (const file of [
    "apps/server/src/host/http/gateway.ts",
    "apps/voice-server/src/index.ts",
    "prompts/main-session.v1.md",
    "apps/push-relay/apns-request.ts",
    "docs/plans/2026-12-10-rebuild-data-changes/step.md",
  ])
    expect(platformsOf([file])).toEqual(hosts);
  for (const file of [
    "assets/fonts/a.ttf",
    "bun.lock",
    "packages/voice-db/src/index.ts",
    "unknown/build.config",
  ])
    expect(platformsOf([file])).toEqual(all);
});

test("Windows baseline tracks the previous Full package even when the last tag skipped it", () => {
  expect(
    windowsBaseline(["Life-0.15.0.zip", "LifeApp-0.14.0-full.nupkg"])
  ).toBe("v0.14.0");
  expect(() => windowsBaseline([])).toThrow();
  expect(() =>
    windowsBaseline(["LifeApp-0.13.0-full.nupkg", "LifeApp-0.14.0-full.nupkg"])
  ).toThrow();
});

test("a move between platforms rebuilds both, and manual rehearsal needs no tag", () => {
  using dir = testWorkspace();
  const cwd = dir.path;
  const git = (...args: string[]) => {
    const result = execSyncResult(
      [
        "git",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd }
    );
    expect(result.code).toBe(0);
    return result.stdout.trim();
  };
  git("init", "-q");
  for (const path of ["apps/ios", "apps/mac"])
    mkdirSync(join(cwd, path), { recursive: true });
  writeFileSync(join(cwd, "apps/ios/one.swift"), "// same file");
  git("add", ".");
  git("commit", "-qm", "first");
  const base = git("rev-parse", "HEAD");
  renameSync(join(cwd, "apps/ios/one.swift"), join(cwd, "apps/mac/two.swift"));
  git("add", "-A");
  git("commit", "-qm", "move");
  const head = git("rev-parse", "HEAD");
  const script = join(import.meta.dir, "release-platforms.ts");
  const diff = (a: string, b: string) =>
    execSyncResult(
      [
        process.execPath,
        "-e",
        `import {changedPlatforms} from ${JSON.stringify(script)};console.log(JSON.stringify(changedPlatforms("${a}","${b}")))`,
      ],
      { cwd }
    );
  expect(JSON.parse(diff(base, head).stdout)).toEqual({
    ios: true,
    mac: true,
    windows: false,
  });
  expect(diff(head, base).code).not.toBe(0);
  const out = join(cwd, "output");
  const manual = execSyncResult([process.execPath, script], {
    cwd,
    env: {
      ...process.env,
      GITHUB_OUTPUT: out,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_SHA: head,
    },
  });
  expect(manual.code).toBe(0);
  expect(readFileSync(out, "utf8")).toContain("mac=true\nwindows=true");
});

test("a build for the owner's Mac alone names the Mac app the public feed really carries", () => {
  using dir = testWorkspace();
  const out = join(dir.path, "output");
  const gh = join(dir.path, "gh");
  const signed = (feed: string) => {
    // Public 1.7.0 changed nothing on the Mac: its feed still lists the app 1.6.0.
    writeFileSync(gh, `#!/bin/sh\necho '${feed}'\n`);
    chmodSync(gh, 0o755);
    writeFileSync(out, "");
    return execSyncResult(
      [process.execPath, join(import.meta.dir, "release-platforms.ts")],
      {
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_OUTPUT: out,
          GITHUB_SHA: "a".repeat(40),
          MAC_ONLY: "true",
          PATH: `${dir.path}:${process.env.PATH}`,
        },
      }
    ).code;
  };
  expect(signed("<sparkle:version>1.6.0</sparkle:version>")).toBe(0);
  expect(readFileSync(out, "utf8")).toBe(
    "previous=\nmac=true\nwindows=false\npublic_mac=1.6.0\n"
  );
  expect(signed("<rss/>")).not.toBe(0);
});
