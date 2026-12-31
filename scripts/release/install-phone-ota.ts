// Ad hoc OTA page over the tailnet when the phone is away.

import { existsSync } from "node:fs";
import { cp, mkdir, rename, rm, stat } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { buildNumber, clock } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { execOk } from "@life/server/src/core/proc";
import { SECRETS } from "@life/server/src/core/secret";
import {
  bootstrapJob,
  plistOf,
  stopJob,
} from "@life/server/src/host/platform/launchd-mac";
import { VOICE_URL } from "@life/server/src/voice-server/voice-server-call";

import project from "../../apps/ios/project.yml";
import { inHeavyLane } from "../gates/heavy-lane";
import { parseScriptArgs, timedStep } from "../shared/script-cli";
import { archive as archiveDsyms } from "./dsyms";
import { retainPhoneBuilds } from "./ota-feeds";
import {
  hostReaderOf,
  REQUIRED_HOST_PR,
  resolveRequiredHostCommit,
} from "./ota-host";
import type { OtaBuild } from "./ota-server";
import {
  checkOtaServerFolder,
  readOtaServerCode,
  servedNameOf,
  swapServerFiles,
} from "./ota-server-folder";
import type { OtaTargetSpec } from "./ota-signing";
import { ensureAdHocSigning, SIGNING_CERT } from "./ota-signing";
import type { MakingStep, PastNotes } from "./ota-view";
import type { PhoneArchive } from "./phone-archive";
import { archivePhone, inTreeAt } from "./phone-archive";
import {
  archivePhoneAway,
  archivePhoneOnGitHub,
  archiveWithFallback,
  compileCommandOf,
  declaredEntitlements,
  ghIn,
  NoPhoneArchive,
  setMarketingVersion,
  signAdHoc,
  verifyExportedEntitlements,
} from "./phone-ci-archive";
import { LaunchCheckUnavailable } from "./phone-launch-check";
import {
  releaseOutputDir,
  releaseOutputPath,
  removeLegacyOtaLink,
} from "./release-output";
import { latestMergedVersionTagOf } from "./release-version";

//   bun run install:phone --delivery ota [--notes "what changed"] [--port 8445] [--debug] [--refresh-profile] [--no-serve]
//     [--compile-on github]
// Builds the full Life app (Bluetooth, Watch, Widgets, notification extensions) in Release by default.
// `--compile-on github` compiles there and signs here, or compiles here when GitHub fails or gives no Mac within 15 minutes.
// With LIFE_PHONE_COMPILE set (.env), that flag runs the command, then GitHub, never this Mac, and exits 75 to wait.
// Signs with ota-signing.ts and serves the page, manifest.plist and .ipa from a standing folder outside any worktree.

const ROOT = join(import.meta.dir, "../..");
const IOS = join(ROOT, "apps/ios");

const FEED_TIMEOUT_SECONDS = "10";
const HEALTH_TIMEOUT_MS = 8000;
const HTTPS_PORT = 443;
/** release-main.sh waits, rather than fails the commit, on this and the PHONE_NO_MAC line. */
const WAIT_EXIT = 75;
const TAILNET_HOST = /^[a-z0-9.-]+\.ts\.net$/iu;
const CONTENT_LENGTH = /^content-length:[ \t]*(?<bytes>\d+)[ \t]*$/imu;
const HTTP_OK = "\n200";
const TRAILING_DOT = /\.$/u;

const APP = {
  defaultPort: 8445,
  derivedDirName: "phone-ota",
  ipaPrefix: "Life",
  localPort: 46_245,
  scheme: "Life",
  title: "Life",
};

