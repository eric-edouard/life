// On demand (`bun run check:swiftlint-analyze`): SwiftLint's analyzer rules need the compiler's own commands, so each
// package is built from nothing first; minutes, too slow for the gate.
import { rm, writeFile } from "node:fs/promises";
import { execSyncResult } from "../shared/script-cli";
import { SWIFT_PACKAGES } from "./swift-check-steps";

const RULES = ["capture_variable", "typesafe_array_init", "unused_import"];

let hasFindings = false;
for (const [dir, name] of SWIFT_PACKAGES) {
  const scratch = `.build/analyze-${name}`;
  // biome-ignore lint/performance/noAwaitInLoops: one package build at a time
  await rm(scratch, { force: true, recursive: true });
  const build = execSyncResult([
    "swift",
    "build",
    "--build-tests",
    "--verbose",
    "--package-path",
    dir,
    "--scratch-path",
    scratch,
  ]);
  const log = `${scratch}.log`;
  await writeFile(log, `${build.stdout}\n${build.stderr}`);
  if (build.code !== 0) {
    throw new Error(`${dir} failed to build: see ${log}`);
  }
  const lint = execSyncResult([
    "swiftlint",
    "analyze",
    "--strict",
    "--compiler-log-path",
    log,
    ...RULES.flatMap((rule) => ["--only-rule", rule]),
    dir,
  ]);
  process.stdout.write(`${dir}\n${lint.stdout}${lint.stderr}`);
  hasFindings ||= lint.code !== 0;
}
process.exitCode = hasFindings ? 1 : 0;
