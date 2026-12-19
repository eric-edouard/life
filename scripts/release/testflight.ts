import { join } from "node:path";

import { buildNumber, HOUR } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { execOk } from "@life/server/src/core/proc";

import project from "../../apps/ios/project.yml";
import { inHeavyLane } from "../gates/heavy-lane";
import { parseScriptArgs, withScratchDir } from "../shared/script-cli";
import { archive, verifyAppSymbols } from "./dsyms";

// The iPhone app on TestFlight: archived, uploaded and added to the app's internal group with `asc`, one command:
//   bun scripts/release/testflight.ts [--notes "what to test"]
// It adds no one. A pilot becomes a tester when the owner makes them an App Store Connect user with the least role
// (docs/plans/2026-11-28-packaging/spec.md); an internal group holds those users, and a build added to it needs no
// beta review. The app's record must exist in App Store Connect (the bundle id in `project.yml`); `asc auth` is set up.

const {
  values: { notes },
} = parseScriptArgs({
  options: {
    notes: { type: "string" },
  },
  usage: 'usage: bun scripts/release/testflight.ts [--notes "what to test"]',
});

// An owner-facing build: the release lane.
await inHeavyLane("release");

const ROOT = join(import.meta.dir, "../..");
const IOS = join(ROOT, "apps", "ios");
const bundleId: string = project.settings.base.PHONE_BUNDLE_ID;

const asc = async (...args: string[]) =>
  JSON.parse(await execOk(["asc", ...args, "--output", "json"])) as {
    data: { id: string; attributes: { name: string } }[];
  };
const [app] = (await asc("apps", "list", "--bundle-id", bundleId)).data;
if (!app) {
  throw new Error(
    `no app ${bundleId} in App Store Connect: the owner creates its record once`
  );
}
const [group] = (
  await asc("testflight", "groups", "list", "--app", app.id, "--internal")
).data;
if (!group) {
  throw new Error(`${app.attributes.name} has no internal TestFlight group`);
}

// The build number is the UTC build time (`buildNumber`, as install-phone.ts makes it): it only grows.
const build = buildNumber();
const RELEASE_TIMEOUT: number = HOUR / 2;
const createArchive = async (archivePath: string): Promise<void> => {
  await execOk(
    [
      "asc",
      "xcode",
      "archive",
      "--project",
      join(IOS, "Life.xcodeproj"),
      "--scheme",
      "Life",
      "--archive-path",
      archivePath,
      "--xcodebuild-flag=-allowProvisioningUpdates",
      "--xcodebuild-flag=-skipPackagePluginValidation",
      `--xcodebuild-flag=CURRENT_PROJECT_VERSION=${build}`,
    ],
    { timeout: RELEASE_TIMEOUT }
  );
};
// Unlocked here, before the export signs: a locked signing keychain makes codesign ask the owner for its password.
await execOk(
  [
    "bun",
    "scripts/release/ota-signing.ts",
    project.settings.base.DEVELOPMENT_TEAM,
  ],
  { cwd: ROOT, timeout: RELEASE_TIMEOUT }
);
await execOk(["bun", "run", "ios:project"], { cwd: ROOT });
await withScratchDir("life-testflight-", async (tmp) => {
  const archivePath = join(tmp, "Life.xcarchive");
  const ipaPath = join(tmp, "Life.ipa");

  await createArchive(archivePath);
  // Retain symbols before anything can leave this machine, even if publication later times out.
  const kept = await archive(
    join(archivePath, "dSYMs"),
    "*.dSYM",
    gitOut(ROOT, ["rev-parse", "HEAD"])
  );
  await verifyAppSymbols(
    join(archivePath, "Products/Applications/Life.app/Life"),
    kept.binaries
  );
  await execOk(
    [
      "asc",
      "xcode",
      "export",
      "--archive-path",
      archivePath,
      "--ipa-path",
      ipaPath,
      "--xcodebuild-flag=-allowProvisioningUpdates",
    ],
    { timeout: RELEASE_TIMEOUT }
  );
  await execOk(
    [
      "asc",
      "publish",
      "testflight",
      "--app",
      app.id,
      "--group",
      group.id,
      "--wait",
      "--ipa",
      ipaPath,
      "--build-number",
      build,
      ...(notes ? ["--test-notes", notes, "--locale", "en-US"] : []),
    ],
    { timeout: RELEASE_TIMEOUT }
  );
});
console.log(
  `${app.attributes.name} ${build} is on TestFlight, group ${group.attributes.name}.`
);
