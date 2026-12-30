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
  validateProvisioningProfile,
  verifyEmbeddedCatalystLayout,
  versionAtLeast,
  versionExceeds,
} from "./catalyst";

const ROOT = join(import.meta.dir, "../..");

const MESSAGE_PICTURES = "com.apple.developer.usernotifications.communication";

const makeProfileXml = ({
  appId = `FA22AU429R.${CATALYST_BUNDLE_ID}`,
  grantsMessagePictures,
  keychainGroups = ["FA22AU429R.*"],
  teamId = "FA22AU429R",
}: {
  appId?: string;
  grantsMessagePictures?: boolean;
  keychainGroups?: string[];
  teamId?: string;
} = {}): string => `<plist version="1.0"><dict>
  <key>TeamIdentifier</key>
  <array><string>${teamId}</string></array>
  <key>Entitlements</key>
  <dict>
    <key>com.apple.application-identifier</key>
    <string>${appId}</string>
    <key>keychain-access-groups</key>
    <array>
      ${keychainGroups.map((g) => `<string>${g}</string>`).join("\n      ")}
    </array>
    ${grantsMessagePictures === undefined ? "" : `<key>${MESSAGE_PICTURES}</key>\n    <${grantsMessagePictures}/>`}
  </dict>
</dict></plist>`;

