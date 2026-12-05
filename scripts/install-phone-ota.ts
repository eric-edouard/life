import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildNumber, clock } from "@life/server/src/core/clock";
import { $ } from "bun";
import project from "../apps/voice/apps/ios/project.yml";
import { archive as archiveDsyms } from "../apps/voice/scripts/dsyms";
import { inHeavyLane } from "./heavy-lane";

// Fast remote Ad Hoc OTA install over private tailnet HTTPS (`tailscale serve --bg --https=<port>`):
//   bun run install:phone:ota [--notes "what changed"] [--port 8445] [--debug] [--refresh-profile] [--no-serve]
//   bun run install:phone:dev [--notes "what changed"] [--port 8444] [--release] [--refresh-profile] [--no-serve]
// Default (`prod`) builds the full `Life` app (Bluetooth, Watch, Widgets, notification extensions) in Release;
// `--dev` builds the slim phone-only `LifeDev` variant (`DEV_VARIANT`, Bluetooth off) in Debug.
// Both share one locally cached `Apple Distribution` cert in `life-dev-signing.keychain-db`, bootstrap `IOS_APP_ADHOC`
// profiles via `asc`, and serve `index.html` + `manifest.plist` + `.ipa` from a standing folder outside any worktree.

const SIGNING_CERT = "Apple Distribution";
const VOICE_SUPPORT_DIR = join(
  homedir(),
  "Library/Application Support/Life/voice"
);
const PROFILES_DIR = join(
  homedir(),
  "Library/Developer/Xcode/UserData/Provisioning Profiles"
);
const SIGNING_KEYCHAIN = join(
  homedir(),
  "Library/Keychains/life-dev-signing.keychain-db"
);
const KEYCHAIN_PASS_FILE = join(VOICE_SUPPORT_DIR, "ota-dev/keychain.pass");
const ROOT = join(import.meta.dir, "..");
const IOS = join(ROOT, "apps/voice/apps/ios");

const TRAILING_DOT = /\.$/;
const NON_HEX = /[^0-9a-fA-F]/g;
const LEADING_ZEROES = /^0+/;
const QUOTED = /"([^"]+)"/g;
const AD_HOC_DEVICE_CLASSES = new Set(["IPHONE", "IPAD", "APPLE_WATCH"]);

export type OtaVariantKind = "dev" | "prod";

export interface OtaTargetSpec {
  bundleId: string;
  name: string;
  profileName: string;
}

export interface OtaVariant {
  bundleId: string;
  defaultConfiguration: "Debug" | "Release";
  defaultPort: number;
  derivedDirName: string;
  hint: string;
  ipaPrefix: string;
  kind: OtaVariantKind;
  launchLabel: string;
  localPort: number;
  otaDirName: string;
  scheme: string;
  targets: OtaTargetSpec[];
  title: string;
}

