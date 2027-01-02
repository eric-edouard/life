import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { HOUR } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";

import {
  parseScriptArgs,
  timedStep,
  withScratchDir,
} from "../shared/script-cli";
import { createMacDmg, makeDmgUnlessMacOnly } from "./create-mac-dmg";
import { addMacDelta } from "./mac-delta";
import { sparklePublicKey } from "./sparkle-signature";

// Build a release a friend can open: Life.app signed with the owner's Developer ID under the hardened runtime,
// notarized and stapled; a zip of it (what Sparkle downloads, listed in appcast.xml with its EdDSA signature) and a DMG
// holding it (none with `LIFE_MAC_ONLY=true`); both as a GitHub release of the
// repository the releases go to (`LIFE_RELEASES_REPO`, owner/name). Usage:
//   LIFE_RELEASES_REPO=<owner/name> LIFE_VERSION=0.1.0 bun scripts/release/release.ts build
// Publication is exclusive to the protected release workflow after attestation.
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
  const fromEnv = process.env[name];
  const value =
    fromEnv !== undefined && fromEnv !== ""
      ? fromEnv
      : await execOk(["op", "read", "-n", `op://Agents/${ref}`]).catch(() => {
          throw new Error(`missing secret ${name}`);
        });
  Reflect.deleteProperty(process.env, name);
  return value;
}

const ROOT = join(import.meta.dir, "../..");
const out = join(ROOT, "dist");
const {
  positionals: [step],
} = parseScriptArgs({ allowPositionals: true });
if (step !== "build") {
  throw new Error(
    "Use build. Only the protected tag workflow publishes releases."
  );
}
const version = process.env.LIFE_VERSION;
const repo = process.env.LIFE_RELEASES_REPO;
if (
  !(
    version !== undefined &&
    version !== "" &&
    repo !== undefined &&
    repo !== ""
  )
) {
  throw new Error("a release needs LIFE_RELEASES_REPO and LIFE_VERSION");
}
const zip = join(out, `Life-${version}.zip`);
const dmg = join(out, `Life-${version}.dmg`);
const updates = join(out, "updates");
const urlPrefix = `https://github.com/${repo}/releases/download/v${version}/`;

const SIGNING_KEYCHAIN = join(
  homedir(),
  "Library",
  "Keychains",
  "life-signing.keychain-db"
);
// The Developer ID certificate the release keychain holds (its name is the owner's, so it is read, never written here).
const identity =
  process.env.LIFE_SIGN_IDENTITY ??
  /"(Developer ID Application: [^"]+)"/u.exec(
    await execOk([
      ...["security", "find-identity", "-v", "-p", "codesigning"],
      SIGNING_KEYCHAIN,
    ])
  )?.[1] ??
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
// Life's registration with Telegram: optional, since a build without it asks each person for keys of their own.
const telegramApp = process.env.LIFE_TELEGRAM_APP_JSON ?? "";
delete process.env.LIFE_TELEGRAM_APP_JSON;
// The appcast's EdDSA signature: a base64 Ed25519 seed, on generate_appcast's stdin.
const sparklePrivateKey = await secret(
  "SPARKLE_ED_PRIVATE_KEY",
  "Life Sparkle EdDSA key/password"
);
// What the build of the app is told (Bun's child processes do not see a changed `process.env`): the identity to sign
// with, the app's feed (the latest release's appcast), its Sparkle public key, and the Google client's file.
const env = {
  ...process.env,
  COPYFILE_DISABLE: "1",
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
      "xcrun",
      "notarytool",
      "submit",
      file,
      "--wait",
      "--key",
      notaryKey,
      "--key-id",
      ascKeyId,
      "--issuer",
      ascIssuerId,
    ]);
  });
  await run(["xcrun", "stapler", "staple", staple]);
}

// scripts/packaging/app.ts reads the client as a file path, so the build gets one, for its own length and gone after it.
// Each phase prints its time (`[<s>s] <name>`), so a slow release shows where it went.
await timedStep("app build", () =>
  withScratchDir("life-google-", async (googleDir) => {
    const googleFile = join(googleDir, "google-client.json");
    await writeFile(googleFile, googleClient, { mode: 0o600 });
    // app.ts's own per-part times, printed once it ends (execOk keeps a child's output).
    const buildLog = await execOk(
      ["bun", join(ROOT, "scripts", "packaging", "app.ts"), out],
      {
        cwd: ROOT,
        env: {
          ...env,
          LIFE_GOOGLE_CLIENT: googleFile,
          LIFE_TELEGRAM_APP_JSON: telegramApp,
        },
        timeout: HOUR,
      }
    );
    process.stdout.write(buildLog);
  })
);
const app = join(out, "Life.app");
await timedStep("zip notarize and staple", async () => {
  await rm(zip, { force: true });
  await run(["ditto", "-c", "-k", "--norsrc", "--keepParent", app, zip]);
  await notarize(zip, app);
  // The zip again, now holding the stapled app: what an update downloads.
  await rm(zip, { force: true });
  await run(["ditto", "-c", "-k", "--norsrc", "--keepParent", app, zip]);
});

const makeDmg = async () => {
  const stage = join(out, "dmg");
  await rm(stage, { force: true, recursive: true });
  await mkdir(stage, { recursive: true });
  await run(["ditto", "--norsrc", app, join(stage, "Life.app")]);
  await symlink("/Applications", join(stage, "Applications"));
  await rm(dmg, { force: true });
  await createMacDmg(stage, dmg);
  await run(["codesign", "--sign", identity, "--timestamp", dmg]);
  await notarize(dmg, dmg);
};
const hasDmg = await makeDmgUnlessMacOnly(process.env.LIFE_MAC_ONLY, () =>
  timedStep("dmg create, sign and notarize", makeDmg)
);

// The feed: Sparkle's generate_appcast signs the zip with the key read above and lists it, downloaded from this release.
await timedStep("appcast", async () => {
  await rm(updates, { force: true, recursive: true });
  await mkdir(updates, { recursive: true });
  await run(["ditto", zip, join(updates, `Life-${version}.zip`)]);
  await run(
    [
      join(ROOT, "apps", "mac", "Frameworks", "bin", "generate_appcast"),
      "--download-url-prefix",
      urlPrefix,
      "--ed-key-file",
      "-",
      updates,
    ],
    sparklePrivateKey
  );
});
// Only a public release has one: everyone it is offered to comes from the public release before it.
const previousZip = process.env.LIFE_PREVIOUS_ZIP ?? "";
if (previousZip !== "") {
  await timedStep("small download", () =>
    addMacDelta({
      previousZip,
      signingKey: sparklePrivateKey,
      updates,
      urlPrefix,
      zip,
    })
  );
}
process.stdout.write(
  `built, nothing published: ${zip} ${hasDmg ? dmg : "(no DMG)"} ${updates}/appcast.xml\n`
);
