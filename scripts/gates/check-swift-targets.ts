// The gate's Swift target selection, shared by coverage and the pre-queue lane decision.
import { git } from "@life/server/src/core/git";

import { isPhoneFile, isSwiftFile, isSwiftWire } from "./check-scope";

const SERVER_PREFIX = /^(?:apps\/)?server\/src\//u;

export const SWIFT_SERIAL = [
  "swift test",
  "swift test mac",
  "swift test life",
  "xcodebuild",
] as const;

/** Server source references in the Swift tests of this tree, relative to apps/server/src. */
export const readSwiftTestReads = (cwd = ".", rev?: string): string[] => {
  const matches = git(cwd, [
    "grep",
    "-hoE",
    '"[[:alnum:]_./-]+\\.(ts|json)"',
    ...(rev === undefined ? [] : [rev]),
    "--",
    "apps/*/Tests/*.swift",
  ]);
  if (matches.exitCode === 1) {
    return [];
  }
  if (matches.exitCode !== 0) {
    throw new Error("Cannot determine Swift contract test inputs");
  }
  return matches.stdout
    .toString()
    .trim()
    .split("\n")
    .map((literal) => literal.slice(1, -1).replace(SERVER_PREFIX, ""));
};

export const swiftTargetsOf = (): {
  isSwiftRead: (f: string) => boolean;
  targets: Record<
    "swift test" | "swift test mac" | "swift test life" | "xcodebuild",
    (file: string) => boolean
  >;
} => {
  const isSharedSwift = (f: string): boolean =>
    isSwiftWire(f) || f.startsWith("apps/ios/LifeWire/");
  const isIos = (f: string): boolean => isSharedSwift(f) || isPhoneFile(f);
  const isMac = (f: string): boolean =>
    isSharedSwift(f) || (isSwiftFile(f) && f.startsWith("apps/voice-quiet/"));
  const isLife = (f: string): boolean =>
    isSharedSwift(f) || f.startsWith("apps/mac/");
  const targets: Record<
    (typeof SWIFT_SERIAL)[number],
    (file: string) => boolean
  > = {
    "swift test": isIos,
    "swift test life": isLife,
    "swift test mac": isMac,
    xcodebuild: isIos,
  };
  return {
    isSwiftRead: (f: string): boolean => isSwiftFile(f),
    targets,
  };
};
