import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { MIN } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";
import { isNewerVersion } from "@life/server/src/host/windows/update";

import { checkAppWindow } from "../packaging/app-window";
import { parseScriptArgs, withScratchDir } from "../shared/script-cli";
import { isSignedBy } from "./sparkle-signature";

export { isSignedBy } from "./sparkle-signature";

// The release's install, update and rollback proof, on the runner that built it, before anything is published:
//   bun scripts/release/check-mac-update.ts <new Life-x.y.z.zip> <its appcast.xml> <previous release's Life zip>
// Install: the new app passes Gatekeeper, its notarization ticket is stapled, its signature is whole, and it carries
// its window, built from the same commit (`app-window.ts`). The previous release is not held to that.
// Update: stricter than Sparkle in the previous release, which accepts either of the first two: the zip's EdDSA
// signature under the previous app's own SUPublicEDKey, and the new app satisfying the previous app's designated
// requirement (same signer); plus a higher CFBundleVersion. A deliberate key or signer change fails here on purpose.
// Rollback: Sparkle never downgrades, so going back is installing the previous release again: it must still pass
// Gatekeeper with its stapled ticket.

/** An appcast enclosure's EdDSA signature. */
const ED_SIGNATURE = /sparkle:edSignature="([^"]+)"/;

/** Runs one command and gives its output, or throws. */
export type Run = (cmd: string[]) => Promise<string>;
const runReal: Run = (cmd) => execOk(cmd, { timeout: 10 * MIN });

/** `zip` unpacked into `dir`, and its one `Life.app`. */
export async function unpack(zip: string, dir: string, run = runReal) {
  await run(["ditto", "-x", "-k", zip, dir]);
  return join(dir, "Life.app");
}

/** One key of `app`'s Info.plist. */
export const readInfo = async (app: string, key: string, run = runReal) =>
  (
    await run([
      "/usr/libexec/PlistBuddy",
      "-c",
      `Print :${key}`,
      join(app, "Contents", "Info.plist"),
    ])
  ).trim();

/** Gatekeeper's verdict on opening `app` as a download, its stapled ticket and its whole signature. */
async function checkInstalls(app: string, run = runReal) {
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
  if (signature === undefined || signature === "") {
    throw new Error(`appcast.xml lists no signed ${zipName}`);
  }
  return signature;
}

/** Refuses unless `previous`, installed, would take `next`, built from `commit` and unpacked from `newZip`. */
export async function checkUpdate(
  next: string,
  newZip: string,
  appcastFile: string,
  previous: string,
  commit: string,
  run = runReal
) {
  const [nextVersion, previousVersion] = await Promise.all([
    readInfo(next, "CFBundleVersion", run),
    readInfo(previous, "CFBundleVersion", run),
  ]);

  await checkInstalls(next, run);
  await checkAppWindow(next, { commit, run });
  process.stdout.write(
    `install: ${nextVersion} passes Gatekeeper, stapled, with its window\n`
  );

  if (!isNewerVersion(nextVersion, previousVersion)) {
    throw new Error(`${nextVersion} is not above ${previousVersion}`);
  }
  const zipName = newZip.split("/").at(-1) ?? newZip;
  const signature = edSignatureOf(
    await readFile(appcastFile, "utf-8"),
    zipName
  );
  const previousKey = await readInfo(previous, "SUPublicEDKey", run);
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
  if (requirement === undefined || requirement === "") {
    throw new Error(`${previousVersion} names no designated requirement`);
  }
  await run(["codesign", "--verify", `-R=${requirement}`, next]);
  process.stdout.write(
    `update: ${previousVersion} accepts ${nextVersion} (EdDSA, same signer, newer)\n`
  );
}

async function check(newZip: string, appcastFile: string, oldZip: string) {
  await withScratchDir("life-update-check-", async (dir) => {
    const next = await unpack(newZip, join(dir, "new"));
    const previous = await unpack(oldZip, join(dir, "old"));
    const commit = await runReal(["git", "rev-parse", "HEAD"]);
    await checkUpdate(next, newZip, appcastFile, previous, commit.trim());
    await checkInstalls(previous);
    process.stdout.write(
      "rollback: the previous release still installs and passes Gatekeeper\n"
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
  if (
    !(
      positionals.length === 3 &&
      newZip !== undefined &&
      newZip !== "" &&
      appcast !== undefined &&
      appcast !== "" &&
      oldZip !== undefined &&
      oldZip !== ""
    )
  ) {
    throw new Error("three files: the new zip, its appcast, the previous zip");
  }
  await check(newZip, appcast, oldZip);
}
