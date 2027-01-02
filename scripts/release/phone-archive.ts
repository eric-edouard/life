import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { buildNumber, MIN } from "@life/server/src/core/clock";
import { exec, execOk, TimedOut } from "@life/server/src/core/proc";

import {
  parseScriptArgs,
  timedStep,
  withScratchDir,
} from "../shared/script-cli";
import {
  exitForLaunchError,
  resolveLaunchRuntime,
  verifyPhoneLaunch,
  xcodeBuildFailureOf,
} from "./phone-launch-check";

//   bun scripts/release/phone-archive.ts --out <folder>
// The one way the iPhone app becomes an archive: always unsigned (`CODE_SIGNING_ALLOWED=NO`), on GitHub and on this
// Mac alike, so archiving never needs iOS App Development profiles or Xcode automatic signing. `install-phone-ota.ts`
// signs the archive ad hoc with declared entitlements before `xcodebuild -exportArchive` applies the Ad Hoc profiles.

const IOS = join(import.meta.dir, "../../apps/ios");
const ARCHIVE_LIMIT = 1_800_000;
const WORKTREE_LIMIT: number = 10 * MIN;
const PHONE_SCHEME = "Life";

interface PhoneArchive {
  archivePath: string;
  build: string;
  configuration: string;
  derived: string;
  /** The apps/ios folder to compile. */
  ios: string;
  /** This exact tree already passed the launch gate elsewhere. */
  isLaunchChecked?: boolean;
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

const archivePhone = async (
  archive: PhoneArchive,
  deps: {
    execArchive?: typeof exec;
    generateProject?: () => Promise<unknown>;
    resolveLaunchRuntime?: typeof resolveLaunchRuntime;
    verifyPhoneLaunch?: typeof verifyPhoneLaunch;
  } = {}
): Promise<void> => {
  const isLaunchChecked = archive.isLaunchChecked === true;
  if (!isLaunchChecked) {
    await (deps.resolveLaunchRuntime ?? resolveLaunchRuntime)();
  }
  await timedStep(
    "xcodegen",
    deps.generateProject ??
      (() =>
        execOk(["xcodegen", "generate", "--use-cache", "--quiet"], {
          cwd: archive.ios,
        }))
  );
  await mkdir(archive.derived, { recursive: true });
  await rm(archive.archivePath, { force: true, recursive: true });
  try {
    await timedStep(
      `archive (${PHONE_SCHEME}, ${archive.configuration})`,
      async () => {
        const r = await (deps.execArchive ?? exec)(
          phoneArchiveCommand(archive),
          {
            cwd: archive.ios,
            timeout: ARCHIVE_LIMIT,
          }
        );
        if (r.code !== 0) {
          throw new (r.timedOut ? TimedOut : Error)(
            archiveFailureOf(r.stdout, r.stderr)
          );
        }
      }
    );
    if (!isLaunchChecked) {
      await timedStep("launch gate (1 MB stack)", () =>
        (deps.verifyPhoneLaunch ?? verifyPhoneLaunch)({
          derived: archive.derived,
          ios: archive.ios,
          packages: archive.packages,
        })
      );
    }
  } catch (error) {
    await rm(archive.archivePath, { force: true, recursive: true }).catch(
      (): undefined => undefined
    );
    throw error;
  }
};

/** Why an archive failed: xcodebuild -quiet prints the compiler's errors on stdout, under a stderr tail of noise. */
const archiveFailureOf = (stdout: string, stderr: string): string =>
  xcodeBuildFailureOf("xcodebuild archive failed", stdout, stderr);

/** A detached worktree of `commit` for the length of `fn`, so a checkout that moves on can't change what compiles. */
const inTreeAt = <T>(
  repo: string,
  commit: string,
  fn: (tree: string) => Promise<T>,
  run: typeof execOk = execOk
): Promise<T> =>
  withScratchDir("life-phone-tree-", async (dir) => {
    const tree = join(dir, "tree");
    const opts = { cwd: repo, group: true, timeout: WORKTREE_LIMIT };
    // A run killed mid-build leaves its tree registered; its folder is gone.
    await run(["git", "worktree", "prune"], opts);
    try {
      await run(
        ["git", "worktree", "add", "--detach", "--quiet", tree, commit],
        opts
      );
      return await fn(tree);
    } finally {
      // Double --force also drops a locked partial registration if `add` timed out and was SIGKILLed.
      await run(
        ["git", "worktree", "remove", "--force", "--force", tree],
        opts
      ).catch((): undefined => undefined);
    }
  });

if (import.meta.main) {
  const { values } = parseScriptArgs(
    { options: { out: { type: "string" } } },
    process.argv.slice(2)
  );
  if (values.out === undefined || values.out === "") {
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
    exitForLaunchError(error);
    throw error;
  }
  process.stdout.write(`Archived ${PHONE_SCHEME} ${build}, unsigned\n`);
}

export type { PhoneArchive };
export { archiveFailureOf, archivePhone, inTreeAt, phoneArchiveCommand };
