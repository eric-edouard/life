import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { buildNumber } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";

import { parseScriptArgs, timedStep } from "../shared/script-cli";

//   bun scripts/release/phone-archive.ts --out <folder>
// The one way the iPhone app becomes an archive. The Mac signs as it archives; GitHub's runner holds no certificate, so
// it archives unsigned and the Mac signs the result (phone-ci-archive.ts).

const IOS = join(import.meta.dir, "../../apps/ios");
const ARCHIVE_LIMIT = 1_800_000;
const PHONE_SCHEME = "Life";

interface PhoneArchive {
  archivePath: string;
  build: string;
  configuration: string;
  derived: string;
  isSigned: boolean;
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
  "COMPILER_INDEX_STORE_ENABLE=NO",
  ...(archive.configuration === "Debug"
    ? ["DEBUG_INFORMATION_FORMAT=dwarf"]
    : []),
  ...(archive.isSigned ? [] : ["CODE_SIGNING_ALLOWED=NO"]),
  "-quiet",
  "archive",
];

const archivePhone = async (archive: PhoneArchive): Promise<void> => {
  await timedStep("xcodegen", () =>
    execOk(["xcodegen", "generate", "--use-cache", "--quiet"], { cwd: IOS })
  );
  await mkdir(archive.derived, { recursive: true });
  await rm(archive.archivePath, { force: true, recursive: true });
  await timedStep(`archive (${PHONE_SCHEME}, ${archive.configuration})`, () =>
    execOk(phoneArchiveCommand(archive), { cwd: IOS, timeout: ARCHIVE_LIMIT })
  );
};

if (import.meta.main) {
  const { values } = parseScriptArgs(
    { options: { out: { type: "string" } } },
    process.argv.slice(2)
  );
  if (!values.out) {
    throw new Error("--out <folder> is required");
  }
  const build = buildNumber();
  await archivePhone({
    archivePath: join(values.out, `${PHONE_SCHEME}.xcarchive`),
    build,
    configuration: "Release",
    derived: join(values.out, "derived"),
    isSigned: false,
    packages: join(values.out, "packages"),
  });
  process.stdout.write(`Archived ${PHONE_SCHEME} ${build}, unsigned\n`);
}

export type { PhoneArchive };
export { archivePhone, phoneArchiveCommand };