describe("Mac Catalyst packaging contract", () => {
  it("matches AppLauncher.swift and apps/ios/project.yml constants", async () => {
    const [launcher, processes, projectYml, catalystEntitlements] =
      await Promise.all([
        readFile(
          join(ROOT, "apps/mac/Sources/LifeApp/AppLauncher.swift"),
          "utf8"
        ),
        readFile(
          join(ROOT, "apps/mac/Sources/MacRecovery/LifeProcesses.swift"),
          "utf8"
        ),
        readFile(join(ROOT, "apps/ios/project.yml"), "utf8"),
        readFile(join(ROOT, CATALYST_ENTITLEMENTS_REL), "utf8"),
      ]);
    expect(processes).toContain(`"${CATALYST_EMBED_REL}"`);
    expect(launcher).toContain("LifeProcesses.embeddedClientRelativePath");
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

  it("compares dotted SDK and OS versions component-wise", () => {
    expect(versionAtLeast("26.5", "26.5")).toBe(true);
    expect(versionAtLeast("27.2", "26.5")).toBe(true);
    expect(versionAtLeast("26.10", "26.5")).toBe(true);
    expect(versionAtLeast("26.3", "26.5")).toBe(false);
    expect(versionAtLeast("14.0", "26.5")).toBe(false);
    expect(versionExceeds("14.0.1", "14.0")).toBe(true);
    expect(versionExceeds("26.5.1", "26.5")).toBe(true);
    expect(versionExceeds("26.10", "26.5")).toBe(true);
    expect(versionExceeds("14.0", "14.0")).toBe(false);
    expect(versionExceeds("26.5", "26.5")).toBe(false);
    expect(versionExceeds("not-a-version", "14.0")).toBe(true);
  });

  it("validates provisioning profile TeamIdentifier, application-identifier, and keychain-access-groups", () => {
    const valid = makeProfileXml();
    expect(extractProfileTeamId(valid)).toBe("FA22AU429R");
    expect(extractProfileTeamId("<plist><dict></dict></plist>")).toBeNull();
    expect(validateProvisioningProfile(valid)).toEqual({
      applicationIdentifier: `FA22AU429R.${CATALYST_BUNDLE_ID}`,
      grantsMessagePictures: false,
      teamId: "FA22AU429R",
    });

    expect(
      validateProvisioningProfile(
        makeProfileXml({ keychainGroups: [`FA22AU429R.${CATALYST_BUNDLE_ID}`] })
      )
    ).toEqual({
      applicationIdentifier: `FA22AU429R.${CATALYST_BUNDLE_ID}`,
      grantsMessagePictures: false,
      teamId: "FA22AU429R",
    });

    expect(() =>
      validateProvisioningProfile(
        makeProfileXml({ appId: "FA22AU429R.com.ericedouard.other" })
      )
    ).toThrow("com.apple.application-identifier");

    expect(() =>
      validateProvisioningProfile(
        makeProfileXml({ keychainGroups: ["FA22AU429R.com.ericedouard.other"] })
      )
    ).toThrow("keychain-access-groups");

    expect(() =>
      validateProvisioningProfile(makeProfileXml({ keychainGroups: [] }))
    ).toThrow("keychain-access-groups");

    const base = `<plist version="1.0"><dict>
    <key>com.apple.security.app-sandbox</key>
    <true/>
</dict></plist>`;
    expect(buildCatalystEntitlementsXml(base, null, false)).toBe(base);
    const merged = buildCatalystEntitlementsXml(base, "FA22AU429R", false);
    expect(merged).toContain("com.apple.application-identifier");
    expect(merged).toContain(`FA22AU429R.${CATALYST_BUNDLE_ID}`);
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
      await writeFile(ent, "<plist><dict></dict></plist>");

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

  it("requires a valid matching provisioning profile for non-ad-hoc signing (both name and SHA-1 fingerprint)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "catalyst-dist-sign-"));
    try {
      const embedded = join(dir, "Life.app");
      await mkdir(join(embedded, "Contents"), { recursive: true });
      const ent = join(dir, "catalyst.entitlements.plist");
      await writeFile(
        ent,
        "<plist><dict><key>com.apple.security.app-sandbox</key><true/></dict></plist>"
      );
      const profilePath = join(dir, "catalyst.provisionprofile");
      await writeFile(profilePath, "stub-cms");

      const noop = () => Promise.resolve();

      // Missing profile fails for both Developer ID name and SHA-1 fingerprint identities.
      for (const identity of [
        "Developer ID Application: Example Team (FA22AU429R)",
        "8FAFA5E5A85BE2903317DB3CB253478D856C37EE",
      ]) {
        await expect(
          signEmbeddedCatalystApp(embedded, {
            entitlementsFile: ent,
            identity,
            sign: noop,
            signWith: noop,
          })
        ).rejects.toThrow("requires LIFE_CATALYST_PROVISIONING_PROFILE");
      }

      // Explicit local-dev opt-in succeeds with base entitlements.
      let usedEnt = "";
      await signEmbeddedCatalystApp(embedded, {
        allowUnprovisioned: true,
        entitlementsFile: ent,
        identity: "8FAFA5E5A85BE2903317DB3CB253478D856C37EE",
        sign: noop,
        signWith: (entFile) => {
          usedEnt = entFile;
          return Promise.resolve();
        },
      });
      expect(usedEnt).toBe(ent);

      // Mismatched app-id fails.
      await expect(
        signEmbeddedCatalystApp(embedded, {
          decodeProfile: () =>
            Promise.resolve(
              makeProfileXml({ appId: "FA22AU429R.com.wrong.app" })
            ),
          entitlementsFile: ent,
          identity: "Developer ID Application: Example Team (FA22AU429R)",
          provisioningProfile: profilePath,
          sign: noop,
          signWith: noop,
        })
      ).rejects.toThrow("com.apple.application-identifier");

      // Mismatched keychain-access-groups fails.
      await expect(
        signEmbeddedCatalystApp(embedded, {
          decodeProfile: () =>
            Promise.resolve(
              makeProfileXml({ keychainGroups: ["FA22AU429R.com.wrong.app"] })
            ),
          entitlementsFile: ent,
          identity: "8FAFA5E5A85BE2903317DB3CB253478D856C37EE",
          provisioningProfile: profilePath,
          sign: noop,
          signWith: noop,
        })
      ).rejects.toThrow("keychain-access-groups");

      // Matching profile succeeds and writes merged Keychain entitlements, claiming message pictures only when granted.
      for (const grantsMessagePictures of [undefined, false, true]) {
        let provisionedEnt = "";
        await signEmbeddedCatalystApp(embedded, {
          decodeProfile: () =>
            Promise.resolve(
              makeProfileXml(
                grantsMessagePictures === undefined
                  ? {}
                  : { grantsMessagePictures }
              )
            ),
          entitlementsFile: ent,
          identity: "Developer ID Application: Example Team (FA22AU429R)",
          provisioningProfile: profilePath,
          sign: noop,
          signWith: (entFile) => {
            provisionedEnt = entFile;
            return Promise.resolve();
          },
        });
        expect(provisionedEnt).toBe(`${ent}.provisioned.plist`);
        const merged = await readFile(provisionedEnt, "utf8");
        expect(merged).toContain(`FA22AU429R.${CATALYST_BUNDLE_ID}`);
        expect(merged).toContain("keychain-access-groups");
        expect(merged.includes(MESSAGE_PICTURES)).toBe(
          grantsMessagePictures === true
        );
      }
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it.skipIf(process.platform !== "darwin")(
    "verifies outer <= 14.0 and inner 26.5 Info.plist metadata",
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
          join(outer, "Contents", "Info.plist"),
          plist("app.life.mac", "14.0.1")
        );
        await expect(verifyEmbeddedCatalystLayout(outer)).rejects.toThrow(
          "Outer Life.app LSMinimumSystemVersion"
        );

        await writeFile(
          join(outer, "Contents", "Info.plist"),
          plist("app.life.mac", "14.0")
        );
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
