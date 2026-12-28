import { describe, expect, test as it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildCatalystEntitlementsXml,
  CATALYST_BUNDLE_ID,
  CATALYST_EMBED_REL,
  CATALYST_ENTITLEMENTS_REL,
  CATALYST_MACOS_MINIMUM,
  extractProfileTeamId,
  signEmbeddedCatalystApp,
  verifyEmbeddedCatalystLayout,
  versionAtLeast,
} from "./catalyst";

const ROOT = join(import.meta.dir, "../..");

describe("Mac Catalyst packaging contract", () => {
  it("matches AppLauncher.swift and apps/ios/project.yml constants", async () => {
    const [launcher, projectYml, catalystEntitlements] = await Promise.all([
      readFile(
        join(ROOT, "apps/mac/Sources/LifeApp/AppLauncher.swift"),
        "utf8"
      ),
      readFile(join(ROOT, "apps/ios/project.yml"), "utf8"),
      readFile(join(ROOT, CATALYST_ENTITLEMENTS_REL), "utf8"),
    ]);
    expect(launcher).toContain(`"${CATALYST_EMBED_REL}"`);
    expect(launcher).toContain(
      "system.majorVersion == 26 && system.minorVersion >= 5"
    );
    expect(projectYml).toContain('iOS: "26.5"');
    expect(projectYml).toContain("PHONE_BUNDLE_ID: com.ericedouard.life");
    expect(projectYml).toContain(
      '"PHONE_BUNDLE_ID[sdk=macosx*]": $(inherited).desktop'
    );
    expect(projectYml).toContain(
      '"CODE_SIGN_ENTITLEMENTS[sdk=macosx*]": Catalyst.entitlements'
    );
    expect(CATALYST_BUNDLE_ID).toBe("com.ericedouard.life.desktop");
    expect(CATALYST_MACOS_MINIMUM).toBe("26.5");
    expect(catalystEntitlements).toContain("com.apple.security.app-sandbox");
  });

  it("embeds and signs Catalyst inside-out before outer Life.app signing in app.ts", async () => {
    const appScript = await readFile(join(import.meta.dir, "app.ts"), "utf8");
    const embed = appScript.indexOf("buildAndEmbedCatalystApp(");
    const verify = appScript.indexOf("verifyEmbeddedCatalystLayout(app)");
    const minCheck = appScript.indexOf("checkAppMacOSMinimum(app)");
    const outerSign = appScript.indexOf("signWith(appEntitlements, app)");
    expect(embed).toBeGreaterThan(-1);
    expect(verify).toBeGreaterThan(embed);
    expect(minCheck).toBeGreaterThan(verify);
    expect(outerSign).toBeGreaterThan(minCheck);
  });

  it("compares dotted SDK versions accurately", () => {
    expect(versionAtLeast("26.5", "26.5")).toBe(true);
    expect(versionAtLeast("27.2", "26.5")).toBe(true);
    expect(versionAtLeast("26.3", "26.5")).toBe(false);
    expect(versionAtLeast("14.0", "26.5")).toBe(false);
  });

  it("extracts TeamIdentifier and merges Keychain entitlements only when provisioned", () => {
    const sampleProfile = `<plist version="1.0"><dict>
      <key>TeamIdentifier</key>
      <array><string>FA22AU429R</string></array>
    </dict></plist>`;
    expect(extractProfileTeamId(sampleProfile)).toBe("FA22AU429R");
    expect(extractProfileTeamId("<plist><dict></dict></plist>")).toBeNull();

    const base = `<plist version="1.0"><dict>
    <key>com.apple.security.app-sandbox</key>
    <true/>
</dict></plist>`;
    expect(buildCatalystEntitlementsXml(base, null)).toBe(base);
    const merged = buildCatalystEntitlementsXml(base, "FA22AU429R");
    expect(merged).toContain("com.apple.application-identifier");
    expect(merged).toContain("FA22AU429R.com.ericedouard.life.desktop");
    expect(merged).toContain("keychain-access-groups");
  });

  it("signs nested frameworks and dylibs before the embedded Catalyst bundle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "catalyst-sign-"));
    try {
      const embedded = join(dir, "Life.app");
      const fwDir = join(embedded, "Contents", "Frameworks");
      const irohFw = join(fwDir, "IrohLib.framework");
      const dylib = join(fwDir, "libswift_extra.dylib");
      const ent = join(dir, "catalyst.entitlements.plist");
      await mkdir(irohFw, { recursive: true });
      await writeFile(dylib, "stub");
      await writeFile(ent, "<plist><dict/></plist>");

      const order: string[] = [];
      await signEmbeddedCatalystApp(embedded, {
        entitlementsFile: ent,
        identity: "-",
        sign: (file) => {
          order.push(`sign:${file}`);
          return Promise.resolve();
        },
        signWith: (entFile, file) => {
          order.push(`signWith:${entFile}:${file}`);
          return Promise.resolve();
        },
      });
      expect(order.at(-1)).toBe(`signWith:${ent}:${embedded}`);
      expect(order.slice(0, -1).sort()).toEqual(
        [`sign:${irohFw}`, `sign:${dylib}`].sort()
      );

      await expect(
        signEmbeddedCatalystApp(embedded, {
          entitlementsFile: ent,
          identity: "-",
          provisioningProfile: join(dir, "missing.provisionprofile"),
          sign: () => Promise.resolve(),
          signWith: () => Promise.resolve(),
        })
      ).rejects.toThrow("LIFE_CATALYST_PROVISIONING_PROFILE not found");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it.skipIf(process.platform !== "darwin")(
    "verifies outer 14.0 and inner 26.5 Info.plist metadata",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "catalyst-layout-"));
      try {
        const outer = join(dir, "Life.app");
        const inner = join(outer, CATALYST_EMBED_REL);
        await mkdir(join(outer, "Contents"), { recursive: true });
        await mkdir(join(inner, "Contents"), { recursive: true });
        const plist = (id: string, minOs: string) =>
          `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${id}</string>
  <key>LSMinimumSystemVersion</key><string>${minOs}</string>
</dict></plist>`;

        await writeFile(
          join(outer, "Contents", "Info.plist"),
          plist("app.life.mac", "14.0")
        );
        await writeFile(
          join(inner, "Contents", "Info.plist"),
          plist(CATALYST_BUNDLE_ID, CATALYST_MACOS_MINIMUM)
        );
        expect(await verifyEmbeddedCatalystLayout(outer)).toEqual({
          innerBundleId: CATALYST_BUNDLE_ID,
          innerMinOs: "26.5",
          outerBundleId: "app.life.mac",
          outerMinOs: "14.0",
        });

        await writeFile(
          join(inner, "Contents", "Info.plist"),
          plist("com.wrong.id", CATALYST_MACOS_MINIMUM)
        );
        await expect(verifyEmbeddedCatalystLayout(outer)).rejects.toThrow(
          "Embedded Catalyst CFBundleIdentifier"
        );

        await writeFile(
          join(inner, "Contents", "Info.plist"),
          plist(CATALYST_BUNDLE_ID, "14.0")
        );
        await expect(verifyEmbeddedCatalystLayout(outer)).rejects.toThrow(
          "Embedded Catalyst LSMinimumSystemVersion"
        );
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    }
  );
});
