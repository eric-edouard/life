import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildNumber, clock } from "@life/server/src/core/clock";
import { $ } from "bun";
import project from "../apps/voice/apps/ios/project.yml";
import { inHeavyLane } from "./heavy-lane";

// Fast remote OTA install of the slim phone-only dev variant (`LifeDev`, `com.ericedouard.life.dev`):
//   bun run install:phone:dev [--notes "what changed"] [--port 8444] [--release] [--refresh-profile] [--no-serve]
// Builds the current working tree (uncommitted changes included) in Debug by default with warm DerivedData, exports an
// Ad Hoc (`release-testing`) IPA using a locally cached `Apple Distribution` cert + `IOS_APP_ADHOC` profile (bootstrapped
// once via `asc`), writes `manifest.plist` and `index.html` to a standing folder outside any worktree, and exposes it
// on private tailnet-only HTTPS (`tailscale serve --bg --https=<port>`).

const DEFAULT_PORT = 8444;
const LOCAL_PORT = 46_244;
const LAUNCH_LABEL = "com.ericedouard.life.ota-dev";
const PROFILE_NAME = "Life Dev AdHoc";
const SIGNING_CERT = "Apple Distribution";
const OTA_DIR = join(
  homedir(),
  "Library/Application Support/Life/voice/ota-dev"
);
const PUBLIC_DIR = join(OTA_DIR, "public");
const LAUNCH_PLIST = join(
  homedir(),
  "Library/LaunchAgents",
  `${LAUNCH_LABEL}.plist`
);
const PROFILES_DIR = join(
  homedir(),
  "Library/Developer/Xcode/UserData/Provisioning Profiles"
);
const SIGNING_KEYCHAIN = join(
  homedir(),
  "Library/Keychains/life-dev-signing.keychain-db"
);
const KEYCHAIN_PASS_FILE = join(OTA_DIR, "keychain.pass");
const ROOT = join(import.meta.dir, "..");
const IOS = join(ROOT, "apps/voice/apps/ios");

const TRAILING_DOT = /\.$/;
const NON_HEX = /[^0-9a-fA-F]/g;
const LEADING_ZEROES = /^0+/;
const QUOTED = /"([^"]+)"/g;

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export function exportOptionsPlist(opts: {
  bundleId: string;
  profileName: string;
  teamId: string;
}): string {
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
    <key>${escapeXml(opts.bundleId)}</key>
    <string>${escapeXml(opts.profileName)}</string>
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
    <p class="hint">Tailscale-only Ad Hoc build. Pendant Bluetooth is off.</p>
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

export function otaServerScript(publicDir: string, port: number): string {
  return `import { join } from "node:path";
const DIR = ${JSON.stringify(publicDir)};
const IPA = /^\\/LifeDev-[0-9.]+\\.ipa$/;
Bun.serve({
  hostname: "127.0.0.1",
  port: ${port},
  fetch(req) {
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
      return new Response(file, {
        headers: { "cache-control": "no-store", "content-type": "application/octet-stream" },
      });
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

async function ensureLocalOtaServer(): Promise<void> {
  const scriptPath = join(OTA_DIR, "serve.ts");
  const expectedScript = otaServerScript(PUBLIC_DIR, LOCAL_PORT);
  const logPath = join(homedir(), "Library/Logs", `${LAUNCH_LABEL}.log`);
  const expectedPlist = otaLaunchAgentPlist({
    bunPath: process.execPath,
    label: LAUNCH_LABEL,
    logPath,
    scriptPath,
  });

  const isHealthy = async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${LOCAL_PORT}/health`);
      return res.ok;
    } catch {
      return false;
    }
  };

  const scriptChanged =
    !existsSync(scriptPath) ||
    (await Bun.file(scriptPath).text()) !== expectedScript;
  const plistChanged =
    !existsSync(LAUNCH_PLIST) ||
    (await Bun.file(LAUNCH_PLIST).text()) !== expectedPlist;

  if (!(scriptChanged || plistChanged) && (await isHealthy())) {
    return;
  }

  await mkdir(dirname(LAUNCH_PLIST), { recursive: true });
  await Bun.write(scriptPath, expectedScript);
  await Bun.write(LAUNCH_PLIST, expectedPlist);

  const uid = process.getuid?.() ?? 501;
  const domain = `gui/${uid}`;
  await $`launchctl bootout ${`${domain}/${LAUNCH_LABEL}`}`.quiet().nothrow();
  await $`launchctl bootstrap ${domain} ${LAUNCH_PLIST}`.quiet();

  if (!(await waitHealthy(isHealthy, 20))) {
    throw new Error(
      `local OTA server did not start on 127.0.0.1:${LOCAL_PORT}`
    );
  }
}

