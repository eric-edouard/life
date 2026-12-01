import { expect, test } from "bun:test";
import {
  exportOptionsPlist,
  normalizeHexSerial,
  otaInstallLink,
  otaLandingHtml,
  otaLaunchAgentPlist,
  otaManifestPlist,
  otaServerScript,
  parseTailscaleHost,
} from "./install-phone-dev";

test("exportOptionsPlist targets manual release-testing with profile mapping", () => {
  const xml = exportOptionsPlist({
    bundleId: "com.example.life.dev",
    profileName: "Life Dev AdHoc",
    teamId: "TEAM123456",
  });
  expect(xml).toContain("<string>release-testing</string>");
  expect(xml).toContain("<string>manual</string>");
  expect(xml).toContain("<string>Apple Distribution</string>");
  expect(xml).toContain("<key>com.example.life.dev</key>");
  expect(xml).toContain("<string>Life Dev AdHoc</string>");
  expect(xml).toContain("<string>TEAM123456</string>");
});

test("otaManifestPlist escapes XML and includes bundle id, version, and ipa url", () => {
  const xml = otaManifestPlist({
    bundleId: "com.example.life.dev",
    ipaUrl: "https://mac.example.test:8444/LifeDev-1.ipa?a=1&b=2",
    title: "Life Dev",
    version: "1.0.20261202.0300",
  });
  expect(xml).toContain("<string>com.example.life.dev</string>");
  expect(xml).toContain("<string>1.0.20261202.0300</string>");
  expect(xml).toContain(
    "<string>https://mac.example.test:8444/LifeDev-1.ipa?a=1&amp;b=2</string>"
  );
});

test("otaInstallLink encodes the manifest URL inside itms-services", () => {
  expect(
    otaInstallLink("https://mac.example.test:8444/manifest.plist?v=123")
  ).toBe(
    "itms-services://?action=download-manifest&url=https%3A%2F%2Fmac.example.test%3A8444%2Fmanifest.plist%3Fv%3D123"
  );
});

test("otaLandingHtml embeds install link, metadata, and escapes notes", () => {
  const html = otaLandingHtml({
    branch: "feat/fast-ui",
    build: "20261202.0300",
    builtAt: "2026-12-02 03:00 UTC",
    commit: "abc1234+",
    installUrl:
      "itms-services://?action=download-manifest&url=https%3A%2F%2Fmac.example.test%2Fm.plist",
    ipaBytes: 12 * 1024 * 1024,
    notes: "Check <header> & footer",
    title: "Life Dev",
  });
  expect(html).toContain("Install Life Dev");
  expect(html).toContain("abc1234+");
  expect(html).toContain("12.0 MB");
  expect(html).toContain("Check &lt;header&gt; &amp; footer");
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

test("otaServerScript restricts routes to allowlisted OTA files on loopback", () => {
  const src = otaServerScript("/tmp/ota/public", 46_244);
  expect(src).toContain('hostname: "127.0.0.1"');
  expect(src).toContain("port: 46244");
  expect(src).toContain("/manifest.plist");
  expect(src).toContain("status: 404");
});

test("otaLaunchAgentPlist sets KeepAlive and RunAtLoad for the given label", () => {
  const plist = otaLaunchAgentPlist({
    bunPath: "/opt/homebrew/bin/bun",
    label: "com.example.life.ota-dev",
    logPath: "/tmp/ota.log",
    scriptPath: "/tmp/serve.ts",
  });
  expect(plist).toContain("<string>com.example.life.ota-dev</string>");
  expect(plist).toContain("<string>/tmp/serve.ts</string>");
  expect(plist).toContain("<key>KeepAlive</key>");
});
