import { expect, test } from "bun:test";
import project from "../apps/voice/apps/ios/project.yml";
import {
  exportOptionsPlist,
  normalizeHexSerial,
  otaInstallLink,
  otaLandingHtml,
  otaLaunchAgentPlist,
  otaManifestPlist,
  otaServerScript,
  otaVariantOf,
  parseCliArgs,
  parseTailscaleHost,
} from "./install-phone-ota";

test("otaVariantOf defines full prod targets and slim dev target", () => {
  const prod = otaVariantOf("prod", "com.example.life");
  expect(prod.scheme).toBe("Life");
  expect(prod.bundleId).toBe("com.example.life");
  expect(prod.defaultConfiguration).toBe("Release");
  expect(prod.defaultPort).toBe(8445);
  expect(prod.localPort).toBe(46_245);
  expect(prod.targets.map((t) => t.bundleId)).toEqual([
    "com.example.life",
    "com.example.life.widgets",
    "com.example.life.notification-service",
    "com.example.life.notification-content",
    "com.example.life.watchkitapp",
    "com.example.life.watchkitapp.widgets",
  ]);

  const dev = otaVariantOf("dev", "com.example.life");
  expect(dev.scheme).toBe("LifeDev");
  expect(dev.bundleId).toBe("com.example.life.dev");
  expect(dev.defaultConfiguration).toBe("Debug");
  expect(dev.defaultPort).toBe(8444);
  expect(dev.localPort).toBe(46_244);
  expect(dev.targets.map((t) => t.bundleId)).toEqual(["com.example.life.dev"]);
});

test("otaVariantOf prod covers every transitive target dependency of Life in project.yml", () => {
  const baseBundleId: string = project.settings.base.PHONE_BUNDLE_ID;
  const targets = project.targets as Record<
    string,
    {
      dependencies?: { target?: string }[];
      settings?: { base?: { PRODUCT_BUNDLE_IDENTIFIER?: string } };
    }
  >;
  const expected = new Set<string>();
  const visit = (name: string) => {
    const spec = targets[name];
    if (!spec) {
      return;
    }
    const rawId = spec.settings?.base?.PRODUCT_BUNDLE_IDENTIFIER;
    if (rawId) {
      expected.add(rawId.replace("$(PHONE_BUNDLE_ID)", baseBundleId));
    }
    for (const dep of spec.dependencies ?? []) {
      if (dep.target) {
        visit(dep.target);
      }
    }
  };
  visit("Life");
  const actual = otaVariantOf("prod", baseBundleId).targets.map(
    (t) => t.bundleId
  );
  expect(actual.toSorted()).toEqual([...expected].toSorted());
});

test("parseCliArgs selects prod by default and dev with --dev, with config and port overrides", () => {
  const prod = parseCliArgs([], "com.example.life");
  expect(prod.variant.kind).toBe("prod");
  expect(prod.configuration).toBe("Release");
  expect(prod.port).toBe(8445);

  const prodDebug = parseCliArgs(
    ["--debug", "--port", "9000", "--notes", "test"],
    "com.example.life"
  );
  expect(prodDebug.configuration).toBe("Debug");
  expect(prodDebug.port).toBe(9000);
  expect(prodDebug.notes).toBe("test");

  const dev = parseCliArgs(["--dev"], "com.example.life");
  expect(dev.variant.kind).toBe("dev");
  expect(dev.configuration).toBe("Debug");
  expect(dev.port).toBe(8444);

  const devRelease = parseCliArgs(["--dev", "--release"], "com.example.life");
  expect(devRelease.configuration).toBe("Release");
});

test("exportOptionsPlist targets manual release-testing with sorted multi-profile mapping", () => {
  const xml = exportOptionsPlist({
    profiles: Object.fromEntries([
      ["com.example.life.widgets", "Life Widgets AdHoc"],
      ["com.example.life", "Life AdHoc"],
    ]),
    teamId: "TEAM123456",
  });
  expect(xml).toContain("<string>release-testing</string>");
  expect(xml).toContain("<string>manual</string>");
  expect(xml).toContain("<string>Apple Distribution</string>");
  expect(xml).toContain("<key>com.example.life</key>");
  expect(xml).toContain("<string>Life AdHoc</string>");
  expect(xml).toContain("<key>com.example.life.widgets</key>");
  expect(xml).toContain("<string>Life Widgets AdHoc</string>");
  expect(xml.indexOf("com.example.life</key>")).toBeLessThan(
    xml.indexOf("com.example.life.widgets</key>")
  );
  expect(xml).toContain("<string>TEAM123456</string>");
});

