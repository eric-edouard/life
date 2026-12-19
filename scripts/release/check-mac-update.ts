import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { MIN } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";
import { isNewerVersion } from "@life/server/src/host/windows/update";

import { parseScriptArgs, withScratchDir } from "../shared/script-cli";

// The release's install, update and rollback proof, on the runner that built it, before anything is published:
//   bun scripts/release/check-mac-update.ts <new Life-x.y.z.zip> <its appcast.xml> <previous release's Life zip>
// Install: the new app passes Gatekeeper, its notarization ticket is stapled and its signature is whole.
// Update: stricter than Sparkle in the previous release, which accepts either of the first two: the zip's EdDSA
// signature under the previous app's own SUPublicEDKey, and the new app satisfying the previous app's designated
// requirement (same signer); plus a higher CFBundleVersion. A deliberate key or signer change fails here on purpose.
// Rollback: Sparkle never downgrades, so going back is installing the previous release again: it must still pass
// Gatekeeper with its stapled ticket.

/** An appcast enclosure's EdDSA signature. */
const ED_SIGNATURE = /sparkle:edSignature="([^"]+)"/;

const run = (cmd: string[]) => execOk(cmd, { timeout: 10 * MIN });

/** `zip` unpacked into `dir`, and its one `Life.app`. */
async function unpack(zip: string, dir: string) {
  await run(["ditto", "-x", "-k", zip, dir]);
  return join(dir, "Life.app");
}

/** One key of `app`'s Info.plist. */
const readInfo = async (app: string, key: string) =>
  (
    await run([
      "/usr/libexec/PlistBuddy",
      "-c",
      `Print :${key}`,
      join(app, "Contents", "Info.plist"),
    ])
  ).trim();

/** Gatekeeper's verdict on opening `app` as a download, its stapled ticket and its whole signature. */
async function checkInstalls(app: string) {
  await run(["codesign", "--verify", "--deep", "--strict", app]);
  await run(["spctl", "--assess", "--type", "execute", "-vv", app]);
  await run(["xcrun", "stapler", "validate", app]);
}

/** The `sparkle:edSignature` the appcast gives `zip` (by file name), or a refusal. */
export function edSignatureOf(appcast: string, zipName: string) {
  const item = appcast
    .split("<enclosure")
    .find((part) => part.includes(`/${zipName}"`));
  const signature = item?.match(ED_SIGNATURE)?.[1];
  if (!signature) {
    throw new Error(`appcast.xml lists no signed ${zipName}`);
  }
  return signature;
}

/** Whether `signature` (base64) signs `data` under the raw Ed25519 `publicKey` (base64), as Sparkle checks it. */
const bytesForCrypto = (data: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(data);

export async function isSignedBy(
  data: Uint8Array,
  signature: string,
  publicKey: string
) {
  const key = await crypto.subtle.importKey(
    "raw",
    bytesForCrypto(Buffer.from(publicKey, "base64")),
    "Ed25519",
    false,
    ["verify"]
  );
  return crypto.subtle.verify(
    "Ed25519",
    key,
    bytesForCrypto(Buffer.from(signature, "base64")),
    bytesForCrypto(data)
  );
}

async function check(newZip: string, appcastFile: string, oldZip: string) {
  await withScratchDir("life-update-check-", async (dir) => {
    const next = await unpack(newZip, join(dir, "new"));
    const previous = await unpack(oldZip, join(dir, "old"));
    const [nextVersion, previousVersion] = await Promise.all([
      readInfo(next, "CFBundleVersion"),
      readInfo(previous, "CFBundleVersion"),
    ]);

    await checkInstalls(next);
    console.log(`install: ${nextVersion} passes Gatekeeper, stapled`);

    if (!isNewerVersion(nextVersion, previousVersion)) {
      throw new Error(`${nextVersion} is not above ${previousVersion}`);
    }
    const zipName = newZip.split("/").at(-1) ?? newZip;
    const signature = edSignatureOf(
      await readFile(appcastFile, "utf8"),
      zipName
    );
    const previousKey = await readInfo(previous, "SUPublicEDKey");
    if (!(await isSignedBy(await readFile(newZip), signature, previousKey))) {
      throw new Error(
        `${zipName}'s EdDSA signature fails ${previousVersion}'s key`
      );
    }
    const requirement = (
      await run(["codesign", "--display", "--requirements", "-", previous])
    )
      .split("\n")
      .find((line) => line.startsWith("designated => "))
      ?.slice("designated => ".length);
    if (!requirement) {
      throw new Error(`${previousVersion} names no designated requirement`);
    }
    await run(["codesign", "--verify", `-R=${requirement}`, next]);
    console.log(
      `update: ${previousVersion} accepts ${nextVersion} (EdDSA, same signer, newer)`
    );

    await checkInstalls(previous);
    console.log(
      `rollback: ${previousVersion} still installs and passes Gatekeeper`
    );
  });
}

if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "Usage: bun scripts/release/check-mac-update.ts <new zip> <appcast.xml> <previous zip>",
  });
  const [newZip, appcast, oldZip] = positionals;
  if (!(positionals.length === 3 && newZip && appcast && oldZip)) {
    throw new Error("three files: the new zip, its appcast, the previous zip");
  }
  await check(newZip, appcast, oldZip);
}
