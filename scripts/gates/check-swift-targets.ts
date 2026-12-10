// The gate's Swift target selection, shared by coverage and the pre-queue lane decision.
import { readFileSync } from "node:fs";
import { isPhoneFile, isSwiftFile, isSwiftWire } from "./check-scope";

export const SWIFT_SERIAL = [
  "swift test",
  "swift test mac",
  "swift build life",
  "swift test life",
  "xcodebuild",
] as const;

export function readSwiftTestReads() {
  return Array.from(
    new Bun.Glob(
      "apps/voice/apps/ios/{Kit,LifeWire}/Tests/**/*.swift"
    ).scanSync()
  )
    .flatMap((f) => [
      ...readFileSync(f, "utf8").matchAll(
        /"([\w.-]+\/[\w./-]+\.(?:ts|json))"/g
      ),
    ])
    .map((m) => m[1] as string);
}

export function swiftTargetsOf(testReads: string[]) {
  const contract = (f: string) => testReads.some((r) => f.endsWith(`/${r}`));
  const allSwift = (f: string) => isSwiftWire(f) || contract(f);
  const ios = (f: string) => allSwift(f) || isPhoneFile(f);
  const mac = (f: string) =>
    allSwift(f) || f.startsWith("apps/voice/apps/mac-quiet/");
  const life = (f: string) => allSwift(f) || f.startsWith("apps/mac/");
  const targets: Record<
    (typeof SWIFT_SERIAL)[number],
    (file: string) => boolean
  > = {
    "swift build life": life,
    "swift test": ios,
    "swift test life": life,
    "swift test mac": mac,
    xcodebuild: ios,
  };
  return { isSwiftRead: (f: string) => isSwiftFile(f) || contract(f), targets };
}
