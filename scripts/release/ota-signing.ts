import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { clock, DAY } from "@life/server/src/core/clock";
import { exec, execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import { parseScriptArgs, withScratchDir } from "../shared/script-cli";

// Ad Hoc signing for the OTA installs (`install-phone-ota.ts`): one locally cached `Apple Distribution` cert in its own
// keychain, and `IOS_APP_ADHOC` profiles bootstrapped via `asc`.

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
// Keep the existing keychain name and password location so OTA builds reuse the owner's signing certificate.
const KEYCHAIN_PASS_FILE = join(VOICE_SUPPORT_DIR, "ota-signing/keychain.pass");

const NON_HEX = /[^0-9a-fA-F]/g;
const LEADING_ZEROES = /^0+/;
const QUOTED = /"([^"]+)"/g;
const AD_HOC_DEVICE_CLASSES = new Set(["IPHONE", "IPAD", "APPLE_WATCH"]);

export interface OtaTargetSpec {
  bundleId: string;
  /** Its entitlements file under apps/ios. */
  entitlements: string;
  name: string;
  profileName: string;
}

export function normalizeHexSerial(raw: string): string {
  return raw.replaceAll(NON_HEX, "").replace(LEADING_ZEROES, "").toUpperCase();
}

const ascJson = async <S extends z.ZodType>(
  schema: S,
  ...args: string[]
): Promise<z.infer<S>> =>
  schema.parse(
    JSON.parse(
      await execOk(["asc", ...args, "--output", "json"], {
        timeout: 30 * 60_000,
      })
    )
  );

// A command with a password goes to `security` on stdin (`-i`), never in argv, where any process on the Mac reads it.
const securityWithSecret = (line: string) =>
  execOk(["security", "-i"], { stdin: `${line}\n` });

// A keychain its stored password no longer opens is set aside, never deleted (its key may still matter), and out of the
// search list: codesign would otherwise ask the owner for its password in a dialog (19 Dec 2026, after a reboot).
async function setAsideUnopenable(): Promise<void> {
  const aside = SIGNING_KEYCHAIN.replace(
    ".keychain-db",
    `.unopenable-${clock().getTime()}.keychain-db`
  );
  const listed = await execOk(["security", "list-keychains", "-d", "user"]);
  const others = [...listed.matchAll(QUOTED)]
    .map((m) => m[1] ?? "")
    .filter((k) => k !== "" && k !== SIGNING_KEYCHAIN);
  if (others.length === 0) {
    throw new Error(
      `${SIGNING_KEYCHAIN} is the only keychain listed: not touching the search list`
    );
  }
  await execOk(["security", "list-keychains", "-d", "user", "-s", ...others]);
  await execOk(["mv", SIGNING_KEYCHAIN, aside]);
}

const unlocks = async (pass: string): Promise<boolean> =>
  (
    await exec(["security", "-i"], {
      stdin: `unlock-keychain -p ${pass} "${SIGNING_KEYCHAIN}"\n`,
    })
  ).code === 0;

