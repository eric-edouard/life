import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { buildNumber } from "@life/server/src/core/clock";
import { exec, execOk, TimedOut } from "@life/server/src/core/proc";

import {
  parseScriptArgs,
  timedStep,
  withScratchDir,
} from "../shared/script-cli";
import {
  LAUNCH_FAILED_EXIT,
  LAUNCH_UNAVAILABLE_EXIT,
  LaunchCheckFailed,
  LaunchCheckUnavailable,
  resolveLaunchRuntime,
  verifyPhoneLaunch,
} from "./phone-launch-check";

//   bun scripts/release/phone-archive.ts --out <folder>
// The one way the iPhone app becomes an archive: always unsigned (`CODE_SIGNING_ALLOWED=NO`), on GitHub and on this
// Mac alike, so archiving never needs iOS App Development profiles or Xcode automatic signing. `install-phone-ota.ts`
// signs the archive ad hoc with declared entitlements before `xcodebuild -exportArchive` applies the Ad Hoc profiles.

const IOS = join(import.meta.dir, "../../apps/ios");
const ARCHIVE_LIMIT = 1_800_000;
const PHONE_SCHEME = "Life";

interface PhoneArchive {
  archivePath: string;
  build: string;
  configuration: string;
  derived: string;
  /** The apps/ios folder to compile. */
  ios: string;
  /** The release's version; without it the project's own. */
  marketingVersion?: string;
  packages: string;
}

const phoneArchiveCommand = (archive: PhoneArchive): string[] => [
  "xcodebuild",
  "-project",
  "Life.xcodeproj",
  "-scheme",
  PHONE_SCHEME,
  "-configuration",
  archive.configuration,
  "-destination",
  "generic/platform=iOS",
  "-derivedDataPath",
  archive.derived,
  "-clonedSourcePackagesDirPath",
  archive.packages,
  "-archivePath",
  archive.archivePath,
  "-skipPackagePluginValidation",
  `CURRENT_PROJECT_VERSION=${archive.build}`,
  ...(archive.marketingVersion === undefined
    ? []
    : [`MARKETING_VERSION=${archive.marketingVersion}`]),
  "COMPILER_INDEX_STORE_ENABLE=NO",
  ...(archive.configuration === "Debug"
    ? ["DEBUG_INFORMATION_FORMAT=dwarf"]
    : []),
  "CODE_SIGNING_ALLOWED=NO",
  "-quiet",
  "archive",
];

const archivePhone = async (archive: PhoneArchive): Promise<void> => {
  await resolveLaunchRuntime();
  await timedStep("xcodegen", () =>
    execOk(["xcodegen", "generate", "--use-cache", "--quiet"], {
      cwd: archive.ios,
    })
  );
  await mkdir(archive.derived, { recursive: true });
  await rm(archive.archivePath, { force: true, recursive: true });
  try {
    await timedStep(
      `archive (${PHONE_SCHEME}, ${archive.configuration})`,
      async () => {
        const r = await exec(phoneArchiveCommand(archive), {
          cwd: archive.ios,
          timeout: ARCHIVE_LIMIT,
        });
        if (r.code !== 0) {
          throw new (r.timedOut ? TimedOut : Error)(
            archiveFailureOf(r.stdout, r.stderr)
          );
        }
      }
    );
    await timedStep("launch gate (1 MB stack)", () =>
      verifyPhoneLaunch({
        derived: archive.derived,
        ios: archive.ios,
        packages: archive.packages,
      })
    );
  } catch (error) {
    await rm(archive.archivePath, { force: true, recursive: true }).catch(
      (): undefined => undefined
    );
    throw error;
  }
};

/** Why an archive failed: xcodebuild -quiet prints the compiler's errors on stdout, under a stderr tail of noise. */
const archiveFailureOf = (stdout: string, stderr: string): string => {
  const errors = `${stdout}\n${stderr}`
    .split("\n")
    .filter((line) => /\berror:/.test(line) && !line.includes("xcodebuild["))
    .slice(0, 10);
  return [
    "xcodebuild archive failed",
    ...errors,
    stderr.trim().slice(-400),
  ].join("\n");
};

/** A detached worktree of `commit` for the length of `fn`, so a checkout that moves on can't change what compiles. */
const inTreeAt = <T>(
  repo: string,
  commit: string,
  fn: (tree: string) => Promise<T>
): Promise<T> =>
  withScratchDir("life-phone-tree-", async (dir) => {
    const tree = join(dir, "tree");
    // A run killed mid-build leaves its tree registered; its folder is gone.
    await execOk(["git", "worktree", "prune"], { cwd: repo });
    await execOk(
      ["git", "worktree", "add", "--detach", "--quiet", tree, commit],
      {
        cwd: repo,
      }
    );
    try {
      return await fn(tree);
    } finally {
      await execOk(["git", "worktree", "remove", "--force", tree], {
        cwd: repo,
      }).catch((): undefined => undefined);
    }
  });

if (import.meta.main) {
  const { values } = parseScriptArgs(
    { options: { out: { type: "string" } } },
    process.argv.slice(2)
  );
  if (!values.out) {
    throw new Error("--out <folder> is required");
  }
  const build = buildNumber();
  try {
    await archivePhone({
      archivePath: join(values.out, `${PHONE_SCHEME}.xcarchive`),
      build,
      configuration: "Release",
      derived: join(values.out, "derived"),
      ios: IOS,
      packages: join(values.out, "packages"),
    });
  } catch (error) {
    if (error instanceof LaunchCheckFailed) {
      process.stderr.write(`${error.message}\n`);
      process.exit(LAUNCH_FAILED_EXIT);
    }
    if (error instanceof LaunchCheckUnavailable) {
      process.stderr.write(`${error.message}\n`);
      process.exit(LAUNCH_UNAVAILABLE_EXIT);
    }
    throw error;
  }
  process.stdout.write(`Archived ${PHONE_SCHEME} ${build}, unsigned\n`);
}

export type { PhoneArchive };
export { archiveFailureOf, archivePhone, inTreeAt, phoneArchiveCommand };