export function otaTargetsOf(baseBundleId: string): OtaTargetSpec[] {
  return [
    {
      bundleId: baseBundleId,
      entitlements: "Life/Life.entitlements",
      name: "Life",
      profileName: "Life AdHoc",
    },
    {
      bundleId: `${baseBundleId}.widgets`,
      entitlements: "Widgets/Widgets.entitlements",
      name: "Life Widgets",
      profileName: "Life Widgets AdHoc",
    },
    {
      bundleId: `${baseBundleId}.notification-service`,
      entitlements: "NotificationService/NotificationService.entitlements",
      name: "Life Notification Service",
      profileName: "Life Notification Service AdHoc",
    },
    {
      bundleId: `${baseBundleId}.notification-content`,
      entitlements: "NotificationContent/NotificationContent.entitlements",
      name: "Life Notification Content",
      profileName: "Life Notification Content AdHoc",
    },
    {
      bundleId: `${baseBundleId}.share`,
      entitlements: "Share/Share.entitlements",
      name: "Life Share",
      profileName: "Life Share AdHoc",
    },
    {
      bundleId: `${baseBundleId}.login-import`,
      entitlements: "LoginImport/LoginImport.entitlements",
      name: "Life Login Import",
      profileName: "Life Login Import AdHoc",
    },
    {
      bundleId: `${baseBundleId}.watchkitapp`,
      entitlements: "Watch/App/Watch.entitlements",
      name: "Life Watch",
      profileName: "Life Watch AdHoc",
    },
    {
      bundleId: `${baseBundleId}.watchkitapp.widgets`,
      entitlements: "Watch/Widgets/Widgets.entitlements",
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

const MANIFEST_BUNDLE_ID =
  /<key>bundle-identifier<\/key>\s*<string>([^<]+)<\/string>/u;

const manifestBundleIdOf = async (dir: string): Promise<string | undefined> => {
  const file = Bun.file(join(dir, "manifest.plist"));
  if (!(await file.exists())) {
    return undefined;
  }
  return MANIFEST_BUNDLE_ID.exec(await file.text())?.[1];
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
  const [prevBundleId, nextBundleId] = await Promise.all([
    manifestBundleIdOf(publicDir),
    manifestBundleIdOf(staged),
  ]);
  // Installing a renamed bundle id installs side-by-side and loses the pendant bond and phone state (#1734).
  if (
    prevBundleId !== undefined &&
    nextBundleId !== undefined &&
    prevBundleId !== nextBundleId
  ) {
    await rm(staged, { force: true, recursive: true });
    throw new Error(
      `OTA_BUNDLE_ID_CHANGED: refusing to replace ${prevBundleId} with ${nextBundleId} (an app-id change installs side-by-side and loses the pendant pairing)`
    );
  }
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

export function exportOptionsPlist(opts: {
  profiles: Record<string, string>;
  teamId: string;
}): string {
  const entries = Object.entries(opts.profiles)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([bundleId, profileName]) =>
        `    <key>${Bun.escapeHTML(bundleId)}</key>\n    <string>${Bun.escapeHTML(profileName)}</string>`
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
  <string>${Bun.escapeHTML(opts.teamId)}</string>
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
          <string>${Bun.escapeHTML(opts.ipaUrl)}</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>${Bun.escapeHTML(opts.bundleId)}</string>
        <key>bundle-version</key>
        <string>${Bun.escapeHTML(opts.version)}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>${Bun.escapeHTML(opts.title)}</string>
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

export function parseOtaTarget(statusJson: string, port: number) {
  const parsed = JSON.parse(statusJson) as {
    BackendState?: string;
    Self?: { DNSName?: string; TailscaleIPs?: string[] };
  };
  if (parsed.BackendState !== "Running") {
    throw new Error(`Tailscale is ${parsed.BackendState}; start it first`);
  }
  const host = parsed.Self?.DNSName?.replace(TRAILING_DOT, "") ?? "";
  if (!TAILNET_HOST.test(host)) {
    throw new Error("Tailscale returned no MagicDNS hostname (Self.DNSName)");
  }
  const ip = parsed.Self?.TailscaleIPs?.find(isIPv4);
  if (!ip) {
    throw new Error("Missing Tailscale self IPv4 address");
  }
  return {
    baseUrl:
      port === HTTPS_PORT ? `https://${host}` : `https://${host}:${port}`,
    resolve: `${host}:${port}:${ip}`,
  };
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
  return await waitHealthy(check, attempts - 1);
}

/**
 * Read once as this script loads: a build takes up to an hour, and the checkout may move under it meanwhile; a server
 * read at publish time from newer files would import what this older copy never copies.
 */
const PAGE_SERVER_CODE: Map<string, string> = await readOtaServerCode(
  import.meta.dir
);
/** The icon and font the page shows, copied beside its server. */
const OTA_ASSETS: Record<string, string> = {
  "DMSans.ttf": join(ROOT, "assets/fonts/DMSans.ttf"),
  "icon-180.png": join(ROOT, "assets/brand/app-icon-180.png"),
  "icon-512.png": join(ROOT, "assets/brand/app-icon-512.png"),
};

const otaHostOf = (repoDir: string) => {
  const releaseStateDir =
    process.env.LIFE_RELEASE_STATE ??
    join(homedir(), ".local/state/life-release");
  return {
    infoPlistPath: "/Applications/Life.app/Contents/Info.plist",
    repoDir,
    swappedPath: join(releaseStateDir, "mac.swapped"),
  };
};

async function ensureLocalOtaServer(opts: {
  origin: string;
  ipaPrefix: string;
  launchLabel: string;
  localPort: number;
  otaDir: string;
  publicDir: string;
  repoDir: string;
  title: string;
}): Promise<void> {
  const scriptPath = join(opts.otaDir, "serve.ts");
  const configPath = join(opts.otaDir, "config.json");
  const assetsDir = join(opts.otaDir, "assets");
  const expectedConfig = `${JSON.stringify({
    assetsDir,
    eventsPath: join(opts.otaDir, "events.jsonl"),
    host: otaHostOf(opts.repoDir),
    ipaPrefix: opts.ipaPrefix,
    origin: opts.origin,
    port: opts.localPort,
    publicDir: opts.publicDir,
    pushDir: opts.otaDir,
    title: opts.title,
    voice: { secretsPath: SECRETS.voiceSecrets, url: VOICE_URL },
  })}\n`;
  const expectedCode = [...PAGE_SERVER_CODE].map(([name, text]) => ({
    name: servedNameOf(name),
    path: join(opts.otaDir, servedNameOf(name)),
    text,
  }));
  const isCodeStale = async (): Promise<boolean> =>
    (
      await Promise.all(
        expectedCode.map(
          async ({
            path,
            text,
          }: {
            path: string;
            text: string;
          }): Promise<boolean> =>
            !(await Bun.file(path).exists()) ||
            (await Bun.file(path).text()) !== text
        )
      )
    ).some(Boolean);
  const logPath = join(homedir(), "Library/Logs", `${opts.launchLabel}.log`);
  const bunBin = process.execPath;
  const { path: launchPlist, text: expectedPlist } = plistOf(
    { label: opts.launchLabel, output: logPath },
    opts.otaDir,
    [bunBin, "run", scriptPath]
  );

  // Its feed answers too, not only its liveness route.
  const isHealthy = async (): Promise<boolean> => {
    try {
      const answers = await Promise.all(
        ["/health", "/status.json"].map((route) =>
          // Above the server's own 5 s wait on the voice server, so a slow one never fails a sound server.
          fetch(`http://127.0.0.1:${opts.localPort}${route}`, {
            signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
          })
        )
      );
      return answers.every((res) => res.ok);
    } catch {
      return false;
    }
  };

  const scriptChanged =
    (await isCodeStale()) ||
    !existsSync(configPath) ||
    (await Bun.file(configPath).text()) !== expectedConfig;
  const plistChanged =
    !existsSync(launchPlist) ||
    (await Bun.file(launchPlist).text()) !== expectedPlist;

  if (!(scriptChanged || plistChanged) && (await isHealthy())) {
    if (opts.otaDir === releaseOutputPath("ota")) {
      removeLegacyOtaLink();
    }
    return;
  }

  // The new server builds in a folder of its own before it replaces the running one.
  const staged = join(opts.otaDir, "server.staged");
  await rm(staged, { force: true, recursive: true });
  await mkdir(staged, { recursive: true });
  try {
    await Promise.all(
      expectedCode.map(({ name, text }) => Bun.write(join(staged, name), text))
    );
    await checkOtaServerFolder(staged);
  } finally {
    await rm(staged, { force: true, recursive: true });
  }

  await mkdir(dirname(launchPlist), { recursive: true });
  await mkdir(assetsDir, { recursive: true });
  await Promise.all(
    Object.entries(OTA_ASSETS).map(([name, from]) =>
      cp(from, join(assetsDir, name))
    )
  );
  await swapServerFiles(
    [
      ...expectedCode,
      { path: configPath, text: expectedConfig },
      { path: launchPlist, text: expectedPlist },
    ],
    [scriptPath, configPath, launchPlist],
    {
      restart: async (): Promise<boolean> => {
        // bootout returns before the old server is gone; bootstrapping at once fails ("Bootstrap failed: 5").
        await stopJob(opts.launchLabel);
        await bootstrapJob(opts.launchLabel, launchPlist);
        return await waitHealthy(isHealthy, 20);
      },
      stop: () => stopJob(opts.launchLabel),
    }
  );
  if (opts.otaDir === releaseOutputPath("ota")) {
    removeLegacyOtaLink();
  }
}

export function parseCliArgs(argv: string[]) {
  const { values } = parseScriptArgs(
    {
      options: {
        "compile-on": { type: "string" },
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
  const compileOn = values["compile-on"] ?? "mac";
  if (compileOn !== "mac" && compileOn !== "github") {
    throw new Error("--compile-on must be mac or github");
  }
  return {
    compileOnGitHub: compileOn === "github",
    configuration,
    notes: values.notes,
    port,
    refreshProfile: Boolean(values["refresh-profile"]),
    serve: !values["no-serve"],
  };
}

/** Resolve only the publisher's own host. Keep the HTTPS name for TLS and all phone URLs. */
export const verifyOtaFeed = async (
  { baseUrl, resolve }: ReturnType<typeof parseOtaTarget>,
  expected: Pick<OtaBuild, "build" | "commit" | "bytes">,
  run: (args: string[]) => Promise<string> = execOk
): Promise<void> => {
  const read = async (
    resource: string,
    ...flags: string[]
  ): Promise<string> => {
    const result = await run([
      "/usr/bin/curl",
      "-q",
      "--silent",
      "--show-error",
      "--fail",
      "--globoff",
      "--noproxy",
      "*",
      "--max-time",
      FEED_TIMEOUT_SECONDS,
      "--resolve",
      resolve,
      "--header",
      "X-Life-OTA-Probe: 1",
      "--write-out",
      "\n%{http_code}",
      ...flags,
      baseUrl + resource,
    ]);
    if (!result.endsWith(HTTP_OK)) {
      throw new Error("Unexpected OTA HTTP status");
    }
    return result.slice(0, -HTTP_OK.length);
  };
  const served = JSON.parse(await read("/status.json")).latest;
  if (served?.build !== expected.build || served?.commit !== expected.commit) {
    throw new Error("download verification failed: wrong build");
  }
  const ipa = `/${APP.ipaPrefix}-${expected.build}.ipa`;
  const manifest = await read(`/manifest.plist?v=${expected.build}`);
  const headers = await read(ipa, "--head");
  const length = CONTENT_LENGTH.exec(headers)?.groups?.bytes;
  if (
    !manifest.includes(`<string>${Bun.escapeHTML(baseUrl + ipa)}</string>`) ||
    Number(length) !== expected.bytes ||
    !(expected.bytes > 0)
  ) {
    throw new Error("download verification failed: incomplete feed");
  }
};

const KEPT_NOTES = 30;
const readServedBuild = async (path: string): Promise<OtaBuild | undefined> =>
  (await Bun.file(path).exists()) ? await Bun.file(path).json() : undefined;

/** The served build's notes, then those it kept: what an iPhone several builds behind has missed. */
const earlierNotesOf = (served: OtaBuild | undefined): PastNotes[] =>
  served === undefined
    ? []
    : [
        ...(served.notes === undefined || served.notes === ""
          ? []
          : [{ build: served.build, notes: served.notes }]),
        ...(served.earlier ?? []),
      ].slice(0, KEPT_NOTES);

/** Maps LaunchCheckUnavailable to the release-main wait contract (PHONE_NO_MAC + exit 75); rethrows everything else. */
export const resolveOtaArchive = async (
  acquire: () => Promise<string>,
  wait: (message: string) => never = (message) => {
    process.stdout.write(`PHONE_NO_MAC ${message}\n`);
    process.exit(WAIT_EXIT);
  }
): Promise<string> => {
  try {
    return await acquire();
  } catch (error) {
    if (error instanceof LaunchCheckUnavailable) {
      return wait(error.message);
    }
    throw error;
  }
};
const archiveLocalPhone = async (
  archive: PhoneArchive,
  declared: Map<string, string>,
  steps: {
    archivePhone?: typeof archivePhone;
    onStep: (step: "mac" | "sign") => Promise<unknown>;
    signAdHoc?: typeof signAdHoc;
  }
): Promise<void> => {
  await steps.onStep("mac");
  await (steps.archivePhone ?? archivePhone)(archive);
  await steps.onStep("sign");
  await timedStep("ad hoc signature", () =>
    (steps.signAdHoc ?? signAdHoc)(
      join(archive.archivePath, "Products/Applications/Life.app"),
      declared
    )
  );
};

async function main() {
  const baseBundleId: string = project.settings.base.PHONE_BUNDLE_ID;
  const opts = parseCliArgs(process.argv.slice(2));
  const command = compileCommandOf(
    opts.compileOnGitHub,
    process.env.LIFE_PHONE_COMPILE
  );
  if (command !== undefined) {
    process.stdout.write("PHONE_COMPILE_SET\n");
  }
  // After the marker: a job killed while queued for the lane is a wait too.
  await inHeavyLane("release");
  const teamId: string = project.settings.base.DEVELOPMENT_TEAM;
  // The release this commit is past, as TestFlight's builds are named. It does not make iOS take this build over a
  // TestFlight copy: nothing does (`testFlightViewOf` in ota-view.ts).
  const marketingVersion = latestMergedVersionTagOf(ROOT);
  const otaDir = releaseOutputDir("ota");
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
  // Pinned once: agents fast-forward the live checkout while a release builds.
  const head = gitOut(ROOT, ["rev-parse", "HEAD"]);
  const requiredHostCommit = resolveRequiredHostCommit(
    ROOT,
    head,
    REQUIRED_HOST_PR
  );
  const sha = gitOut(ROOT, ["rev-parse", "--short", head]);
  const commit = `${sha}${dirty ? "+" : ""}`;

  await rm(exportDir, { force: true, recursive: true });

  const startedAt = clock().toISOString();
  const makingPath = join(otaDir, "making.json");
  const onStep = (step: MakingStep): Promise<number> =>
    Bun.write(
      makingPath,
      JSON.stringify({
        pid: process.pid,
        startedAt,
        step,
        stepAt: clock().toISOString(),
      })
    );

  const declared = await declaredEntitlements(otaTargetsOf(baseBundleId), {
    baseBundleId,
    teamId,
  });
  const archiveLocally = async (ios: string = IOS): Promise<string> => {
    const localBuild = buildNumber();
    await archiveLocalPhone(
      {
        archivePath,
        build: localBuild,
        configuration: opts.configuration,
        derived,
        ios,
        packages: spmCache,
      },
      declared,
      { onStep }
    );
    return localBuild;
  };
  // GitHub's fallback compiles the pinned commit in its own tree: the live checkout can move under Xcode mid-build.
  const archivePinnedLocally = (): Promise<string> =>
    dirty
      ? archiveLocally()
      : inTreeAt(ROOT, head, (tree) => archiveLocally(join(tree, "apps/ios")));
  const archiveOnGitHub = async (): Promise<string> => {
    if (dirty || opts.configuration !== "Release") {
      throw new Error("GitHub compiles only a committed Release build");
    }
    await onStep("github");
    return await archivePhoneOnGitHub({
      archivePath,
      commit: head,
      declared,
      gh: ghIn(ROOT),
      onStep,
    });
  };
  const archiveAway = async (compile: string): Promise<string> => {
    try {
      const away = await archivePhoneAway({
        archivePath,
        command: compile,
        commit: head,
        declared,
        gh: ghIn(ROOT),
        isCommittedRelease: !dirty && opts.configuration === "Release",
        onStep,
      });
      process.stdout.write(`PHONE_COMPILED ${away.compiled}\n`);
      return away.build;
    } catch (error) {
      if (!(error instanceof NoPhoneArchive)) {
        throw error;
      }
      process.stdout.write(`PHONE_NO_MAC ${error.message}\n`);
      return process.exit(WAIT_EXIT);
    }
  };
  const archiveElsewhereOrHere = (): Promise<string> =>
    opts.compileOnGitHub
      ? archiveWithFallback(archiveOnGitHub, archivePinnedLocally)
      : archiveLocally();
  const build = await resolveOtaArchive(() =>
    command === undefined ? archiveElsewhereOrHere() : archiveAway(command)
  );
  // Whatever compiled it: named here, then signed again, since the name is part of what a signature seals.
  const archivedApp = join(archivePath, "Products/Applications/Life.app");
  await setMarketingVersion(archivedApp, marketingVersion);
  await signAdHoc(archivedApp, declared);
  if (opts.configuration === "Release") {
    await timedStep("dsyms", () =>
      archiveDsyms(join(archivePath, "dSYMs"), "*.dSYM", commit)
    );
  }

  await onStep("sign");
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
  await timedStep("entitlements", () =>
    verifyExportedEntitlements(exportedIpa, declared)
  );

  const target = opts.serve
    ? parseOtaTarget(await execOk(["tailscale", "status", "--json"]), opts.port)
    : undefined;
  const baseUrl =
    target?.baseUrl ??
    (opts.port === HTTPS_PORT
      ? "https://localhost"
      : `https://localhost:${opts.port}`);
  const ipaName = `${APP.ipaPrefix}-${build}.ipa`;
  const ipaUrl = `${baseUrl}/${ipaName}`;
  const manifestUrl = `${baseUrl}/manifest.plist?v=${build}`;
  const installUrl = otaInstallLink(manifestUrl);

  await onStep("publish");
  // The server goes first, outside the feed's swap: one that cannot start fails this build and leaves the last one serving.
  if (target) {
    await timedStep("ota server", () =>
      ensureLocalOtaServer({
        ipaPrefix: APP.ipaPrefix,
        origin: baseUrl,
        launchLabel: `${baseBundleId}.ota`,
        localPort: APP.localPort,
        otaDir,
        publicDir,
        repoDir: commonRoot,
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
  }
  const earlier = earlierNotesOf(
    await readServedBuild(join(publicDir, "build.json"))
  );
  // The build lists main's last 40 merges; the page splits them at his iPhone's build.
  let ipaBytes = 0;
  await publishOtaFeed(
    publicDir,
    async (staged) => {
      await retainPhoneBuilds(
        publicDir,
        staged,
        APP.ipaPrefix,
        requiredHostCommit,
        hostReaderOf(otaHostOf(commonRoot))
      );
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
        earlier,
        installUrl,
        notes: opts.notes,
        requiredHostCommit,
        tookMs: clock().getTime() - Date.parse(startedAt),
      };
      await Bun.write(join(staged, "build.json"), JSON.stringify(latest));
    },
    async (isRestored) => {
      if (target) {
        const expected: OtaBuild = await Bun.file(
          join(publicDir, "build.json")
        ).json();
        if (
          !isRestored &&
          (expected.build !== build || expected.commit !== commit)
        ) {
          throw new Error("download verification failed: wrong local build");
        }
        await verifyOtaFeed(target, expected);
        if (isRestored) {
          console.log(
            `OTA_PREVIOUS_BUILD ${expected.build} (${expected.commit})`
          );
        }
      }
    }
  );
  await rm(makingPath, { force: true });
  console.log(
    `\n${APP.title} ${build} (${commit}, ${(ipaBytes / (1024 * 1024)).toFixed(1)} MB)`
  );
  console.log(`Install page: ${baseUrl}/`);
  console.log(`Direct link:  ${installUrl}`);
}

if (import.meta.main) {
  await main();
}

export { archiveLocalPhone, earlierNotesOf, publishOtaFeed };
