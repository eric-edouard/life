import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { HOUR } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";
import { parseArgsOrThrow, withScratchDir } from "../shared/script-cli";

// A release a friend can open, published: Life.app signed with the owner's Developer ID under the hardened runtime,
// notarized and stapled; a zip of it (what Sparkle downloads, listed in appcast.xml with its EdDSA signature) and a DMG
// holding it; both as a GitHub release of the
// repository the releases go to (`LIFE_RELEASES_REPO`, owner/name). Usage:
//   LIFE_RELEASES_REPO=<owner/name> LIFE_VERSION=0.1.0 bun scripts/release/release.ts [build|publish]
// `build` builds, signs and notarizes into dist/ and publishes nothing; `publish` publishes what a `build` left in dist/
// (GitHub's runner attests the files between the two); no argument does both.
// Notarizing, the app's Google client and the appcast's signature take secrets, read once before the build: 1Password's
// Agents vault on the maintainer's Mac ("App Store Connect API key", "Life Sparkle EdDSA key", the document "Life Google
// OAuth client (life-oauth-261128)"), the environment on GitHub's runner. The Developer ID certificate is in the release
// keychain (`SIGNING_KEYCHAIN`; `LIFE_SIGN_IDENTITY` overrides its identity). Set up once (docs/releasing.md): the
// certificate, the API key, Sparkle's key pair, the Google client, the repo.

/**
 * A release secret: the environment's `name` on GitHub's runner (the workflow's secrets), else the field `ref` of
 * 1Password's Agents vault on the maintainer's Mac. GitHub sets an unset secret to an empty string, so an empty value
 * falls through to `op`; either missing fails naming `name`. Never printed, and taken out of the environment so no
 * child process (the app's build, Swift) inherits it.
 */
async function secret(name: string, ref: string) {
  const value =
    process.env[name] ||
    (await execOk(["op", "read", "-n", `op://Agents/${ref}`]).catch(() => {
      throw new Error(`missing secret ${name}`);
    }));
  delete process.env[name];
  return value;
}

const ROOT = join(import.meta.dir, "../..");
const out = join(ROOT, "dist");
const {
  positionals: [step],
} = parseArgsOrThrow({ allowPositionals: true });
if (step && step !== "build" && step !== "publish") {
  throw new Error(`unknown step ${step}: build, publish or none`);
}
const version = process.env.LIFE_VERSION;
const repo = process.env.LIFE_RELEASES_REPO;
if (!(version && repo)) {
  throw new Error("a release needs LIFE_RELEASES_REPO and LIFE_VERSION");
}
const zip = join(out, `Life-${version}.zip`);
const dmg = join(out, `Life-${version}.dmg`);
const updates = join(out, "updates");

/** Publishes the zip, the DMG and the appcast a build left in dist/ as the GitHub release `v<version>`. */
const publish = async () => {
  await execOk(
    [
      ...["gh", "release", "create", `v${version}`, "--repo", repo],
      ...["--title", `Life ${version}`, "--notes", `Life ${version}`],
      ...[zip, dmg, join(updates, "appcast.xml")],
    ],
    { cwd: ROOT, timeout: HOUR }
  );
  console.log(
    `release ${version}: https://github.com/${repo}/releases/tag/v${version}`
  );
};

if (step === "publish") {
  await publish();
  process.exit(0);
}

const SIGNING_KEYCHAIN = join(
  homedir(),
  "Library",
  "Keychains",
  "life-signing.keychain-db"
);
// The Developer ID certificate the release keychain holds (its name is the owner's, so it is read, never written here).
const identity =
  process.env.LIFE_SIGN_IDENTITY ??
  (
    await execOk([
      ...["security", "find-identity", "-v", "-p", "codesigning"],
      SIGNING_KEYCHAIN,
    ])
  ).match(/"(Developer ID Application: [^"]+)"/)?.[1] ??
  "";