export function otaVariantOf(
  kind: OtaVariantKind,
  baseBundleId: string
): OtaVariant {
  if (kind === "dev") {
    const bundleId = `${baseBundleId}.dev`;
    return {
      bundleId,
      defaultConfiguration: "Debug",
      defaultPort: 8444,
      derivedDirName: "phone-dev",
      hint: "Tailscale-only Ad Hoc build. Pendant Bluetooth is off.",
      ipaPrefix: "LifeDev",
      kind: "dev",
      launchLabel: `${baseBundleId}.ota-dev`,
      localPort: 46_244,
      otaDirName: "ota-dev",
      scheme: "LifeDev",
      targets: [{ bundleId, name: "Life Dev", profileName: "Life Dev AdHoc" }],
      title: "Life Dev",
    };
  }
  return {
    bundleId: baseBundleId,
    defaultConfiguration: "Release",
    defaultPort: 8445,
    derivedDirName: "phone-ota",
    hint: "Tailscale-only Ad Hoc build. Full app (Bluetooth, Watch, Widgets).",
    ipaPrefix: "Life",
    kind: "prod",
    launchLabel: `${baseBundleId}.ota`,
    localPort: 46_245,
    otaDirName: "ota",
    scheme: "Life",
    targets: [
      { bundleId: baseBundleId, name: "Life", profileName: "Life AdHoc" },
      {
        bundleId: `${baseBundleId}.widgets`,
        name: "Life Widgets",
        profileName: "Life Widgets AdHoc",
      },
      {
        bundleId: `${baseBundleId}.notification-service`,
        name: "Life Notification Service",
        profileName: "Life Notification Service AdHoc",
      },
      {
        bundleId: `${baseBundleId}.notification-content`,
        name: "Life Notification Content",
        profileName: "Life Notification Content AdHoc",
      },
      {
        bundleId: `${baseBundleId}.watchkitapp`,
        name: "Life Watch",
        profileName: "Life Watch AdHoc",
      },
      {
        bundleId: `${baseBundleId}.watchkitapp.widgets`,
        name: "Life Watch Widgets",
        profileName: "Life Watch Widgets AdHoc",
      },
    ],
    title: "Life",
  };
}

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export function exportOptionsPlist(opts: {
  profiles: Record<string, string>;
  teamId: string;
}): string {
  const entries = Object.entries(opts.profiles)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([bundleId, profileName]) =>
        `    <key>${escapeXml(bundleId)}</key>\n    <string>${escapeXml(profileName)}</string>`
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>compileBitcode</key>
  <false/>
  <key>destination</key>
  <string>export</string>
  <key>method</key>
  <string>release-testing</string>
  <key>provisioningProfiles</key>
  <dict>
${entries}
  </dict>
  <key>signingCertificate</key>
  <string>${SIGNING_CERT}</string>
  <key>signingStyle</key>
  <string>manual</string>
  <key>stripSwiftSymbols</key>
  <false/>
  <key>teamID</key>
  <string>${escapeXml(opts.teamId)}</string>
  <key>thinning</key>
  <string>&lt;none&gt;</string>
</dict>
</plist>
`;
}

export function otaManifestPlist(opts: {
  bundleId: string;
  ipaUrl: string;
  title: string;
  version: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>
          <string>software-package</string>
          <key>url</key>
          <string>${escapeXml(opts.ipaUrl)}</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>${escapeXml(opts.bundleId)}</string>
        <key>bundle-version</key>
        <string>${escapeXml(opts.version)}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>${escapeXml(opts.title)}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
`;
}

export function otaInstallLink(manifestUrl: string): string {
  return `itms-services://?action=download-manifest&url=${encodeURIComponent(manifestUrl)}`;
}

export function otaLandingHtml(opts: {
  branch: string;
  build: string;
  builtAt: string;
  commit: string;
  hint: string;
  installUrl: string;
  ipaBytes: number;
  notes?: string;
  title: string;
}): string {
  const mb = (opts.ipaBytes / (1024 * 1024)).toFixed(1);
  const noteBlock = opts.notes
    ? `<p class="notes">${escapeXml(opts.notes)}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Cache-Control" content="no-store">
  <title>${escapeXml(opts.title)} · ${escapeXml(opts.build)}</title>
  <style>
    :root { color-scheme: light dark; }
    body { font-family: -apple-system, system-ui, sans-serif; margin: 0; padding: 32px 20px; display: grid; place-items: center; min-height: 100svh; box-sizing: border-box; }
    main { max-width: 360px; width: 100%; text-align: center; }
    h1 { font-size: 24px; margin: 0 0 8px; }
    .meta { opacity: 0.7; font-size: 14px; line-height: 1.5; margin: 0 0 24px; font-variant-numeric: tabular-nums; }
    .notes { background: color-mix(in srgb, currentColor 8%, transparent); border-radius: 12px; padding: 12px 14px; font-size: 14px; margin: 0 0 24px; text-align: left; }
    a.install { display: block; padding: 15px 20px; border-radius: 14px; background: #111; color: #fff; text-decoration: none; font-weight: 600; font-size: 17px; }
    @media (prefers-color-scheme: dark) { a.install { background: #fff; color: #111; } }
    .hint { opacity: 0.55; font-size: 12px; margin-top: 16px; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeXml(opts.title)}</h1>
    <p class="meta">Build ${escapeXml(opts.build)} · ${escapeXml(opts.commit)}<br>${escapeXml(opts.branch)} · ${mb} MB · ${escapeXml(opts.builtAt)}</p>
    ${noteBlock}
    <a class="install" href="${escapeXml(opts.installUrl)}">Install ${escapeXml(opts.title)}</a>
    <p class="hint">${escapeXml(opts.hint)}</p>
  </main>
</body>
</html>
`;
}

