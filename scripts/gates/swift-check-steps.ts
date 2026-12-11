import { resolve } from "node:path";

const PERIPHERY_INPUT =
  /^\.periphery\.yml$|^scripts\/gates\/(?:swift-periphery|periphery-baseline)/u;
const AST_INPUT =
  /^sgconfig\.yml$|^rules\/swift|^scripts\/gates\/swift-(?:ast|baseline)/u;
const LINT_INPUT =
  /^\.swiftlint\.yml$|^scripts\/gates\/swift(?:-lint|-ceilings|lint-baseline|-baseline)/u;
// Swift-only work pays for Swift gates; TypeScript pushes keep the fast path.
export const swiftGateStepsOf = (
  files: string[] | null,
  isFull: boolean,
  platform: NodeJS.Platform = process.platform
): Record<string, string[]> => {
  if (platform !== "darwin") {
    return {};
  }
  const hasSwift =
    isFull ||
    files === null ||
    files.some((file: string): boolean => file.endsWith(".swift"));
  const hasInput = (pattern: RegExp): boolean =>
    files?.some((file: string): boolean => pattern.test(file)) ?? false;
  const steps: Record<string, string[]> = {};
  if (hasSwift || hasInput(LINT_INPUT)) {
    steps.swiftlint = ["bun", "scripts/gates/swift-lint.ts"];
  }
  if (hasSwift || hasInput(AST_INPUT)) {
    steps["swift ast"] = ["bun", "scripts/gates/swift-ast.ts"];
    steps["swift ast fixtures"] = ["ast-grep", "test"];
  }
  if (hasSwift || hasInput(PERIPHERY_INPUT)) {
    steps.periphery = ["bun", "scripts/gates/swift-periphery.ts"];
  }
  return steps;
};

export const SWIFT_PACKAGES = [
  ["apps/ios/LifeWire", "life-wire"],
  ["apps/ios/Kit", "kit"],
  ["apps/mac", "life-mac"],
  ["apps/voice-quiet", "voice-quiet"],
] as const;

/** The phone's one build: the check's `xcodebuild` step, and the index Periphery reads (the E2E target too). */
export const phoneBuildCommand = (): string[] => [
  "sh",
  "-c",
  `cd '${resolve("apps/ios")}' && xcodegen generate --quiet && xcodebuild -project Life.xcodeproj -scheme Life -destination 'generic/platform=iOS Simulator' -derivedDataPath '${resolve(".build/DerivedData")}' -jobs 8 -skipPackagePluginValidation -quiet build-for-testing CODE_SIGNING_ALLOWED=NO ARCHS=arm64 ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=YES`,
];

/**
 * SwiftPM's SwiftBuild backend manages its own SDKStatCaches; passing manual `-Xswiftc -cache-compile-job` /
 * `-cas-path` fails with missing `SDKStatCaches.noindex/*.sdkstatcache`. Keep SwiftPM cache flags empty.
 */
export const swiftCacheArgs = (): string[] => [];
