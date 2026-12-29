import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { MIN } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";

import { inHeavyLane } from "../gates/heavy-lane";
import { parseScriptArgs, withScratchDir } from "../shared/script-cli";
import {
  buildCatalystApp,
  CATALYST_EMBED_REL,
  checkWindowBuild,
  validateProvisioningProfile,
  verifyEmbeddedCatalystLayout,
} from "./catalyst";

// Life.app's window, the Mac Catalyst app at Contents/Helpers/Life.app. A release builds it unsigned in a job of its own,
// since it needs a newer Xcode than the app around it (release.yml, `window`):
//   LIFE_VERSION=x.y.z bun scripts/packaging/app-window.ts <window.tar.gz>
// `app.ts` then signs it into Life.app (`LIFE_APP_WINDOW`), and every finished app is checked for it below.

type Run = (cmd: string[]) => Promise<string>;
const runReal: Run = (cmd) => execOk(cmd, { timeout: 10 * MIN });

/** The app's own window, where Life.app keeps it. */
export const windowOf = (app: string) => join(app, CATALYST_EMBED_REL);

const TEAM_CERTIFICATE = /^[A-Z0-9]{10}$/u;

/**
 * Refuses a finished Life.app without its window, or with one that is not this commit's, not signed by the app's own
 * team, not allowed its Keychain by a profile naming the certificate that signed it, or not notarized.
 */
export async function checkAppWindow(
  app: string,
  { commit, run = runReal }: { commit: string; run?: Run }
): Promise<void> {
  const window = windowOf(app);
  const profile = join(window, "Contents", "embedded.provisionprofile");
  await verifyEmbeddedCatalystLayout(app, run);
  const version = await run([
    ...["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleVersion"],
    join(app, "Contents", "Info.plist"),
  ]);
  await checkWindowBuild(window, { commit, version: version.trim() }, run);
  if (!existsSync(profile)) {
    throw new Error("The app window has no provisioning profile");
  }
  const allowed = await run(["security", "cms", "-D", "-i", profile]);
  const { applicationIdentifier, teamId } =
    validateProvisioningProfile(allowed);
  if (!TEAM_CERTIFICATE.test(teamId)) {
    throw new Error("The app window's profile names no team");
  }
  // One team signed both, with Apple's chain: an unsigned, ad hoc or foreign one fails here.
  const team = `-R=anchor apple generic and certificate leaf[subject.OU] = "${teamId}"`;
  await run(["codesign", "--verify", "--strict", team, app]);
  await run(["codesign", "--verify", "--deep", "--strict", team, window]);
  const entitlements = await run([
    ...["codesign", "--display", "--entitlements", "-", "--xml"],
    window,
  ]);
  const groups =
    /<key>keychain-access-groups<\/key>\s*<array>(.*?)<\/array>/su.exec(
      entitlements
    )?.[1] ?? "";
  if (!groups.includes(`<string>${applicationIdentifier}</string>`)) {
    throw new Error("The app window is not signed for its own Keychain group");
  }
  await withScratchDir("life-window-signer-", async (dir) => {
    const prefix = join(dir, "certificate");
    await run([
      ...["codesign", "--display", `--extract-certificates=${prefix}`],
      window,
    ]);
    const signer = (await readFile(`${prefix}0`)).toString("base64");
    if (!allowed.replaceAll(/\s/gu, "").includes(`<data>${signer}</data>`)) {
      throw new Error(
        "The app window's profile does not name the certificate that signed it"
      );
    }
  });
  await run([
    ...["codesign", "--verify", "--strict", "--check-notarization"],
    ...["-R=notarized", window],
  ]);
}

if (import.meta.main) {
  const {
    positionals: [archive],
  } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "Usage: LIFE_VERSION=x.y.z bun scripts/packaging/app-window.ts <window.tar.gz>",
  });
  const version = process.env.LIFE_VERSION;
  if (archive === undefined || version === undefined || version === "") {
    throw new Error("an archive to write and LIFE_VERSION");
  }
  await inHeavyLane("mac");
  const root = join(import.meta.dir, "../..");
  const built = await buildCatalystApp({
    buildCache: join(homedir(), "Library", "Caches", "app.life.build"),
    root,
    version,
  });
  const commit = await execOk(["git", "-C", root, "rev-parse", "HEAD"]);
  await checkWindowBuild(built, { commit: commit.trim(), version });
  await execOk(["tar", "-czf", archive, "-C", dirname(built), "Life.app"]);
}