export function parseTailscaleHost(statusJson: string): string {
  const parsed = JSON.parse(statusJson) as {
    BackendState?: string;
    Self?: { DNSName?: string };
  };
  if (parsed.BackendState && parsed.BackendState !== "Running") {
    throw new Error(`Tailscale is ${parsed.BackendState}; start it first`);
  }
  const host = parsed.Self?.DNSName?.replace(TRAILING_DOT, "") ?? "";
  if (!host) {
    throw new Error("Tailscale returned no MagicDNS hostname (Self.DNSName)");
  }
  return host;
}

export function normalizeHexSerial(raw: string): string {
  return raw.replaceAll(NON_HEX, "").replace(LEADING_ZEROES, "").toUpperCase();
}

export function otaServerScript(
  publicDir: string,
  port: number,
  ipaPrefix: string
): string {
  return `import { join } from "node:path";
const DIR = ${JSON.stringify(publicDir)};
const IPA = /^\\/${ipaPrefix}-[0-9.]+\\.ipa$/;
Bun.serve({
  hostname: "127.0.0.1",
  port: ${port},
  fetch: async (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/health") return new Response("ok\\n");
    if (path === "/" || path === "/index.html") {
      return new Response(Bun.file(join(DIR, "index.html")), {
        headers: { "cache-control": "no-store", "content-type": "text/html; charset=utf-8" },
      });
    }
    if (path === "/manifest.plist") {
      return new Response(Bun.file(join(DIR, "manifest.plist")), {
        headers: { "cache-control": "no-store", "content-type": "application/xml; charset=utf-8" },
      });
    }
    if (IPA.test(path)) {
      const file = Bun.file(join(DIR, path.slice(1)));
      if (await file.exists()) {
        return new Response(file, {
          headers: { "cache-control": "no-store", "content-type": "application/octet-stream" },
        });
      }
    }
    return new Response("not found\\n", { status: 404 });
  },
});
`;
}

export function otaLaunchAgentPlist(opts: {
  bunPath: string;
  label: string;
  logPath: string;
  scriptPath: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>KeepAlive</key>
  <true/>
  <key>Label</key>
  <string>${escapeXml(opts.label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(opts.bunPath)}</string>
    <string>run</string>
    <string>${escapeXml(opts.scriptPath)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardErrorPath</key>
  <string>${escapeXml(opts.logPath)}</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(opts.logPath)}</string>
</dict>
</plist>
`;
}

async function waitHealthy(
  check: () => Promise<boolean>,
  attempts: number
): Promise<boolean> {
  if (attempts <= 0) {
    return false;
  }
  if (await check()) {
    return true;
  }
  await Bun.sleep(100);
  return waitHealthy(check, attempts - 1);
}

async function ensureLocalOtaServer(opts: {
  ipaPrefix: string;
  launchLabel: string;
  localPort: number;
  otaDir: string;
  publicDir: string;
}): Promise<void> {
  const scriptPath = join(opts.otaDir, "serve.ts");
  const expectedScript = otaServerScript(
    opts.publicDir,
    opts.localPort,
    opts.ipaPrefix
  );
  const logPath = join(homedir(), "Library/Logs", `${opts.launchLabel}.log`);
  const launchPlist = join(
    homedir(),
    "Library/LaunchAgents",
    `${opts.launchLabel}.plist`
  );
  const expectedPlist = otaLaunchAgentPlist({
    bunPath: process.execPath,
    label: opts.launchLabel,
    logPath,
    scriptPath,
  });

  const isHealthy = async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${opts.localPort}/health`);
      return res.ok;
    } catch {
      return false;
    }
  };

  const scriptChanged =
    !existsSync(scriptPath) ||
    (await Bun.file(scriptPath).text()) !== expectedScript;
  const plistChanged =
    !existsSync(launchPlist) ||
    (await Bun.file(launchPlist).text()) !== expectedPlist;

  if (!(scriptChanged || plistChanged) && (await isHealthy())) {
    return;
  }

  await mkdir(dirname(launchPlist), { recursive: true });
  await mkdir(opts.otaDir, { recursive: true });
  await Bun.write(scriptPath, expectedScript);
  await Bun.write(launchPlist, expectedPlist);

  const uid = process.getuid?.() ?? 501;
  const domain = `gui/${uid}`;
  await $`launchctl bootout ${`${domain}/${opts.launchLabel}`}`
    .quiet()
    .nothrow();
  await $`launchctl bootstrap ${domain} ${launchPlist}`.quiet();

  if (!(await waitHealthy(isHealthy, 20))) {
    throw new Error(
      `local OTA server did not start on 127.0.0.1:${opts.localPort}`
    );
  }
}