function parseCliArgs(argv: string[]) {
  const flagValue = (flag: string) => {
    const at = argv.indexOf(flag);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const portRaw = flagValue("--port");
  const port = portRaw ? Number(portRaw) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`invalid --port: ${portRaw}`);
  }
  return {
    configuration: argv.includes("--release") ? "Release" : "Debug",
    notes: flagValue("--notes"),
    port,
    refreshProfile: argv.includes("--refresh-profile"),
    serve: !argv.includes("--no-serve"),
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
  await mkdir(OTA_DIR, { recursive: true });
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
    new RegExp(`"${SIGNING_CERT}: [^"]*\\(${teamId}\\)"`)
  );
  if (!match) {
    return null;
  }
  const pem =
    await $`security find-certificate -c ${`${SIGNING_CERT}:`} -p ${SIGNING_KEYCHAIN}`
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

  const work = await mkdtemp(join(tmpdir(), "life-dev-cert-"));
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

async function ensureBundleId(bundleId: string): Promise<string> {
  const listed = await ascJson<{
    data: { id: string; attributes: { identifier: string } }[];
  }>("bundle-ids", "list", "--paginate");
  const existing = listed.data.find(
    (b) => b.attributes.identifier === bundleId
  );
  if (existing) {
    return existing.id;
  }
  const created = await ascJson<{ data: { id: string } }>(
    "bundle-ids",
    "create",
    "--identifier",
    bundleId,
    "--name",
    "Life Dev",
    "--platform",
    "IOS"
  );
  return created.data.id;
}

interface SigningCache {
  bundleId: string;
  expiresAt: string;
  profileName: string;
  profilePath: string;
  profileUuid: string;
}

async function ensureAdHocSigning(opts: {
  bundleId: string;
  force: boolean;
  teamId: string;
}): Promise<SigningCache> {
  const keychainPass = await ensureSigningKeychain();
  const cachePath = join(OTA_DIR, "signing.json");
  if (!opts.force && existsSync(cachePath)) {
    const cached = (await Bun.file(cachePath).json()) as SigningCache;
    const stillValid =
      cached.bundleId === opts.bundleId &&
      existsSync(cached.profilePath) &&
      Date.parse(cached.expiresAt) - clock().getTime() > 24 * 60 * 60 * 1000;
    if (stillValid && (await findLocalDistributionSerial(opts.teamId))) {
      return cached;
    }
  }

  return await step("adhoc signing", async () => {
    const certId = await ensureLocalDistributionCert(opts.teamId, keychainPass);
    const bundleRecordId = await ensureBundleId(opts.bundleId);
    const devices = await ascJson<{
      data: {
        id: string;
        attributes: { deviceClass: string; platform: string; status: string };
      }[];
    }>("devices", "list", "--paginate");
    const iosDeviceIds = devices.data
      .filter(
        (d) =>
          d.attributes.status === "ENABLED" &&
          d.attributes.platform === "IOS" &&
          (d.attributes.deviceClass === "IPHONE" ||
            d.attributes.deviceClass === "IPAD")
      )
      .map((d) => d.id);
    if (iosDeviceIds.length === 0) {
      throw new Error(
        "no enabled iPhone or iPad registered in App Store Connect"
      );
    }

    const existingProfiles = await ascJson<{
      data: { id: string; attributes: { name: string } }[];
    }>("profiles", "list", "--profile-type", "IOS_APP_ADHOC", "--paginate");
    await Promise.all(
      existingProfiles.data
        .filter((old) => old.attributes.name === PROFILE_NAME)
        .map((old) => $`asc profiles delete --id ${old.id} --confirm`.quiet())
    );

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
      PROFILE_NAME,
      "--profile-type",
      "IOS_APP_ADHOC",
      "--bundle",
      bundleRecordId,
      "--certificate",
      certId,
      "--device",
      iosDeviceIds.join(",")
    );

    await mkdir(PROFILES_DIR, { recursive: true });
    const profilePath = join(
      PROFILES_DIR,
      `${created.data.attributes.uuid}.mobileprovision`
    );
    await Bun.write(
      profilePath,
      Buffer.from(created.data.attributes.profileContent, "base64")
    );
    const cache: SigningCache = {
      bundleId: opts.bundleId,
      expiresAt: created.data.attributes.expirationDate,
      profileName: created.data.attributes.name,
      profilePath,
      profileUuid: created.data.attributes.uuid,
    };
    await mkdir(OTA_DIR, { recursive: true });
    await Bun.write(cachePath, `${JSON.stringify(cache, null, 2)}\n`);
    return cache;
  });
}

function projectNeedsGenerate(): boolean {
  const pbx = join(IOS, "Life.xcodeproj/project.pbxproj");
  if (!existsSync(pbx)) {
    return true;
  }
  return statSync(join(IOS, "project.yml")).mtimeMs > statSync(pbx).mtimeMs;
}

