import { describe, expect, test as it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../../shared/test-workspace";
import type { BuiltAppInspection, CmdRunner } from "./built-app";
import { diffBuiltApps, formatAppDiff, inspectBuiltApp } from "./built-app";

const baseInspection = (): BuiltAppInspection => ({
  backgroundModes: ["audio", "bluetooth-central"],
  deviceFamily: [1],
  embeddedFrameworks: ["LifeUI.framework"],
  entitlements: {
    "com.apple.security.application-groups": ["group.com.example.life"],
  },
  extensions: [
    {
      deviceFamily: [1],
      entitlements: {
        "com.apple.security.application-groups": ["group.com.example.life"],
      },
      extensionPoint: "com.apple.share-services",
      name: "LifeShare.appex",
      signed: true,
    },
  ],
  linkedFrameworks: [
    "/System/Library/Frameworks/Foundation.framework/Foundation",
    "/System/Library/Frameworks/UIKit.framework/UIKit",
  ],
  signed: true,
  usageDescriptions: {
    NSMicrophoneUsageDescription: "Record voice notes.",
  },
  watchApps: [
    {
      bundleId: "com.example.life.watchkitapp",
      deviceFamily: [4],
      name: "LifeWatch.app",
    },
  ],
});

describe("built-app comparison", () => {
  it("reports zero differences for identical inspections", () => {
    const a = baseInspection();
    const b = baseInspection();
    expect(diffBuiltApps(a, b)).toStrictEqual([]);
    expect(formatAppDiff([])).toBe("No differences in built iPhone app.");
  });

  it("catches changed device family, removed extension, Watch app, entitlements and linked frameworks", () => {
    const before = baseInspection();
    const after = baseInspection();
    after.deviceFamily = [1, 2];
    after.extensions = [];
    after.watchApps = [];
    after.linkedFrameworks.push(
      "/System/Library/Frameworks/CoreAudio.framework/CoreAudio"
    );
    after.entitlements["aps-environment"] = "development";

    const diffs = diffBuiltApps(before, after);
    expect(diffs.map((d) => `${d.section}:${d.item}`)).toStrictEqual([
      "Info.plist:UIDeviceFamily",
      "Entitlements:aps-environment",
      "Embedded extensions:LifeShare.appex",
      "Watch app:LifeWatch.app",
      "Linked frameworks:/System/Library/Frameworks/CoreAudio.framework/CoreAudio",
    ]);
    const formatted = formatAppDiff(diffs);
    expect(formatted).toContain("UIDeviceFamily");
    expect(formatted).toContain("LifeShare.appex");
  });

  it("inspects a bundle directory via plutil, codesign and otool, tolerating unsigned simulator builds", async () => {
    using dir = testWorkspace();
    const appDir = join(dir.path, "Life.app");
    mkdirSync(join(appDir, "PlugIns/LifeShare.appex"), { recursive: true });
    mkdirSync(join(appDir, "Watch/LifeWatch.app"), { recursive: true });
    mkdirSync(join(appDir, "Frameworks/Foo.framework"), { recursive: true });
    writeFileSync(join(appDir, "Info.plist"), "placeholder");
    writeFileSync(
      join(appDir, "PlugIns/LifeShare.appex/Info.plist"),
      "placeholder"
    );
    writeFileSync(
      join(appDir, "Watch/LifeWatch.app/Info.plist"),
      "placeholder"
    );

    const run: CmdRunner = (cmd) => {
      if (cmd[0] === "plutil") {
        const target = cmd[5] ?? "";
        if (target.includes("LifeShare.appex")) {
          return Promise.resolve({
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              NSExtension: {
                NSExtensionPointIdentifier: "com.apple.share-services",
              },
              UIDeviceFamily: [1],
            }),
          });
        }
        if (target.includes("LifeWatch.app")) {
          return Promise.resolve({
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              CFBundleIdentifier: "com.example.life.watch",
              UIDeviceFamily: [4],
            }),
          });
        }
        return Promise.resolve({
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            CFBundleExecutable: "Life",
            NSMicrophoneUsageDescription: "Voice",
            UIBackgroundModes: ["audio"],
            UIDeviceFamily: [1],
          }),
        });
      }
      if (cmd[0] === "codesign") {
        return Promise.resolve({
          code: 1,
          stderr: "code object is not signed at all",
          stdout: "",
        });
      }
      if (cmd[0] === "otool") {
        return Promise.resolve({
          code: 0,
          stderr: "",
          stdout: [
            "Life.app/Life:",
            "\t/System/Library/Frameworks/UIKit.framework/UIKit (compatibility version 1.0.0, current version 1.0.0)",
            "\t/System/Library/Frameworks/Foundation.framework/Foundation (compatibility version 1.0.0)",
          ].join("\n"),
        });
      }
      throw new Error(`Unexpected command: ${cmd.join(" ")}`);
    };

    const inspected = await inspectBuiltApp(appDir, run);
    expect(inspected).toStrictEqual({
      backgroundModes: ["audio"],
      deviceFamily: [1],
      embeddedFrameworks: ["Foo.framework"],
      entitlements: {},
      extensions: [
        {
          deviceFamily: [1],
          entitlements: {},
          extensionPoint: "com.apple.share-services",
          name: "LifeShare.appex",
          signed: false,
        },
      ],
      linkedFrameworks: [
        "/System/Library/Frameworks/Foundation.framework/Foundation",
        "/System/Library/Frameworks/UIKit.framework/UIKit",
      ],
      signed: false,
      usageDescriptions: { NSMicrophoneUsageDescription: "Voice" },
      watchApps: [
        {
          bundleId: "com.example.life.watch",
          deviceFamily: [4],
          name: "LifeWatch.app",
        },
      ],
    });
  });
});
