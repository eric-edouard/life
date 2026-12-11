import { isSwiftWire } from "./check-scope";

const PERIPHERY_INPUT =
  /^\.periphery\.yml$|^scripts\/gates\/(?:swift-periphery|periphery-baseline)/u;
const AST_INPUT =
  /^sgconfig\.yml$|^rules\/swift|^scripts\/gates\/swift-(?:ast|baseline)/u;
const LINT_INPUT =
  /^\.swiftlint\.yml$|^scripts\/gates\/swift(?:-lint|lint-baseline|-baseline)/u;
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
    const packages = peripheryPackagesOf(
      isFull || hasInput(PERIPHERY_INPUT) ? null : files
    );
    if (packages.length > 0) {
      steps.periphery = [
        "bun",
        "scripts/gates/swift-periphery.ts",
        ...packages,
      ];
    }
  }
  return steps;
};

export const SWIFT_PACKAGES = [
  ["apps/ios/LifeWire", "life-wire"],
  ["apps/ios/Kit", "kit"],
  ["apps/mac", "life-mac"],
  ["apps/voice-quiet", "voice-quiet"],
] as const;

/** LifeWire is shared by all three clients; other package internals have no downstream Swift packages. */
export const peripheryPackagesOf = (
  files: string[] | null
): ("life-wire" | "kit" | "voice-quiet" | "life-mac")[] =>
  SWIFT_PACKAGES.filter(
    ([root]:
      | readonly ["apps/ios/LifeWire", "life-wire"]
      | readonly ["apps/ios/Kit", "kit"]
      | readonly ["apps/mac", "life-mac"]
      | readonly ["apps/voice-quiet", "voice-quiet"]): boolean =>
      files === null ||
      files.some(
        (file: string): boolean =>
          isSwiftWire(file) ||
          file.startsWith("apps/ios/LifeWire/") ||
          file.startsWith(`${root}/`)
      )
  ).map(
    ([, name]:
      | readonly ["apps/ios/LifeWire", "life-wire"]
      | readonly ["apps/ios/Kit", "kit"]
      | readonly ["apps/mac", "life-mac"]
      | readonly ["apps/voice-quiet", "voice-quiet"]):
      | "life-wire"
      | "kit"
      | "voice-quiet"
      | "life-mac" => name
  );

/**
 * SwiftPM's SwiftBuild backend manages its own SDKStatCaches; passing manual `-Xswiftc -cache-compile-job` /
 * `-cas-path` fails with missing `SDKStatCaches.noindex/*.sdkstatcache`. Keep SwiftPM cache flags empty.
 */
export const swiftCacheArgs = (): string[] => [];
