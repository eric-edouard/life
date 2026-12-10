import { join } from "node:path";
import { buildNumber } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { execOk } from "@life/server/src/core/proc";
import project from "../../apps/voice/apps/ios/project.yml";
import { archive } from "../../apps/voice/scripts/dsyms";
import { inHeavyLane } from "../gates/heavy-lane";
import { parseScriptArgs, withScratchDir } from "../shared/script-cli";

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
const IOS = join(ROOT, "apps", "voice", "apps", "ios");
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
await execOk(["bun", "run", "ios:project"], { cwd: ROOT });
await withScratchDir("life-testflight-", async (tmp) => {
  const archivePath = join(tmp, "Life.xcarchive");
  await execOk(
    [
      "asc",
      "publish",
      "testflight",
      ...["--app", app.id, "--group", group.id, "--wait"],
      ...["--project", join(IOS, "Life.xcodeproj"), "--scheme", "Life"],
      ...["--archive-path", archivePath],
      ...["--archive-xcodebuild-flag", "-allowProvisioningUpdates"],
      ...["--archive-xcodebuild-flag", "-skipPackagePluginValidation"],
      ...["--archive-xcodebuild-flag", `CURRENT_PROJECT_VERSION=${build}`],
      ...["--build-number", build],
      ...(notes ? ["--test-notes", notes, "--locale", "en-US"] : []),
    ],
    { timeout: 30 * 60_000 }
  );
  await archive(
    join(archivePath, "dSYMs"),
    "*.dSYM",
    gitOut(ROOT, ["rev-parse", "HEAD"]),
    ROOT
  );
});
console.log(
  `${app.attributes.name} ${build} is on TestFlight, group ${group.attributes.name}.`
);
