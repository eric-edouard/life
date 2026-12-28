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
  if (platform !== "darwin" && platform !== "linux") {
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
  if (platform === "darwin" && (hasSwift || hasInput(PERIPHERY_INPUT))) {
    steps.periphery = ["bun", "scripts/gates/swift-periphery.ts"];
  }
  return steps;
};

export const SWIFT_PACKAGES = [
  ["apps/ios/LifeWire", "life-wire"],
  ["apps/ios/LifeSettingsUI", "life-settings-ui"],
  ["apps/ios/Kit", "kit"],
  ["apps/mac", "life-mac"],
] as const;

/** One apple step. Keep the phone's index for Periphery and build Catalyst against the same locked packages. */
export const phoneBuildCommand = (): string[] => {
  const xcodegenCache = resolve(".build/xcodegen-cache");
  const sourcePackages = resolve(".build/SourcePackages");
  // Pin XcodeDefault so Xcode 27's per-VM random MetalToolchain cryptex mount path does not invalidate Ld/AppIntents
  // across warm CI caches (apps/ios has no .metal shaders).
  const project = `cd '${resolve("apps/ios")}' && ([ -f Life.xcodeproj/project.pbxproj ] || rm -f '${xcodegenCache}') && xcodegen generate --quiet --use-cache --cache-path '${xcodegenCache}'`;
  const build = (destination: string, action: string, index: string) =>
    `xcodebuild -project Life.xcodeproj -scheme Life -destination 'generic/platform=${destination}' -derivedDataPath '${resolve(".build/DerivedData")}' -clonedSourcePackagesDirPath '${sourcePackages}' -jobs 8 -skipPackagePluginValidation -skipPackageUpdates -onlyUsePackageVersionsFromResolvedFile -quiet ${action} CODE_SIGNING_ALLOWED=NO ARCHS=arm64 ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=${index} TOOLCHAINS=com.apple.dt.toolchain.XcodeDefault`;
  return [
    "sh",
    "-c",
    [
      project,
      build("iOS Simulator", "build-for-testing", "YES"),
      build("macOS,variant=Mac Catalyst", "build", "NO"),
    ].join(" && "),
  ];
};

/**
 * SwiftPM's SwiftBuild backend manages its own SDKStatCaches; passing manual `-Xswiftc -cache-compile-job` /
 * `-cas-path` fails with missing `SDKStatCaches.noindex/*.sdkstatcache`. Keep SwiftPM cache flags empty.
 */
export const swiftCacheArgs = (): string[] => [];
