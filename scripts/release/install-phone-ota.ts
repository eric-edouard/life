// Ad hoc OTA page over the tailnet when the phone is away.

import { existsSync } from "node:fs";
import { cp, mkdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildNumber, clock } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { exec, execOk } from "@life/server/src/core/proc";
import {
  launchdDomain,
  plistOf,
} from "@life/server/src/host/platform/launchd-mac";
import project from "../../apps/ios/project.yml";
import { inHeavyLane } from "../gates/heavy-lane";
import { parseScriptArgs, timedStep } from "../shared/script-cli";
import { archive as archiveDsyms } from "./dsyms";
import type { OtaBuild } from "./ota-server";
import type { OtaTargetSpec } from "./ota-signing";
import {
  ensureAdHocSigning,
  SIGNING_CERT,
  VOICE_SUPPORT_DIR,
} from "./ota-signing";

//   bun run install:phone --delivery ota [--notes "what changed"] [--port 8445] [--debug] [--refresh-profile] [--no-serve]
// Builds the full Life app (Bluetooth, Watch, Widgets, notification extensions) in Release by default.
// Signs with ota-signing.ts and serves the page, manifest.plist and .ipa from a standing folder outside any worktree.

const ROOT = join(import.meta.dir, "../..");
const IOS = join(ROOT, "apps/ios");

const FEED_TIMEOUT_MS = 10_000;
const TRAILING_DOT = /\.$/u;

const APP = {
  defaultPort: 8445,
  derivedDirName: "phone-ota",
  hint: "Tailscale-only Ad Hoc build. Full app (Bluetooth, Watch, Widgets).",
  ipaPrefix: "Life",
  localPort: 46_245,
  otaDirName: "ota",
  scheme: "Life",
  title: "Life",
};

export function otaTargetsOf(baseBundleId: string): OtaTargetSpec[] {
  return [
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
  ];
}

const restoreOtaFeed = async (
  publicDir: string,
  previous: string,
  hasPrevious: boolean,
  recovery: { verify: (isRestored: boolean) => Promise<void>; error: unknown }
): Promise<never> => {
  try {
    await rm(publicDir, { force: true, recursive: true });
    if (!hasPrevious) {
      throw new Error("no previous download");
    }
    await rename(previous, publicDir);
    await recovery.verify(true);
  } catch (error) {
    throw new Error(
      "OTA_RECOVERY_FAILED: previous download could not be restored and verified",
      { cause: error }
    );
  }
  throw new Error("OTA_ROLLBACK_OK: previous download restored and verified", {
    cause: recovery.error,
  });
};

/** A failed verification restores the complete last feed, including its IPA. */
const publishOtaFeed = async (
  publicDir: string,
  write: (staged: string) => Promise<void>,
  verify: (isRestored: boolean) => Promise<void>
): Promise<void> => {
  const staged = `${publicDir}.staged`;
  const previous = `${publicDir}.previous`;
  await rm(staged, { force: true, recursive: true });
  await mkdir(staged, { recursive: true });
  await write(staged);
  await rm(previous, { force: true, recursive: true });
  const hasPrevious = existsSync(publicDir);
  if (hasPrevious) {
    await rename(publicDir, previous);
  }
  try {
    await rename(staged, publicDir);
    await verify(false);
  } catch (error) {
    await restoreOtaFeed(publicDir, previous, hasPrevious, { verify, error });
  }
};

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
  const bunBin = process.execPath;
  const { path: launchPlist, text: expectedPlist } = plistOf(
    { label: opts.launchLabel, output: logPath },
    opts.otaDir,
    [bunBin, "run", scriptPath]
  );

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

  const domain = launchdDomain();
  await exec(["launchctl", "bootout", `${domain}/${opts.launchLabel}`]);
  await execOk(["launchctl", "bootstrap", domain, launchPlist]);

  if (!(await waitHealthy(isHealthy, 20))) {
    throw new Error(
      `local OTA server did not start on 127.0.0.1:${opts.localPort}`
    );
  }
}

