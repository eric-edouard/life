// The gate's Swift target selection, shared by coverage and the pre-queue lane decision.
import { readFileSync } from "node:fs";
import { isPhoneFile, isSwiftFile, isSwiftWire } from "./check-scope";

export function readSwiftTestReads() {
  return Array.from(
    new Bun.Glob("apps/voice/apps/ios/Kit/Tests/**/*.swift").scanSync()
  )
    .flatMap((f) => [
      ...readFileSync(f, "utf8").matchAll(
        /"([\w.-]+\/[\w./-]+\.(?:ts|json))"/g
      ),
    ])
    .map((m) => m[1] as string);
}

export function checkInputsOf(testReads: string[]) {
  const contract = (f: string) => testReads.some((r) => f.endsWith(`/${r}`));
  const allSwift = (f: string) => isSwiftWire(f) || contract(f);
  const ios = (f: string) => allSwift(f) || isPhoneFile(f);
  const mac = (f: string) =>
    allSwift(f) || f.startsWith("apps/voice/apps/mac-quiet/");
  const life = (f: string) => allSwift(f) || f.startsWith("apps/mac/");
  return {
    isSwiftRead: (f: string) => isSwiftFile(f) || contract(f),
    "swift build life": life,
    "swift test": ios,
    "swift test life": life,
    "swift test mac": mac,
    xcodebuild: ios,
  };
}