async function ensureSigningKeychain(): Promise<string> {
  await mkdir(dirname(KEYCHAIN_PASS_FILE), { recursive: true });
  let pass: string;
  const stored =
    existsSync(SIGNING_KEYCHAIN) && existsSync(KEYCHAIN_PASS_FILE)
      ? (await Bun.file(KEYCHAIN_PASS_FILE).text()).trim()
      : undefined;
  if (stored !== undefined && (await unlocks(stored))) {
    pass = stored;
  } else {
    if (existsSync(SIGNING_KEYCHAIN)) {
      await setAsideUnopenable();
    }
    pass = randomBytes(24).toString("hex");
    await securityWithSecret(
      `create-keychain -p ${pass} "${SIGNING_KEYCHAIN}"`
    );
    await execOk(["security", "set-keychain-settings", SIGNING_KEYCHAIN]);
    await Bun.write(KEYCHAIN_PASS_FILE, `${pass}\n`, { mode: 0o600 });
  }
  await securityWithSecret(`unlock-keychain -p ${pass} "${SIGNING_KEYCHAIN}"`);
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
  const match = new RegExp(`"(${SIGNING_CERT}: [^"]*\\(${teamId}\\))"`).exec(
    identities
  );
  if (match?.[1] === undefined || match[1] === "") {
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
  if (existing !== null && existing !== "") {
    const certs = await ascJson(
      z.object({
        data: z.array(
          z.object({
            attributes: z.object({ serialNumber: z.string().optional() }),
            id: z.string(),
          })
        ),
      }),
      "certificates",
      "list",
      "--certificate-type",
      "DISTRIBUTION"
    );
    const found = certs.data.find(
      (c) =>
        c.attributes.serialNumber !== undefined &&
        c.attributes.serialNumber !== "" &&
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
    const created = await ascJson(
      z.object({
        data: z.object({
          attributes: z.object({ certificateContent: z.string() }),
          id: z.string(),
        }),
      }),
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
    const passPath = join(work, "p12.pass");
    await Bun.write(passPath, pass, { mode: 0o600 });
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
      `file:${passPath}`,
    ]);
    await securityWithSecret(
      `import "${p12Path}" -k "${SIGNING_KEYCHAIN}" -P ${pass} -T /usr/bin/codesign -T /usr/bin/security -A`
    );
    await securityWithSecret(
      `set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${keychainPass} "${SIGNING_KEYCHAIN}"`
    );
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
  /** The distribution certificate the profiles were made for: a new one (a new keychain) makes them again. */
  certificateSerial?: string;
  profiles: Record<string, CachedProfile>;
}

/** The Apple Distribution identity in its unlocked keychain: TestFlight's export signs with it, never prompting. */
async function ensureDistributionSigning(teamId: string): Promise<void> {
  const keychainPass = await ensureSigningKeychain();
  await ensureLocalDistributionCert(teamId, keychainPass);
}

const CachedProfileSchema = z.object({
  expiresAt: z.string(),
  profileName: z.string(),
  profilePath: z.string(),
  profileUuid: z.string(),
});
const SigningCacheSchema = z.object({
  certificateSerial: z.string().optional(),
  profiles: z.record(z.string(), CachedProfileSchema).optional(),
});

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
    const parsed = SigningCacheSchema.safeParse(
      await Bun.file(cachePath).json()
    );
    if (parsed.success) {
      const { certificateSerial, profiles } = parsed.data;
      const localSerial = await findLocalDistributionSerial(opts.teamId);
      const allValid =
        localSerial !== null &&
        certificateSerial === localSerial &&
        profiles !== undefined &&
        opts.targets.every((target) => {
          const entry = profiles[target.bundleId];
          return (
            entry !== undefined &&
            entry.profileName === target.profileName &&
            existsSync(entry.profilePath) &&
            Date.parse(entry.expiresAt) - now > DAY
          );
        });
      if (allValid) {
        return Object.fromEntries(
          opts.targets.map((t) => [t.bundleId, t.profileName])
        );
      }
    }
  }

  const certId = await ensureLocalDistributionCert(opts.teamId, keychainPass);
  const [bundleList, devices, existingProfiles] = await Promise.all([
    ascJson(
      z.object({
        data: z.array(
          z.object({
            attributes: z.object({ identifier: z.string() }),
            id: z.string(),
          })
        ),
      }),
      "bundle-ids",
      "list",
      "--paginate"
    ),
    ascJson(
      z.object({
        data: z.array(
          z.object({
            attributes: z.object({
              deviceClass: z.string(),
              platform: z.string(),
              status: z.string(),
            }),
            id: z.string(),
          })
        ),
      }),
      "devices",
      "list",
      "--paginate"
    ),
    ascJson(
      z.object({
        data: z.array(
          z.object({
            attributes: z.object({ name: z.string() }),
            id: z.string(),
          })
        ),
      }),
      "profiles",
      "list",
      "--profile-type",
      "IOS_APP_ADHOC",
      "--paginate"
    ),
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
      if (bundleRecordId === undefined || bundleRecordId === "") {
        const createdBundle = await ascJson(
          z.object({ data: z.object({ id: z.string() }) }),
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

      const created = await ascJson(
        z.object({
          data: z.object({
            attributes: z.object({
              expirationDate: z.string(),
              name: z.string(),
              profileContent: z.string(),
              uuid: z.string(),
            }),
            id: z.string(),
          }),
        }),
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

  const cache: SigningCache = {
    certificateSerial:
      (await findLocalDistributionSerial(opts.teamId)) ?? undefined,
    profiles: cachedProfiles,
  };
  await mkdir(opts.otaDir, { recursive: true });
  await Bun.write(cachePath, `${JSON.stringify(cache, null, 2)}\n`);
  return Object.fromEntries(
    opts.targets.map((t) => [t.bundleId, t.profileName])
  );
}

// `bun scripts/release/ota-signing.ts <team>`: TestFlight runs it as a command, so its test stubs it like `ios:project`.
if (import.meta.main) {
  const { positionals } = parseScriptArgs({ allowPositionals: true });
  const [team] = positionals;
  if (team === undefined || team === "") {
    throw new Error("usage: bun scripts/release/ota-signing.ts <team id>");
  }
  await ensureDistributionSigning(team);
}
