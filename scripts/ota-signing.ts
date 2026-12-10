import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { clock } from "@life/server/src/core/clock";
import { exec, execOk } from "@life/server/src/core/proc";
import { withScratchDir } from "./script-cli";

// Ad Hoc signing for the OTA installs (`install-phone-ota.ts`): one locally cached `Apple Distribution` cert in its own
// keychain, shared by both variants, and `IOS_APP_ADHOC` profiles bootstrapped via `asc`.

export const SIGNING_CERT = "Apple Distribution";
const PROFILES_DIR = join(
  homedir(),
  "Library/Developer/Xcode/UserData/Provisioning Profiles"
);
export const VOICE_SUPPORT_DIR = join(
  homedir(),
  "Library/Application Support/Life/voice"
);
const SIGNING_KEYCHAIN = join(
  homedir(),
  "Library/Keychains/life-dev-signing.keychain-db"
);
// The keychain and its password sit outside both variants' folders, so removing `ota-dev/` never mints a new cert
// against Apple's limit of three. The password is copied out of `ota-dev/` on first use (an older checkout still reads it there).
const KEYCHAIN_PASS_FILE = join(VOICE_SUPPORT_DIR, "ota-signing/keychain.pass");
const LEGACY_KEYCHAIN_PASS_FILE = join(
  VOICE_SUPPORT_DIR,
  "ota-dev/keychain.pass"
);

const NON_HEX = /[^0-9a-fA-F]/g;
const LEADING_ZEROES = /^0+/;
const QUOTED = /"([^"]+)"/g;
const AD_HOC_DEVICE_CLASSES = new Set(["IPHONE", "IPAD", "APPLE_WATCH"]);

export interface OtaTargetSpec {
  bundleId: string;
  name: string;
  profileName: string;
}

export function normalizeHexSerial(raw: string): string {
  return raw.replaceAll(NON_HEX, "").replace(LEADING_ZEROES, "").toUpperCase();
}

const ascJson = async <T>(...args: string[]) =>
  JSON.parse(
    await execOk(["asc", ...args, "--output", "json"], {
      timeout: 30 * 60_000,
    })
  ) as T;

async function ensureSigningKeychain(): Promise<string> {
  await mkdir(dirname(KEYCHAIN_PASS_FILE), { recursive: true });
  if (
    !existsSync(KEYCHAIN_PASS_FILE) &&
    existsSync(LEGACY_KEYCHAIN_PASS_FILE)
  ) {
    await copyFile(LEGACY_KEYCHAIN_PASS_FILE, KEYCHAIN_PASS_FILE);
  }
  let pass: string;
  if (existsSync(SIGNING_KEYCHAIN) && existsSync(KEYCHAIN_PASS_FILE)) {
    pass = (await Bun.file(KEYCHAIN_PASS_FILE).text()).trim();
  } else {
    pass = randomBytes(24).toString("hex");
    await rm(SIGNING_KEYCHAIN, { force: true });
    await execOk(["security", "create-keychain", "-p", pass, SIGNING_KEYCHAIN]);
    await execOk(["security", "set-keychain-settings", SIGNING_KEYCHAIN]);
    await Bun.write(KEYCHAIN_PASS_FILE, `${pass}\n`, { mode: 0o600 });
  }
  await execOk(["security", "unlock-keychain", "-p", pass, SIGNING_KEYCHAIN]);
  const listed = await execOk(["security", "list-keychains", "-d", "user"]);
  const keychains = [...listed.matchAll(QUOTED)]
    .map((m) => m[1] ?? "")
    .filter(Boolean);
  if (!keychains.includes(SIGNING_KEYCHAIN)) {
    await execOk([
      "security",
      "list-keychains",
      "-d",
      "user",
      "-s",
      ...keychains,
      SIGNING_KEYCHAIN,
    ]);
  }
  return pass;
}

async function findLocalDistributionSerial(
  teamId: string
): Promise<string | null> {
  if (!existsSync(SIGNING_KEYCHAIN)) {
    return null;
  }
  const { stdout: identities } = await exec([
    "security",
    "find-identity",
    "-v",
    "-p",
    "codesigning",
    SIGNING_KEYCHAIN,
  ]);
  const match = identities.match(
    new RegExp(`"(${SIGNING_CERT}: [^"]*\\(${teamId}\\))"`)
  );
  if (!match?.[1]) {
    return null;
  }
  const pem = await execOk([
    "security",
    "find-certificate",
    "-c",
    match[1],
    "-p",
    SIGNING_KEYCHAIN,
  ]);
  const serialOut = await execOk(
    ["/usr/bin/openssl", "x509", "-noout", "-serial"],
    { stdin: pem }
  );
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

  return await withScratchDir("life-ota-cert-", async (work) => {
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
    await execOk([
      "/usr/bin/openssl",
      "x509",
      "-inform",
      "DER",
      "-in",
      derPath,
      "-out",
      pemPath,
    ]);
    const pass = randomBytes(16).toString("hex");
    await execOk([
      "/usr/bin/openssl",
      "pkcs12",
      "-export",
      "-out",
      p12Path,
      "-inkey",
      keyPath,
      "-in",
      pemPath,
      "-passout",
      `pass:${pass}`,
    ]);
    await execOk([
      "security",
      "import",
      p12Path,
      "-k",
      SIGNING_KEYCHAIN,
      "-P",
      pass,
      "-T",
      "/usr/bin/codesign",
      "-T",
      "/usr/bin/security",
      "-A",
    ]);
    await execOk([
      "security",
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:,codesign:",
      "-s",
      "-k",
      keychainPass,
      SIGNING_KEYCHAIN,
    ]);
    return created.data.id;
  });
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

export async function ensureAdHocSigning(opts: {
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
      .map((old) =>
        execOk(["asc", "profiles", "delete", "--id", old.id, "--confirm"], {
          timeout: 30 * 60_000,
        })
      )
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
}
