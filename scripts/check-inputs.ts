// Selection and cached inputs share the gate's predicates: never a second path-to-step table.
import { readFileSync } from "node:fs";
import { isPhoneFile, isSwiftFile, isSwiftWire } from "./check-scope";

export const MATTER_EVAL_READS =
  /^(apps\/server\/src\/memory\/matters\/matter-(observer|filter)\.ts|prompts\/memory-matter-)/;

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
    "attention eval": (f: string) =>
      MATTER_EVAL_READS.test(f) ||
      f.startsWith("scripts/matter-fixtures/") ||
      f === "apps/server/src/memory/matters/matter-eval.ts" ||
      f === "scripts/eval-matters.ts",
    "debug previews": isPhoneFile,
    isSwiftRead: (f: string) => isSwiftFile(f) || contract(f),
    "swift build life": life,
    "swift format": isSwiftFile,
    "swift test": ios,
    "swift test life": life,
    "swift test mac": mac,
    xcodebuild: ios,
  };
}