export function parseCliArgs(argv: string[], baseBundleId: string) {
  const flagValue = (flag: string) => {
    const at = argv.indexOf(flag);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const kind: OtaVariantKind = argv.includes("--dev") ? "dev" : "prod";
  const variant = otaVariantOf(kind, baseBundleId);
  const portRaw = flagValue("--port");
  const port = portRaw ? Number(portRaw) : variant.defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`invalid --port: ${portRaw}`);
  }
  let configuration: "Debug" | "Release" = variant.defaultConfiguration;
  if (argv.includes("--release")) {
    configuration = "Release";
  } else if (argv.includes("--debug")) {
    configuration = "Debug";
  }
  return {
    configuration,
    notes: flagValue("--notes"),
    port,
    refreshProfile: argv.includes("--refresh-profile"),
    serve: !argv.includes("--no-serve"),
    variant,
  };
}

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const out = await run();
  console.log(`${name}: ${((performance.now() - start) / 1000).toFixed(1)} s`);
  return out;
}

const ascJson = async <T>(...args: string[]) =>
  (await $`asc ${args} --output json`.quiet().json()) as T;

async function ensureSigningKeychain(): Promise<string> {
  await mkdir(dirname(KEYCHAIN_PASS_FILE), { recursive: true });
  let pass: string;
  if (existsSync(SIGNING_KEYCHAIN) && existsSync(KEYCHAIN_PASS_FILE)) {
    pass = (await Bun.file(KEYCHAIN_PASS_FILE).text()).trim();
  } else {
    pass = randomBytes(24).toString("hex");
    await rm(SIGNING_KEYCHAIN, { force: true });
    await $`security create-keychain -p ${pass} ${SIGNING_KEYCHAIN}`.quiet();
    await $`security set-keychain-settings ${SIGNING_KEYCHAIN}`.quiet();
    await Bun.write(KEYCHAIN_PASS_FILE, `${pass}\n`, { mode: 0o600 });
  }
  await $`security unlock-keychain -p ${pass} ${SIGNING_KEYCHAIN}`.quiet();
  const listed = await $`security list-keychains -d user`.quiet().text();
  const keychains = [...listed.matchAll(QUOTED)]
    .map((m) => m[1] ?? "")
    .filter(Boolean);
  if (!keychains.includes(SIGNING_KEYCHAIN)) {
    await $`security list-keychains -d user -s ${[...keychains, SIGNING_KEYCHAIN]}`.quiet();
  }
  return pass;
}

async function findLocalDistributionSerial(
  teamId: string
): Promise<string | null> {
  if (!existsSync(SIGNING_KEYCHAIN)) {
    return null;
  }
  const identities =
    await $`security find-identity -v -p codesigning ${SIGNING_KEYCHAIN}`
      .quiet()
      .nothrow()
      .text();
  const match = identities.match(
    new RegExp(`"(${SIGNING_CERT}: [^"]*\\(${teamId}\\))"`)
  );
  if (!match?.[1]) {
    return null;
  }
  const pem =
    await $`security find-certificate -c ${match[1]} -p ${SIGNING_KEYCHAIN}`
      .quiet()
      .text();
  const serialOut =
    await $`/usr/bin/openssl x509 -noout -serial < ${Buffer.from(pem)}`
      .quiet()
      .text();
  const serial = serialOut.split("=")[1]?.trim() ?? "";
  return serial ? normalizeHexSerial(serial) : null;
}

