// On demand (`bun run check:swiftlint-analyze`): SwiftLint's analyzer rules need the compiler's own commands, so each
// package is built from nothing first; minutes, too slow for the gate.
import { rm, writeFile } from "node:fs/promises";

import { execSyncResult } from "../shared/script-cli";
import { SWIFT_PACKAGES } from "./swift-check-steps";

const RULES = ["capture_variable", "typesafe_array_init", "unused_import"];

// A package built from nothing, with every compiler command written to the returned log.
const compilerLogOf = async (dir: string, name: string): Promise<string> => {
  const scratch = `.build/analyze-${name}`;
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
  return log;
};

// One package at a time: each is a whole build. Returns whether any has findings.
const hasFindings = async ([first, ...rest]: (readonly [
  string,
  string,
])[]): Promise<boolean> => {
  if (!first) {
    return false;
  }
  const [dir, name] = first;
  const log = await compilerLogOf(dir, name);
  const lint = execSyncResult([
    "swiftlint",
    "analyze",
    "--strict",
    "--compiler-log-path",
    log,
    ...RULES.flatMap((rule: string): string[] => ["--only-rule", rule]),
    dir,
  ]);
  process.stdout.write(`${dir}\n${lint.stdout}${lint.stderr}`);
  const hasRest = await hasFindings(rest);
  return hasRest || lint.code !== 0;
};

process.exitCode = (await hasFindings([...SWIFT_PACKAGES])) ? 1 : 0;
