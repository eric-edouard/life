// The gate's Swift target selection, shared by coverage and the pre-queue lane decision.
import { readFile } from "node:fs/promises";
import { isPhoneFile, isSwiftFile, isSwiftWire } from "./check-scope";

const JSON_PATTERN = /"(?<capture1>[\w.-]+\/[\w./-]+\.(?:ts|json))"/gu;

export const SWIFT_SERIAL = [
  "swift test",
  "swift test mac",
  "swift test life",
  "xcodebuild",
] as const;

export const readSwiftTestReads = async (): Promise<string[]> => {
  const files = await Array.fromAsync(
    new Bun.Glob("apps/ios/{Kit,LifeWire}/Tests/**/*.swift").scan()
  );
  const sources = await Promise.all(
    files.map((file: string): Promise<string> => readFile(file, "utf8"))
  );
  return sources
    .flatMap((source: string): RegExpExecArray[] => [
      ...source.matchAll(JSON_PATTERN),
    ])
    .map((match: RegExpExecArray): string => match[1] ?? "");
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
    isSharedSwift(f) || f.startsWith("apps/voice-quiet/");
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
