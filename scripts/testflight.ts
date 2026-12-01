import { join } from "node:path";
import { buildNumber } from "@life/server/src/core/clock";
import { $ } from "bun";
import project from "../apps/lifelog/apps/ios/project.yml";
import { inHeavyLane } from "./heavy-lane";

// The iPhone app on TestFlight: archived, uploaded and added to the app's internal group with `asc`, one command:
//   bun scripts/testflight.ts [--notes "what to test"]
// It adds no one. A pilot becomes a tester when the owner makes them an App Store Connect user with the least role
// (docs/plans/2026-11-28-packaging/spec.md); an internal group holds those users, and a build added to it needs no
// beta review. The app's record must exist in App Store Connect (the bundle id in `project.yml`); `asc auth` is set up.

// An owner-facing build: the release lane.
await inHeavyLane("release");

const ROOT = join(import.meta.dir, "..");
const IOS = join(ROOT, "apps", "lifelog", "apps", "ios");
const bundleId: string = project.settings.base.LIFELOG_BUNDLE_ID;
const notesAt = process.argv.indexOf("--notes");
const notes = notesAt > 0 ? process.argv[notesAt + 1] : undefined;

const asc = async (...args: string[]) =>
  (await $`asc ${args} --output json`.quiet().json()) as {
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
await $`bun run ios:project`.cwd(ROOT);
await $`asc publish testflight ${[
  ...["--app", app.id, "--group", group.id, "--wait"],
  ...["--project", join(IOS, "Lifelog.xcodeproj"), "--scheme", "Lifelog"],
  ...["--archive-xcodebuild-flag", "-allowProvisioningUpdates"],
  ...["--archive-xcodebuild-flag", "-skipPackagePluginValidation"],
  ...["--archive-xcodebuild-flag", `CURRENT_PROJECT_VERSION=${build}`],
  ...["--build-number", build],
  ...(notes ? ["--test-notes", notes, "--locale", "en-US"] : []),
]}`;
console.log(
  `${app.attributes.name} ${build} is on TestFlight, group ${group.attributes.name}.`
);