test("otaManifestPlist escapes XML and includes bundle id, version, and ipa url", () => {
  const xml = otaManifestPlist({
    bundleId: "com.example.life",
    ipaUrl: "https://mac.example.test:8445/Life-1.ipa?a=1&b=2",
    title: "Life",
    version: "1.0.20261202.0300",
  });
  expect(xml).toContain("<string>com.example.life</string>");
  expect(xml).toContain("<string>1.0.20261202.0300</string>");
  expect(xml).toContain(
    "<string>https://mac.example.test:8445/Life-1.ipa?a=1&amp;b=2</string>"
  );
});

test("otaInstallLink encodes the manifest URL inside itms-services", () => {
  expect(
    otaInstallLink("https://mac.example.test:8445/manifest.plist?v=123")
  ).toBe(
    "itms-services://?action=download-manifest&url=https%3A%2F%2Fmac.example.test%3A8445%2Fmanifest.plist%3Fv%3D123"
  );
});

test("otaLandingHtml embeds install link, metadata, hint, and escapes notes", () => {
  const html = otaLandingHtml({
    branch: "feat/fast-ui",
    build: "20261202.0300",
    builtAt: "2026-12-02 03:00 UTC",
    commit: "abc1234+",
    hint: "Tailscale-only Ad Hoc build. Full app (Bluetooth, Watch, Widgets).",
    installUrl:
      "itms-services://?action=download-manifest&url=https%3A%2F%2Fmac.example.test%2Fm.plist",
    ipaBytes: 12 * 1024 * 1024,
    notes: "Decision <header> & footer",
    title: "Life",
  });
  expect(html).toContain("Install Life");
  expect(html).toContain("abc1234+");
  expect(html).toContain("12.0 MB");
  expect(html).toContain("Decision &lt;header&gt; &amp; footer");
  expect(html).toContain("Full app (Bluetooth, Watch, Widgets).");
});

test("parseTailscaleHost strips trailing dot and rejects stopped or missing host", () => {
  expect(
    parseTailscaleHost(
      JSON.stringify({
        BackendState: "Running",
        Self: { DNSName: "my-mac.tailnet.ts.net." },
      })
    )
  ).toBe("my-mac.tailnet.ts.net");
  expect(() =>
    parseTailscaleHost(
      JSON.stringify({
        BackendState: "Stopped",
        Self: { DNSName: "my-mac.tailnet.ts.net." },
      })
    )
  ).toThrow("Stopped");
  expect(() =>
    parseTailscaleHost(JSON.stringify({ BackendState: "Running", Self: {} }))
  ).toThrow("MagicDNS");
});

test("normalizeHexSerial strips leading zeroes and punctuation", () => {
  expect(normalizeHexSerial("00:08:ec:f3")).toBe("8ECF3");
  expect(normalizeHexSerial("08ECF3")).toBe("8ECF3");
});

test("otaServerScript restricts routes to allowlisted OTA files on loopback for the given prefix", () => {
  const src = otaServerScript("/tmp/ota/public", 46_245, "Life");
  expect(src).toContain('hostname: "127.0.0.1"');
  expect(src).toContain("port: 46245");
  expect(src).toContain("/^\\/Life-[0-9.]+\\.ipa$/");
  expect(src).toContain("/manifest.plist");
  expect(src).toContain("status: 404");
});

test("otaLaunchAgentPlist sets KeepAlive and RunAtLoad for the given label", () => {
  const plist = otaLaunchAgentPlist({
    bunPath: "/opt/homebrew/bin/bun",
    label: "com.example.life.ota",
    logPath: "/tmp/ota.log",
    scriptPath: "/tmp/serve.ts",
  });
  expect(plist).toContain("<string>com.example.life.ota</string>");
  expect(plist).toContain("<string>/tmp/serve.ts</string>");
  expect(plist).toContain("<key>KeepAlive</key>");
});