async function ensureLocalDistributionCert(
  teamId: string,
  keychainPass: string
): Promise<string> {
  const existing = await findLocalDistributionSerial(teamId);
  if (existing) {
    const certs = await ascJson<{
      data: { id: string; attributes: { serialNumber?: string } }[];
    }>("certificates", "list", "--certificate-type", "DISTRIBUTION");
    const found = certs.data.find(
      (c) =>
        c.attributes.serialNumber &&
        normalizeHexSerial(c.attributes.serialNumber) === existing
    );
    if (found) {
      return found.id;
    }
  }

  const work = await mkdtemp(join(tmpdir(), "life-ota-cert-"));
  try {
    const keyPath = join(work, "dist.key");
    const csrPath = join(work, "dist.csr");
    const derPath = join(work, "dist.cer");
    const pemPath = join(work, "dist.pem");
    const p12Path = join(work, "dist.p12");
    const created = await ascJson<{
      data: { id: string; attributes: { certificateContent: string } };
    }>(
      "certificates",
      "create",
      "--certificate-type",
      "DISTRIBUTION",
      "--generate-csr",
      "--key-out",
      keyPath,
      "--csr-out",
      csrPath
    );
    await Bun.write(
      derPath,
      Buffer.from(created.data.attributes.certificateContent, "base64")
    );
    await $`/usr/bin/openssl x509 -inform DER -in ${derPath} -out ${pemPath}`.quiet();
    const pass = randomBytes(16).toString("hex");
    await $`/usr/bin/openssl pkcs12 -export -out ${p12Path} -inkey ${keyPath} -in ${pemPath} -passout ${`pass:${pass}`}`.quiet();
    await $`security import ${p12Path} -k ${SIGNING_KEYCHAIN} -P ${pass} -T /usr/bin/codesign -T /usr/bin/security -A`.quiet();
    await $`security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${keychainPass} ${SIGNING_KEYCHAIN}`.quiet();
    return created.data.id;
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}

interface CachedProfile {
  expiresAt: string;
  profileName: string;
  profilePath: string;
  profileUuid: string;
}

interface SigningCache {
  profiles: Record<string, CachedProfile>;
}

async function ensureAdHocSigning(opts: {
  force: boolean;
  otaDir: string;
  targets: OtaTargetSpec[];
  teamId: string;
}): Promise<Record<string, string>> {
  const keychainPass = await ensureSigningKeychain();
  const cachePath = join(opts.otaDir, "signing.json");
  const now = clock().getTime();
  if (!opts.force && existsSync(cachePath)) {
    const { profiles } = (await Bun.file(
      cachePath
    ).json()) as Partial<SigningCache>;
    const allValid =
      profiles !== undefined &&
      opts.targets.every((target) => {
        const entry = profiles[target.bundleId];
        return (
          entry !== undefined &&
          entry.profileName === target.profileName &&
          existsSync(entry.profilePath) &&
          Date.parse(entry.expiresAt) - now > 24 * 60 * 60 * 1000
        );
      });
    if (allValid && (await findLocalDistributionSerial(opts.teamId))) {
      return Object.fromEntries(
        opts.targets.map((t) => [t.bundleId, t.profileName])
      );
    }
  }

  return await step("adhoc signing", async () => {
    const certId = await ensureLocalDistributionCert(opts.teamId, keychainPass);
    const [bundleList, devices, existingProfiles] = await Promise.all([
      ascJson<{
        data: { id: string; attributes: { identifier: string } }[];
      }>("bundle-ids", "list", "--paginate"),
      ascJson<{
        data: {
          id: string;
          attributes: { deviceClass: string; platform: string; status: string };
        }[];
      }>("devices", "list", "--paginate"),
      ascJson<{
        data: { id: string; attributes: { name: string } }[];
      }>("profiles", "list", "--profile-type", "IOS_APP_ADHOC", "--paginate"),
    ]);

    const iosDeviceIds = devices.data
      .filter(
        (d) =>
          d.attributes.status === "ENABLED" &&
          d.attributes.platform === "IOS" &&
          AD_HOC_DEVICE_CLASSES.has(d.attributes.deviceClass)
      )
      .map((d) => d.id);
    if (iosDeviceIds.length === 0) {
      throw new Error(
        "no enabled iPhone, iPad, or Apple Watch registered in App Store Connect"
      );
    }

    const bundleIdsByIdentifier = new Map(
      bundleList.data.map((b) => [b.attributes.identifier, b.id])
    );
    const wantedProfileNames = new Set(opts.targets.map((t) => t.profileName));
    await Promise.all(
      existingProfiles.data
        .filter((old) => wantedProfileNames.has(old.attributes.name))
        .map((old) => $`asc profiles delete --id ${old.id} --confirm`.quiet())
    );

    await mkdir(PROFILES_DIR, { recursive: true });
    const createdEntries = await Promise.all(
      opts.targets.map(async (target): Promise<[string, CachedProfile]> => {
        let bundleRecordId = bundleIdsByIdentifier.get(target.bundleId);
        if (!bundleRecordId) {
          const createdBundle = await ascJson<{ data: { id: string } }>(
            "bundle-ids",
            "create",
            "--identifier",
            target.bundleId,
            "--name",
            target.name,
            "--platform",
            "IOS"
          );
          bundleRecordId = createdBundle.data.id;
        }

        const created = await ascJson<{
          data: {
            id: string;
            attributes: {
              expirationDate: string;
              name: string;
              profileContent: string;
              uuid: string;
            };
          };
        }>(
          "profiles",
          "create",
          "--name",
          target.profileName,
          "--profile-type",
          "IOS_APP_ADHOC",
          "--bundle",
          bundleRecordId,
          "--certificate",
          certId,
          "--device",
          iosDeviceIds.join(",")
        );

        const profilePath = join(
          PROFILES_DIR,
          `${created.data.attributes.uuid}.mobileprovision`
        );
        await Bun.write(
          profilePath,
          Buffer.from(created.data.attributes.profileContent, "base64")
        );
        return [
          target.bundleId,
          {
            expiresAt: created.data.attributes.expirationDate,
            profileName: created.data.attributes.name,
            profilePath,
            profileUuid: created.data.attributes.uuid,
          },
        ];
      })
    );
    const cachedProfiles = Object.fromEntries(createdEntries);

    const cache: SigningCache = { profiles: cachedProfiles };
    await mkdir(opts.otaDir, { recursive: true });
    await Bun.write(cachePath, `${JSON.stringify(cache, null, 2)}\n`);
    return Object.fromEntries(
      opts.targets.map((t) => [t.bundleId, t.profileName])
    );
  });
}

async function main() {
  await inHeavyLane("release");

  const baseBundleId: string = project.settings.base.PHONE_BUNDLE_ID;
  const opts = parseCliArgs(process.argv.slice(2), baseBundleId);
  const { variant } = opts;
  const teamId: string = project.settings.base.DEVELOPMENT_TEAM;
  const marketingVersion: string = project.settings.base.MARKETING_VERSION;
  const build = buildNumber();
  const otaDir = join(VOICE_SUPPORT_DIR, variant.otaDirName);
  const publicDir = join(otaDir, "public");

  const profiles = await ensureAdHocSigning({
    force: opts.refreshProfile,
    otaDir,
    targets: variant.targets,
    teamId,
  });

  const commonGitDir = (
    await $`git rev-parse --path-format=absolute --git-common-dir`
      .cwd(ROOT)
      .text()
  ).trim();
  const commonRoot = dirname(commonGitDir);
  const derived = join(ROOT, ".build", variant.derivedDirName);
  const spmCache = join(commonRoot, ".build/spm-cache");
  const archivePath = join(derived, `${variant.scheme}.xcarchive`);
  const exportDir = join(derived, "export");
  const exportPlist = join(derived, "ExportOptions.plist");

  const dirty =
    (await $`git diff --quiet HEAD`.cwd(ROOT).nothrow()).exitCode !== 0;
  const sha = (await $`git rev-parse --short HEAD`.cwd(ROOT).text()).trim();
  const commit = `${sha}${dirty ? "+" : ""}`;
  const branch = (
    await $`git rev-parse --abbrev-ref HEAD`.cwd(ROOT).text()
  ).trim();

  await step("xcodegen", () =>
    $`xcodegen generate --use-cache --quiet`.cwd(IOS)
  );

  await mkdir(derived, { recursive: true });
  await rm(archivePath, { force: true, recursive: true });
  await rm(exportDir, { force: true, recursive: true });

  const archiveFlags = [
    "-project",
    "Life.xcodeproj",
    "-scheme",
    variant.scheme,
    "-configuration",
    opts.configuration,
    "-destination",
    "generic/platform=iOS",
    "-derivedDataPath",
    derived,
    "-clonedSourcePackagesDirPath",
    spmCache,
    "-archivePath",
    archivePath,
    "-skipPackagePluginValidation",
    `CURRENT_PROJECT_VERSION=${build}`,
    "COMPILER_INDEX_STORE_ENABLE=NO",
    ...(opts.configuration === "Debug"
      ? ["DEBUG_INFORMATION_FORMAT=dwarf"]
      : []),
    "-quiet",
    "archive",
  ];
  await step(`archive (${variant.scheme}, ${opts.configuration})`, () =>
    $`xcodebuild ${archiveFlags}`.cwd(IOS)
  );
  if (opts.configuration === "Release") {
    await step("dsyms", () =>
      archiveDsyms(join(archivePath, "dSYMs"), "*.dSYM", commit)
    );
  }

  await Bun.write(exportPlist, exportOptionsPlist({ profiles, teamId }));
  await step("export ipa", () =>
    $`xcodebuild -exportArchive -archivePath ${archivePath} -exportPath ${exportDir} -exportOptionsPlist ${exportPlist} -quiet`.cwd(
      IOS
    )
  );

  const exportedIpa = join(exportDir, `${variant.scheme}.ipa`);
  if (!existsSync(exportedIpa)) {
    throw new Error(`expected ${exportedIpa} after exportArchive`);
  }

  const host = opts.serve
    ? parseTailscaleHost(await $`tailscale status --json`.quiet().text())
    : "localhost";
  const baseUrl =
    opts.port === 443 ? `https://${host}` : `https://${host}:${opts.port}`;
  const ipaName = `${variant.ipaPrefix}-${build}.ipa`;
  const ipaUrl = `${baseUrl}/${ipaName}`;
  const manifestUrl = `${baseUrl}/manifest.plist?v=${build}`;
  const installUrl = otaInstallLink(manifestUrl);

  await mkdir(publicDir, { recursive: true });
  const otaIpa = join(publicDir, ipaName);
  await cp(exportedIpa, otaIpa);
  const ipaBytes = (await stat(otaIpa)).size;

  await Bun.write(
    join(publicDir, "manifest.plist"),
    otaManifestPlist({
      bundleId: variant.bundleId,
      ipaUrl,
      title: variant.title,
      version: `${marketingVersion}.${build}`,
    })
  );
  await Bun.write(
    join(publicDir, "index.html"),
    otaLandingHtml({
      branch,
      build,
      builtAt: `${clock().toISOString().slice(0, 16).replace("T", " ")} UTC`,
      commit,
      hint: variant.hint,
      installUrl,
      ipaBytes,
      notes: opts.notes,
      title: variant.title,
    })
  );

  const oldIpas = (await readdir(publicDir)).filter(
    (name) =>
      name !== ipaName &&
      name.startsWith(`${variant.ipaPrefix}-`) &&
      name.endsWith(".ipa")
  );
  await Promise.all(
    oldIpas.map((name) => rm(join(publicDir, name), { force: true }))
  );

  if (opts.serve) {
    await step("ota server", () =>
      ensureLocalOtaServer({
        ipaPrefix: variant.ipaPrefix,
        launchLabel: variant.launchLabel,
        localPort: variant.localPort,
        otaDir,
        publicDir,
      })
    );
    await step("tailscale serve", () =>
      $`tailscale serve --bg --https=${String(opts.port)} http://127.0.0.1:${String(variant.localPort)}`.quiet()
    );
  }

  console.log(
    `\n${variant.title} ${build} (${commit}, ${(ipaBytes / (1024 * 1024)).toFixed(1)} MB)`
  );
  console.log(`Install page: ${baseUrl}/`);
  console.log(`Direct link:  ${installUrl}`);
}

if (import.meta.main) {
  await main();
}
