// OTA plist builders, target specs, feed publishing, and git changelog parsing.
import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { join } from "node:path";

import { z } from "zod";

import type { OtaTargetSpec } from "./ota-signing";
import { SIGNING_CERT } from "./ota-signing";
import type { PageBuild as OtaBuild } from "./ota-types";

const HTTPS_PORT = 443;
const TAILNET_HOST = /^[a-z0-9.-]+\.ts\.net$/iu;
const TRAILING_DOT = /\.$/u;

export const APP = {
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

export const restoreOtaFeed = async (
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

export const manifestBundleIdOf = async (
  dir: string
): Promise<string | undefined> => {
  const file = Bun.file(join(dir, "manifest.plist"));
  if (!(await file.exists())) {
    return undefined;
  }
  return MANIFEST_BUNDLE_ID.exec(await file.text())?.[1];
};

/** A failed verification restores the complete last feed, including its IPA. */
export const publishOtaFeed = async (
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
  const parsed = z
    .object({
      BackendState: z.string().optional(),
      Self: z
        .object({
          DNSName: z.string().optional(),
          TailscaleIPs: z.array(z.string()).optional(),
        })
        .optional(),
    })
    .parse(JSON.parse(statusJson));
  if (parsed.BackendState !== "Running") {
    throw new Error(`Tailscale is ${parsed.BackendState}; start it first`);
  }
  const host = parsed.Self?.DNSName?.replace(TRAILING_DOT, "") ?? "";
  if (!TAILNET_HOST.test(host)) {
    throw new Error("Tailscale returned no MagicDNS hostname (Self.DNSName)");
  }
  const ip = parsed.Self?.TailscaleIPs?.find(isIPv4);
  if (ip === undefined || ip === "") {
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
