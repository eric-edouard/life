// Exact input passes, independent of whole-tree passes. Live-data steps must never use this store.
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { withSyncLock } from "@life/server/src/core/lock";
import { gitOut } from "@life/server/src/core/proc";

const RUNNER = /^scripts\/(?:check|run-step|heavy-lane)/;
const CONFIG = /^(?:bun.lock|package.json|bunfig.toml)$/;

/** The same enumerator feeds the digest and its predicate-coverage regression. */
export function readStepFiles(cwd: string, matches: (file: string) => boolean) {
  const files = gitOut(cwd, ["ls-files", "-co", "--exclude-standard", "-z"])
    .split("\0")
    .filter(Boolean);
  return [...new Set(files)]
    .sort()
    .filter((file) => matches(file) || RUNNER.test(file) || CONFIG.test(file));
}

export function readStepKey(
  cwd: string,
  command: string[],
  matches = (_f: string) => true,
  extra = ""
) {
  const hash = createHash("sha256").update(
    JSON.stringify([command, process.platform, Bun.version, extra])
  );
  for (const file of readStepFiles(cwd, matches)) {
    const path = join(cwd, file);
    hash.update(JSON.stringify([file, existsSync(path)]));
    if (existsSync(path)) {
      const stat = lstatSync(path);
      hash.update(String(stat.mode));
      hash.update(
        stat.isSymbolicLink() ? readlinkSync(path) : readFileSync(path)
      );
    }
  }
  return hash.digest("hex");
}

export function stepPassesAt(cwd: string) {
  const file = join(
    gitOut(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    "life-check-steps"
  );
  const read = () =>
    existsSync(file)
      ? readFileSync(file, "utf8").split("\n").filter(Boolean)
      : [];
  return {
    has: (key: string) => read().includes(key),
    record: (key: string) =>
      withSyncLock(`${file}.lock`, () => {
        writeFileSync(
          file,
          `${[...read().filter((line) => line !== key), key]
            .slice(-200)
            .join("\n")}\n`
        );
      }),
  };
}