if (!identity.startsWith("Developer ID Application")) {
  throw new Error("a release needs a Developer ID Application identity");
}
// Every secret up front: a missing one fails before the build, not after it.
// The Google OAuth client this build carries: 1Password's document "Life Google OAuth client (life-oauth-261128)", read
// by its item and file ids, which an `op://` reference needs (the title's parentheses break one).
const googleClient = await secret(
  "LIFE_GOOGLE_CLIENT_JSON",
  "vkw6rkvdnksnwh55kfkht76dmq/57nlzxqv5iya4xbxnbvk3qgnba"
);
const ascKeyP8 = await secret(
  "ASC_KEY_P8",
  "App Store Connect API key/credential"
);
const ascKeyId = await secret("ASC_KEY_ID", "App Store Connect API key/key id");
const ascIssuerId = await secret(
  "ASC_ISSUER_ID",
  "App Store Connect API key/issuer id"
);
// The appcast's EdDSA signature: a base64 Ed25519 seed, on generate_appcast's stdin.
const sparklePrivateKey = await secret(
  "SPARKLE_ED_PRIVATE_KEY",
  "Life Sparkle EdDSA key/password"
);
// The public half of Sparkle's key pair, which every app carries as SUPublicEDKey: a new pair changes it here.
const sparklePublicKey = "J3CtCGPj/CZ3Uk/nJ19xnb8ApFSYzm8rdOIlzyhNohk=";
// What the build of the app is told (Bun's child processes do not see a changed `process.env`): the identity to sign
// with, the app's feed (the latest release's appcast), its Sparkle public key, and the Google client's file.
const env = {
  ...process.env,
  LIFE_APPCAST_URL: `https://github.com/${repo}/releases/latest/download/appcast.xml`,
  LIFE_SIGN_IDENTITY: identity,
  LIFE_SPARKLE_KEY: sparklePublicKey,
};

const run = (cmd: string[], stdin?: string) =>
  execOk(cmd, { cwd: ROOT, env, stdin, timeout: HOUR });

/**
 * Notarizes `file` with Apple's service and staples the ticket to `staple`. The `.p8` notarytool reads is written for
 * the call alone and deleted whether it succeeds or not.
 */
async function notarize(file: string, staple: string) {
  await withScratchDir("life-notary-", async (notary) => {
    const notaryKey = join(notary, "key.p8");
    await writeFile(notaryKey, ascKeyP8, { mode: 0o600 });
    await run([
      ...["xcrun", "notarytool", "submit", file, "--wait"],
      ...["--key", notaryKey, "--key-id", ascKeyId, "--issuer", ascIssuerId],
    ]);
  });
  await run(["xcrun", "stapler", "staple", staple]);
}

// scripts/packaging/app.ts reads the client as a file path, so the build gets one, for its own length and gone after it.
await withScratchDir("life-google-", async (googleDir) => {
  const googleFile = join(googleDir, "google-client.json");
  await writeFile(googleFile, googleClient, { mode: 0o600 });
  await execOk(["bun", join(ROOT, "scripts", "packaging", "app.ts"), out], {
    cwd: ROOT,
    env: { ...env, LIFE_GOOGLE_CLIENT: googleFile },
    timeout: HOUR,
  });
});
const app = join(out, "Life.app");
await rm(zip, { force: true });
await run(["ditto", "-c", "-k", "--keepParent", app, zip]);
await notarize(zip, app);
// The zip again, now holding the stapled app: what an update downloads.
await rm(zip, { force: true });
await run(["ditto", "-c", "-k", "--keepParent", app, zip]);

const stage = join(out, "dmg");
await rm(stage, { force: true, recursive: true });
await mkdir(stage, { recursive: true });
await run(["ditto", app, join(stage, "Life.app")]);
await symlink("/Applications", join(stage, "Applications"));
await rm(dmg, { force: true });
await run([
  "hdiutil",
  "create",
  "-volname",
  "Life",
  "-srcfolder",
  stage,
  "-format",
  "UDZO",
  dmg,
]);
await run(["codesign", "--sign", identity, "--timestamp", dmg]);
await notarize(dmg, dmg);

// The feed: Sparkle's generate_appcast signs the zip with the key read above and lists it, downloaded from this release.
await rm(updates, { force: true, recursive: true });
await mkdir(updates, { recursive: true });
await run(["ditto", zip, join(updates, `Life-${version}.zip`)]);
await run(
  [
    join(ROOT, "apps", "mac", "Frameworks", "bin", "generate_appcast"),
    "--download-url-prefix",
    `https://github.com/${repo}/releases/download/v${version}/`,
    "--ed-key-file",
    "-",
    updates,
  ],
  sparklePrivateKey
);
if (step === "build") {
  console.log(`built, nothing published: ${zip} ${dmg} ${updates}/appcast.xml`);
} else {
  await publish();
}