export function parseCliArgs(argv: string[]) {
  const { values } = parseScriptArgs(
    {
      options: {
        debug: { type: "boolean" },
        "no-serve": { type: "boolean" },
        notes: { type: "string" },
        port: { type: "string" },
        "refresh-profile": { type: "boolean" },
      },
    },
    argv
  );
  const portRaw = values.port;
  const port = portRaw ? Number(portRaw) : APP.defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`invalid --port: ${portRaw}`);
  }
  const configuration = values.debug ? "Debug" : "Release";
  return {
    configuration,
    notes: values.notes,
    port,
    refreshProfile: Boolean(values["refresh-profile"]),
    serve: !values["no-serve"],
  };
}

const readServedOtaBuild = async (
  baseUrl: string
): Promise<Partial<OtaBuild> | undefined> => {
  const response = await fetch(`${baseUrl}/status.json`, {
    cache: "no-store",
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (!response.ok) {
    return undefined;
  }
  const served: { latest?: Partial<OtaBuild> } = await response.json();
  return served.latest;
};

async function main() {
  await inHeavyLane("release");

  const baseBundleId: string = project.settings.base.PHONE_BUNDLE_ID;
  const opts = parseCliArgs(process.argv.slice(2));
  const teamId: string = project.settings.base.DEVELOPMENT_TEAM;
  const marketingVersion: string = project.settings.base.MARKETING_VERSION;
  const build = buildNumber();
  const otaDir = join(VOICE_SUPPORT_DIR, APP.otaDirName);
  const publicDir = join(otaDir, "public");

  const profiles = await timedStep("adhoc signing", () =>
    ensureAdHocSigning({
      force: opts.refreshProfile,
      otaDir,
      targets: otaTargetsOf(baseBundleId),
      teamId,
    })
  );

  const commonGitDir = gitOut(ROOT, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const commonRoot = dirname(commonGitDir);
  const derived = join(ROOT, ".build", APP.derivedDirName);
  const spmCache = join(commonRoot, ".build/spm-cache");
  const archivePath = join(derived, `${APP.scheme}.xcarchive`);
  const exportDir = join(derived, "export");
  const exportPlist = join(derived, "ExportOptions.plist");

  const dirty = git(ROOT, ["diff", "--quiet", "HEAD"]).exitCode !== 0;
  const sha = gitOut(ROOT, ["rev-parse", "--short", "HEAD"]);
  const commit = `${sha}${dirty ? "+" : ""}`;

  await timedStep("xcodegen", () =>
    execOk(["xcodegen", "generate", "--use-cache", "--quiet"], { cwd: IOS })
  );

  await mkdir(derived, { recursive: true });
  await rm(archivePath, { force: true, recursive: true });
  await rm(exportDir, { force: true, recursive: true });

  const archiveFlags = [
    "-project",
    "Life.xcodeproj",
    "-scheme",
    APP.scheme,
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
  await timedStep(`archive (${APP.scheme}, ${opts.configuration})`, () =>
    execOk(["xcodebuild", ...archiveFlags], {
      cwd: IOS,
      timeout: 30 * 60_000,
    })
  );
  if (opts.configuration === "Release") {
    await timedStep("dsyms", () =>
      archiveDsyms(join(archivePath, "dSYMs"), "*.dSYM", commit, ROOT)
    );
  }

  await Bun.write(exportPlist, exportOptionsPlist({ profiles, teamId }));
  await timedStep("export ipa", () =>
    execOk(
      [
        "xcodebuild",
        "-exportArchive",
        "-archivePath",
        archivePath,
        "-exportPath",
        exportDir,
        "-exportOptionsPlist",
        exportPlist,
        "-quiet",
      ],
      { cwd: IOS, timeout: 30 * 60_000 }
    )
  );

  const exportedIpa = join(exportDir, `${APP.scheme}.ipa`);
  if (!existsSync(exportedIpa)) {
    throw new Error(`expected ${exportedIpa} after exportArchive`);
  }

  const host = opts.serve
    ? parseTailscaleHost(await execOk(["tailscale", "status", "--json"]))
    : "localhost";
  const baseUrl =
    opts.port === 443 ? `https://${host}` : `https://${host}:${opts.port}`;
  const ipaName = `${APP.ipaPrefix}-${build}.ipa`;
  const ipaUrl = `${baseUrl}/${ipaName}`;
  const manifestUrl = `${baseUrl}/manifest.plist?v=${build}`;
  const installUrl = otaInstallLink(manifestUrl);

  let ipaBytes = 0;
  await publishOtaFeed(
    publicDir,
    async (staged) => {
      const otaIpa = join(staged, ipaName);
      await cp(exportedIpa, otaIpa);
      ipaBytes = (await stat(otaIpa)).size;

      await Bun.write(
        join(staged, "manifest.plist"),
        otaManifestPlist({
          bundleId: baseBundleId,
          ipaUrl,
          title: APP.title,
          version: `${marketingVersion}.${build}`,
        })
      );
      const latest: OtaBuild = {
        build,
        builtAt: clock().toISOString(),
        bytes: ipaBytes,
        changes: parseChanges(
          gitOut(ROOT, [
            "log",
            "--first-parent",
            "--format=%h%x09%cI%x09%s",
            "-n",
            "40",
            "HEAD",
          ])
        ),
        commit,
        installUrl,
        notes: opts.notes,
      };
      await Bun.write(join(staged, "build.json"), JSON.stringify(latest));
    },
    async (isRestored) => {
      if (opts.serve) {
        await timedStep("ota server", () =>
          ensureLocalOtaServer({
            hint: APP.hint,
            ipaPrefix: APP.ipaPrefix,
            launchLabel: `${baseBundleId}.ota`,
            localPort: APP.localPort,
            otaDir,
            publicDir,
            title: APP.title,
          })
        );
        await timedStep("tailscale serve", () =>
          execOk([
            "tailscale",
            "serve",
            "--bg",
            `--https=${opts.port}`,
            `http://127.0.0.1:${APP.localPort}`,
          ])
        );
        const expected: OtaBuild = await Bun.file(
          join(publicDir, "build.json")
        ).json();
        if (
          !isRestored &&
          (expected.build !== build || expected.commit !== commit)
        ) {
          throw new Error("download verification failed: wrong local build");
        }
        const expectedIpa = `${baseUrl}/${APP.ipaPrefix}-${expected.build}.ipa`;
        const served = await readServedOtaBuild(baseUrl);
        if (
          served?.build !== expected.build ||
          served?.commit !== expected.commit
        ) {
          throw new Error("download verification failed: wrong build");
        }
        const [manifest, ipa] = await Promise.all([
          fetch(`${baseUrl}/manifest.plist?v=${expected.build}`, {
            signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
          }),
          fetch(expectedIpa, {
            method: "HEAD",
            signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
          }),
        ]);
        if (
          !(
            manifest.ok &&
            (await manifest.text()).includes(
              expectedIpa.replaceAll("&", "&amp;")
            ) &&
            ipa.ok
          ) ||
          Number(ipa.headers.get("content-length")) !== expected.bytes
        ) {
          throw new Error("download verification failed: incomplete feed");
        }
        if (isRestored) {
          console.log(
            `OTA_PREVIOUS_BUILD ${expected.build} (${expected.commit})`
          );
        }
      }
    }
  );
  console.log(
    `\n${APP.title} ${build} (${commit}, ${(ipaBytes / (1024 * 1024)).toFixed(1)} MB)`
  );
  console.log(`Install page: ${baseUrl}/`);
  console.log(`Direct link:  ${installUrl}`);
}

if (import.meta.main) {
  await main();
}

export { publishOtaFeed };
