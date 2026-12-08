import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildNumber, clock } from "@life/server/src/core/clock";
import { $ } from "bun";
import project from "../apps/voice/apps/ios/project.yml";
import { archive as archiveDsyms } from "../apps/voice/scripts/dsyms";
import { inHeavyLane } from "./heavy-lane";
import type { OtaBuild } from "./ota-server";
import {
  ensureAdHocSigning,
  type OtaTargetSpec,
  SIGNING_CERT,
  VOICE_SUPPORT_DIR,
} from "./ota-signing";

// Fast remote Ad Hoc OTA install over private tailnet HTTPS (`tailscale serve --bg --https=<port>`):
//   bun run install:phone:ota [--notes "what changed"] [--port 8445] [--debug] [--refresh-profile] [--no-serve]
//   bun run install:phone:dev [--notes "what changed"] [--port 8444] [--release] [--refresh-profile] [--no-serve]
// Default (`prod`) builds the full `Life` app (Bluetooth, Watch, Widgets, notification extensions) in Release;
// `--dev` builds the slim phone-only `LifeDev` variant (`DEV_VARIANT`, Bluetooth off) in Debug.
// Both sign with `ota-signing.ts` and serve the page (`ota-server.ts`) + `manifest.plist` + `.ipa` from a standing folder outside any worktree.

const ROOT = join(import.meta.dir, "..");
const IOS = join(ROOT, "apps/voice/apps/ios");

const TRAILING_DOT = /\.$/;

export type OtaVariantKind = "dev" | "prod";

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

/** `git log --format=%h%x09%cI%x09%s` lines, newest first: the merges the page lists. */
export function parseChanges(log: string): OtaBuild["changes"] {
  return log
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", at = "", ...subject] = line.split("\t");
      return { at, sha, subject: subject.join("\t") };
    });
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
  hint: string;
  ipaPrefix: string;
  launchLabel: string;
  localPort: number;
  otaDir: string;
  publicDir: string;
  title: string;
}): Promise<void> {
  const scriptPath = join(opts.otaDir, "serve.ts");
  const configPath = join(opts.otaDir, "config.json");
  const expectedScript = await Bun.file(
    join(import.meta.dir, "ota-server.ts")
  ).text();
  const expectedConfig = `${JSON.stringify({
    eventsPath: join(opts.otaDir, "events.jsonl"),
    hint: opts.hint,
    ipaPrefix: opts.ipaPrefix,
    port: opts.localPort,
    publicDir: opts.publicDir,
    title: opts.title,
  })}\n`;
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
    (await Bun.file(scriptPath).text()) !== expectedScript ||
    !existsSync(configPath) ||
    (await Bun.file(configPath).text()) !== expectedConfig;
  const plistChanged =
    !existsSync(launchPlist) ||
    (await Bun.file(launchPlist).text()) !== expectedPlist;

  if (!(scriptChanged || plistChanged) && (await isHealthy())) {
    return;
  }

  await mkdir(dirname(launchPlist), { recursive: true });
  await mkdir(opts.otaDir, { recursive: true });
  await Bun.write(scriptPath, expectedScript);
  await Bun.write(configPath, expectedConfig);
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

  const profiles = await step("adhoc signing", () =>
    ensureAdHocSigning({
      force: opts.refreshProfile,
      otaDir,
      targets: variant.targets,
      teamId,
    })
  );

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
      archiveDsyms(join(archivePath, "dSYMs"), "*.dSYM", commit, ROOT)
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
  const latest: OtaBuild = {
    build,
    builtAt: clock().toISOString(),
    bytes: ipaBytes,
    changes: parseChanges(
      await $`git log --first-parent --format=%h%x09%cI%x09%s -n 40 HEAD`
        .cwd(ROOT)
        .text()
    ),
    commit,
    installUrl,
    notes: opts.notes,
  };
  await Bun.write(join(publicDir, "build.json"), JSON.stringify(latest));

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
        hint: variant.hint,
        ipaPrefix: variant.ipaPrefix,
        launchLabel: variant.launchLabel,
        localPort: variant.localPort,
        otaDir,
        publicDir,
        title: variant.title,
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