async function main() {
  await inHeavyLane("release");

  const opts = parseCliArgs(process.argv.slice(2));
  const teamId: string = project.settings.base.DEVELOPMENT_TEAM;
  const bundleId = `${project.settings.base.PHONE_BUNDLE_ID}.dev`;
  const marketingVersion: string = project.settings.base.MARKETING_VERSION;
  const title = "Life Dev";
  const build = buildNumber();

  const signing = await ensureAdHocSigning({
    bundleId,
    force: opts.refreshProfile,
    teamId,
  });

  const commonGitDir = (
    await $`git rev-parse --path-format=absolute --git-common-dir`
      .cwd(ROOT)
      .text()
  ).trim();
  const commonRoot = dirname(commonGitDir);
  const derived = join(ROOT, ".build/phone-dev");
  const spmCache = join(commonRoot, ".build/spm-cache");
  const archivePath = join(derived, "LifeDev.xcarchive");
  const exportDir = join(derived, "export");
  const exportPlist = join(derived, "ExportOptions.plist");

  const dirty =
    (await $`git diff --quiet HEAD`.cwd(ROOT).nothrow()).exitCode !== 0;
  const sha = (await $`git rev-parse --short HEAD`.cwd(ROOT).text()).trim();
  const commit = `${sha}${dirty ? "+" : ""}`;
  const branch = (
    await $`git rev-parse --abbrev-ref HEAD`.cwd(ROOT).text()
  ).trim();

  if (projectNeedsGenerate()) {
    await step("xcodegen", () => $`xcodegen generate --quiet`.cwd(IOS));
  }

  await mkdir(derived, { recursive: true });
  await rm(archivePath, { force: true, recursive: true });
  await rm(exportDir, { force: true, recursive: true });

  const archiveFlags = [
    "-project",
    "Life.xcodeproj",
    "-scheme",
    "LifeDev",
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
  await step(`archive (${opts.configuration})`, () =>
    $`xcodebuild ${archiveFlags}`.cwd(IOS)
  );

  await Bun.write(
    exportPlist,
    exportOptionsPlist({
      bundleId,
      profileName: signing.profileName,
      teamId,
    })
  );
  await step("export ipa", () =>
    $`xcodebuild -exportArchive -archivePath ${archivePath} -exportPath ${exportDir} -exportOptionsPlist ${exportPlist} -quiet`.cwd(
      IOS
    )
  );

  const exportedIpa = join(exportDir, "LifeDev.ipa");
  if (!existsSync(exportedIpa)) {
    throw new Error(`expected ${exportedIpa} after exportArchive`);
  }

  await mkdir(PUBLIC_DIR, { recursive: true });
  const oldIpas = (await readdir(PUBLIC_DIR)).filter(
    (name) => name.startsWith("LifeDev-") && name.endsWith(".ipa")
  );
  await Promise.all(
    oldIpas.map((name) => rm(join(PUBLIC_DIR, name), { force: true }))
  );
  const ipaName = `LifeDev-${build}.ipa`;
  const otaIpa = join(PUBLIC_DIR, ipaName);
  await cp(exportedIpa, otaIpa);
  const ipaBytes = (await stat(otaIpa)).size;

  const host = opts.serve
    ? parseTailscaleHost(await $`tailscale status --json`.quiet().text())
    : "localhost";
  const baseUrl =
    opts.port === 443 ? `https://${host}` : `https://${host}:${opts.port}`;
  const ipaUrl = `${baseUrl}/${ipaName}`;
  const manifestUrl = `${baseUrl}/manifest.plist?v=${build}`;
  const installUrl = otaInstallLink(manifestUrl);

  await Bun.write(
    join(PUBLIC_DIR, "manifest.plist"),
    otaManifestPlist({
      bundleId,
      ipaUrl,
      title,
      version: `${marketingVersion}.${build}`,
    })
  );
  await Bun.write(
    join(PUBLIC_DIR, "index.html"),
    otaLandingHtml({
      branch,
      build,
      builtAt: `${clock().toISOString().slice(0, 16).replace("T", " ")} UTC`,
      commit,
      installUrl,
      ipaBytes,
      notes: opts.notes,
      title,
    })
  );

  if (opts.serve) {
    await step("ota server", () => ensureLocalOtaServer());
    await step("tailscale serve", () =>
      $`tailscale serve --bg --https=${String(opts.port)} http://127.0.0.1:${String(LOCAL_PORT)}`.quiet()
    );
  }

  console.log(
    `\n${title} ${build} (${commit}, ${(ipaBytes / (1024 * 1024)).toFixed(1)} MB)`
  );
  console.log(`Install page: ${baseUrl}/`);
  console.log(`Direct link:  ${installUrl}`);
}

if (import.meta.main) {
  await main();
}
