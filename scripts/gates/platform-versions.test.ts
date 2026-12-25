// Gate: iOS, Android, macOS and Windows all stamp their version deterministically from the single release tag
// (at least major.minor aligned, independent of patch/build number).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { YAML } from "bun";
import { z } from "zod";

import { releaseVersionOf } from "../release/release-version";

const ROOT = join(import.meta.dir, "../..");
const read = (rel: string) => Bun.file(join(ROOT, rel)).text();

const IOS_INFO_PLISTS = [
  "apps/ios/Life/Info.plist",
  "apps/ios/Widgets/Info.plist",
  "apps/ios/NotificationService/Info.plist",
  "apps/ios/NotificationContent/Info.plist",
  "apps/ios/Share/Info.plist",
  "apps/ios/Watch/App/Info.plist",
  "apps/ios/Watch/Widgets/Info.plist",
] as const;

const IOS_PROJECT_SCHEMA = z.object({
  targetTemplates: z.object({
    LifeApp: z.object({
      info: z.object({
        properties: z.record(z.string(), z.unknown()),
      }),
    }),
  }),
  targets: z.record(
    z.string(),
    z.object({
      info: z
        .object({
          properties: z.record(z.string(), z.unknown()),
        })
        .optional(),
    })
  ),
});

describe("cross-platform deterministic version alignment", () => {
  test("releaseVersionOf parses numeric tags and rejects malformed or prerelease values", () => {
    expect(releaseVersionOf("v1.0.0")).toEqual({
      full: "1.0.0",
      major: 1,
      majorMinor: "1.0",
      minor: 0,
      patch: 0,
    });
    expect(releaseVersionOf("2.14.3")).toEqual({
      full: "2.14.3",
      major: 2,
      majorMinor: "2.14",
      minor: 14,
      patch: 3,
    });
    for (const bad of ["1.0", "v1.0.0-beta.1", "v01.0.0", "", "latest"]) {
      expect(() => releaseVersionOf(bad)).toThrow();
    }
  });

  test("macOS and Windows release workflows stamp LIFE_VERSION from the verified release tag", async () => {
    const releaseYml = await read(".github/workflows/release.yml");
    expect(releaseYml).toMatch(
      /LIFE_VERSION:\s*\$\{\{\s*needs\.prepare\.outputs\.version\s*\}\}/u
    );
    const macApp = await read("scripts/packaging/app.ts");
    expect(macApp).toContain("process.env.LIFE_VERSION");
    expect(macApp).toMatch(
      /<key>CFBundleShortVersionString<\/key><string>\$\{version\}<\/string>/u
    );
    const winApp = await read("scripts/packaging/windows.ts");
    expect(winApp).toContain("process.env.LIFE_VERSION");
    expect(winApp).toMatch(/process\.env\.LIFE_VERSION="\$\{version\}"/u);
  });

  test("Android release workflow, Gradle modules and check.sh enforce LIFE_VERSION from the tag", async () => {
    const androidYml = await read(".github/workflows/android-release.yml");
    expect(androidYml).toMatch(
      /LIFE_VERSION:\s*\$\{\{\s*steps\.version\.outputs\.version\s*\}\}/u
    );
    expect(androidYml).toContain(
      'apps/android/release/check.sh Life.apk "$LIFE_VERSION"'
    );

    for (const gradle of [
      "apps/android/app/build.gradle.kts",
      "apps/android/wear/build.gradle.kts",
    ]) {
      const text = await read(gradle);
      expect(text).toContain('environmentVariable("LIFE_VERSION")');
      expect(text).toContain("versionName = lifeVersion");
      expect(text).toContain("major * 10_000_000 + minor * 10_000 + patch");
    }

    const checkSh = await read("apps/android/release/check.sh");
    expect(checkSh).toContain("versionCode='$code' versionName='$version'");
  });

  test("iOS project.yml and all 7 Info.plists bind CFBundleShortVersionString to $(MARKETING_VERSION)", async () => {
    const project = IOS_PROJECT_SCHEMA.parse(
      YAML.parse(await read("apps/ios/project.yml"))
    );
    expect(
      project.targetTemplates.LifeApp.info.properties.CFBundleShortVersionString
    ).toBe("$(MARKETING_VERSION)");
    for (const target of [
      "LifeWidgets",
      "LifeNotificationService",
      "LifeNotificationContent",
      "LifeShare",
      "LifeWatch",
      "LifeWatchWidgets",
    ]) {
      expect(
        project.targets[target]?.info?.properties.CFBundleShortVersionString
      ).toBe("$(MARKETING_VERSION)");
    }

    for (const plist of IOS_INFO_PLISTS) {
      const content = await read(plist);
      expect(content).toMatch(
        /<key>CFBundleShortVersionString<\/key>\s*<string>\$\(MARKETING_VERSION\)<\/string>/u
      );
    }
  });

  test("iOS TestFlight delivery passes MARKETING_VERSION from the release tag and verifies the archive", async () => {
    const delivery = await read("scripts/release/testflight-delivery.ts");
    expect(delivery).toContain(
      "marketingVersion: releaseVersionOf(verified.version).full"
    );
    const testflight = await read("scripts/release/testflight.ts");
    expect(testflight).toMatch(
      /--xcodebuild-flag=MARKETING_VERSION=\$\{marketingVersion\}/u
    );
    expect(testflight).toContain(
      "await verifyArchiveMarketingVersion(archivePath, marketingVersion);"
    );
  });
});
