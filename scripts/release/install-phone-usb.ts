// Build a commit and install it directly on the paired iPhone and Watch (devicectl).
// One standing worktree keeps derived data and dSYMs, so a build recompiles only what changed:
//   bun run install:phone [-- <commit>] [--no-install] [--no-watch]
// The default commit is origin/main after a fetch. The dSYMs (app, widgets, Watch) go to the store
// in scripts/release/dsyms.ts before anything is installed, so every installed build can be symbolicated.
// --no-install only builds and archives. --no-watch skips the Watch. The Watch app embedded in the
// phone build can't be installed directly, so the Watch scheme is built and installed on its own.
// A build is skipped when the iOS app's files, the devices and Xcode are the ones of the last build that finished (its key,
// beside the products); the install and launch still run. Each step prints its time.
// Devices: VOICE_PHONE_UDID and VOICE_WATCH_UDID, from the environment or the root checkout's .env
// (nothing of the owner's is committed).

import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { buildNumber } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { execOk } from "@life/server/src/core/proc";

import { inHeavyLane } from "../gates/heavy-lane";
import { parseScriptArgs, timedStep } from "../shared/script-cli";
import { archive, checkouts } from "./dsyms";

// An owner-facing build: the release lane.
await inHeavyLane("release");

const { positionals, values } = parseScriptArgs({
  allowPositionals: true,
  options: {
    "no-install": { type: "boolean" },
    "no-watch": { type: "boolean" },
  },
});
const install = values["no-install"] !== true;
const watch = values["no-watch"] !== true;
const ref = positionals[0] ?? "origin/main";

const [root = "."] = checkouts();
const dotenv = await Bun.file(`${root}/.env`)
  .text()
  .catch(() => "");
const device = (name: string) => {
  const udid =
    process.env[name] ?? new RegExp(`^${name}=(\\S+)`, "m").exec(dotenv)?.[1];
  if (udid === undefined || udid === "") {
    throw new Error(`set ${name} in ${root}/.env`);
  }
  return udid;
};
const phone = device("VOICE_PHONE_UDID");
const watchUdid = watch ? device("VOICE_WATCH_UDID") : "";
gitOut(root, ["fetch", "--quiet", "origin"]);
const sha = gitOut(root, ["rev-parse", "--short", `${ref}^{commit}`]);
const tree = join(homedir(), "Library/Caches/life-build/install-build");
const oldTree = join(root, "derived/install-build");
const ios = `${tree}/apps/ios`;
const derived = `${tree}/.build/device`;
const products = `${derived}/Build/Products`;
// The build number, the UTC build time (`buildNumber`): computed once, so the phone's and the watch's builds carry the same one.
const stamp = buildNumber();
const build = (scheme: string, udid: string, ...extra: string[]) =>
  execOk(
    [
      "xcodebuild",
      "-project",
      "Life.xcodeproj",
      "-scheme",
      scheme,
      "-configuration",
      "Release",
      "-destination",
      `id=${udid}`,
      "-derivedDataPath",
      derived,
      "-allowProvisioningUpdates",
      "-skipPackagePluginValidation",
      ...extra,
      `CURRENT_PROJECT_VERSION=${stamp}`,
      "-quiet",
      "build",
    ],
    { cwd: ios, timeout: 30 * 60_000 }
  );

gitOut(root, ["worktree", "prune"]);
await timedStep("checkout", async () => {
  if (await Bun.file(`${tree}/.git`).exists()) {
    gitOut(tree, ["checkout", "--quiet", "--force", "--detach", sha]);
  } else {
    mkdirSync(dirname(tree), { recursive: true });
    gitOut(root, ["worktree", "add", "--detach", "--quiet", tree, sha]);
  }
});
if (existsSync(oldTree)) {
  const oldReal = realpathSync(oldTree);
  const listed = git(root, ["worktree", "list", "--porcelain"]);
  const registered =
    listed.exitCode === 0
      ? listed.stdout
          .toString()
          .split("\n")
          .filter((line) => line.startsWith("worktree "))
          .map((line) => line.slice("worktree ".length))
          .find((wt) => {
            try {
              return realpathSync(wt) === oldReal;
            } catch {
              return false;
            }
          })
      : undefined;
  if (registered !== undefined) {
    const removed = git(root, ["worktree", "remove", "--force", registered]);
    if (removed.exitCode !== 0) {
      process.stderr.write(
        `install-phone-usb: could not remove old worktree ${oldTree}; continuing\n`
      );
    }
  }
}
// What the build reads: the iOS app's tree and Life's fonts (`assets/fonts`, absent from commits before they moved
// there), the devices it is signed for and Xcode;
// written after a build finished.
const revOrEmpty = (spec: string) => {
  const r = git(tree, ["rev-parse", spec]);
  return r.exitCode === 0 ? r.stdout.toString().trim() : "";
};
const key = [
  gitOut(tree, ["rev-parse", "HEAD:apps/ios"]),
  revOrEmpty("HEAD:assets/fonts"),
  phone,
  watchUdid,
  (await execOk(["xcodebuild", "-version"])).trim(),
].join("|");
const keyFile = `${derived}/built.key`;
const isBuilt =
  (await Bun.file(keyFile)
    .text()
    .catch(() => "")) === key &&
  (await Bun.file(`${products}/Release-iphoneos/Life.app/Info.plist`).exists());
if (isBuilt) {
  process.stdout.write(
    "build: skipped, the iOS app has not changed since the last build\n"
  );
} else {
  rmSync(keyFile, { force: true });
  await timedStep("xcodegen", () =>
    execOk(["xcodegen", "generate", "--quiet"], { cwd: ios })
  );
  await timedStep("build phone", () => build("Life", phone));
  if (watch) {
    await timedStep("build watch", () =>
      build("LifeWatch", watchUdid, "-allowProvisioningDeviceRegistration")
    );
  }
  const kept = await archive(products, "*/*.dSYM", sha);
  process.stdout.write(
    `dSYMs kept for ${sha}: ${Bun.inspect(kept.binaries)}\n`
  );
  await Bun.write(keyFile, key);
}
if (install) {
  await timedStep("install", async () => {
    await execOk(
      [
        "xcrun",
        "devicectl",
        "device",
        "install",
        "app",
        "--device",
        phone,
        `${products}/Release-iphoneos/Life.app`,
      ],
      { timeout: 30 * 60_000 }
    );
    if (watch) {
      await execOk(
        [
          "xcrun",
          "devicectl",
          "device",
          "install",
          "app",
          "--device",
          watchUdid,
          `${products}/Release-watchos/LifeWatch.app`,
        ],
        { timeout: 30 * 60_000 }
      );
    }
  });
  // The bundle id as built (PHONE_BUNDLE_ID in project.yml).
  const id = (
    await execOk([
      "plutil",
      "-extract",
      "CFBundleIdentifier",
      "raw",
      `${products}/Release-iphoneos/Life.app/Info.plist`,
    ])
  ).trim();
  await timedStep("launch", () =>
    execOk(
      [
        "xcrun",
        "devicectl",
        "device",
        "process",
        "launch",
        "--device",
        phone,
        id,
      ],
      { timeout: 30 * 60_000 }
    )
  );
}
