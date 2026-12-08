import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import project from "../apps/voice/apps/ios/project.yml";
import {
  exportOptionsPlist,
  otaInstallLink,
  otaLaunchAgentPlist,
  otaManifestPlist,
  otaVariantOf,
  parseChanges,
  parseCliArgs,
  parseTailscaleHost,
} from "./install-phone-ota";
import {
  type OtaBuild,
  type OtaEvent,
  otaHandlerOf,
  otaLandingHtml,
  statusOf,
} from "./ota-server";
import { normalizeHexSerial } from "./ota-signing";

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
      type?: string;
    }
  >;
  const expected = new Set<string>();
  const visit = (name: string) => {
    const spec = targets[name];
    if (!spec) {
      return;
    }
    const rawId = spec.settings?.base?.PRODUCT_BUNDLE_IDENTIFIER;
    // A static framework is linked into its host's binary: no bundle of its own to sign.
    if (rawId && spec.type !== "framework.static") {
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

test("otaLandingHtml reads status.json on every show and writes only text", () => {
  const html = otaLandingHtml({ hint: "Tailscale <only>", title: "Life" });
  expect(html).toContain("Install Life");
  expect(html).toContain("Tailscale &#60;only&#62;");
  expect(html).toContain('fetch("/status.json"');
  expect(html).toContain("visibilitychange");
  expect(html).not.toContain("innerHTML");
});

test("parseChanges keeps tabs inside a subject", () => {
  expect(
    parseChanges("abc1234\t2026-12-06T10:00:00+07:00\tFix\tthe pad\n\n")
  ).toEqual([
    {
      at: "2026-12-06T10:00:00+07:00",
      sha: "abc1234",
      subject: "Fix\tthe pad",
    },
  ]);
});

test("statusOf: installed is the last whole download; an install under way shows until done or stale", () => {
  const latest = { build: "2" } as OtaBuild;
  const now = Date.parse("2026-12-06T10:00:00Z");
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const events: OtaEvent[] = [
    { at: at(60), build: "1", commit: "a", kind: "downloaded" },
    { at: at(1), build: "2", kind: "asked" },
    { at: at(0.5), build: "2", kind: "downloading" },
  ];
  const sending = { sent: 5, total: 10 };
  expect(statusOf(latest, events, now, sending)).toEqual({
    installed: { at: at(60), build: "1", commit: "a" },
    latest,
    progress: { at: at(0.5), kind: "downloading", sent: 5, total: 10 },
  });
  expect(statusOf(latest, events, now + 10 * 60_000, null).progress).toBeNull();
  const done: OtaEvent[] = [
    ...events,
    { at: at(0), build: "2", kind: "downloaded" },
  ];
  const status = statusOf(latest, done, now, null);
  expect(status.installed?.build).toBe("2");
  expect(status.progress).toBeNull();
  expect(statusOf(null, [], now, null)).toEqual({
    installed: null,
    latest: null,
    progress: null,
  });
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

test("otaHandlerOf serves only its routes, logs a whole download, and leaves HEAD unlogged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ota-"));
  writeFileSync(join(dir, "manifest.plist"), "<plist/>");
  writeFileSync(join(dir, "Life-1.2.ipa"), "x".repeat(1000));
  writeFileSync(
    join(dir, "build.json"),
    JSON.stringify({ build: "1.2", commit: "abc" })
  );
  const eventsPath = join(dir, "events.jsonl");
  const handle = otaHandlerOf({
    eventsPath,
    hint: "",
    ipaPrefix: "Life",
    port: 0,
    publicDir: dir,
    title: "Life",
  });
  const get = (path: string, method = "GET") =>
    handle(new Request(`http://127.0.0.1${path}`, { method }));
  expect((await get("/build.json")).status).toBe(404);
  expect((await get("/Other-1.2.ipa")).status).toBe(404);
  expect((await get("/../secret")).status).toBe(404);
  await get("/manifest.plist", "HEAD");
  await get("/Life-1.2.ipa", "HEAD");
  await (await get("/manifest.plist")).text();
  expect((await (await get("/Life-1.2.ipa")).text()).length).toBe(1000);
  const kinds = readFileSync(eventsPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).kind);
  expect(kinds).toEqual(["asked", "downloading", "downloaded"]);
  const status = await (await get("/status.json")).json();
  expect(status.installed.build).toBe("1.2");
  expect(status.progress).toBeNull();
});
