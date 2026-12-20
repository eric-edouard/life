import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { rollbackShape } from "../packaging/rollback-shape";
import { execSyncResult } from "../shared/script-cli";
import { isSignedBy, sparklePublicKey } from "./sparkle-signature";

// Publish runs on Ubuntu without bun install. Python's standard library reads
// XML and ZIP, then we verify the exact enclosure with the app's public key.
export async function checkRollbackShape(
  dist: string,
  version: string,
  repo: string,
  windows: string,
  key = sparklePublicKey,
  mac = "success"
) {
  const result = execSyncResult([
    "python3",
    join(import.meta.dir, "check-rollback-shape.py"),
    dist,
    version,
    rollbackShape(),
    repo,
    windows,
    mac,
  ]);
  if (result.code !== 0) {
    throw new Error(result.stderr);
  }
  if (mac === "skipped") return;
  const zip = await readFile(join(dist, `Life-${version}.zip`));
  if (!(await isSignedBy(zip, result.stdout.trim(), key))) {
    throw new Error("Mac ZIP fails Sparkle signature verification");
  }
}

if (import.meta.main) {
  const { LIFE_VERSION, GITHUB_REPOSITORY, WINDOWS_RESULT, MAC_RESULT } =
    process.env;
  if (
    LIFE_VERSION === undefined ||
    LIFE_VERSION === "" ||
    GITHUB_REPOSITORY === undefined ||
    GITHUB_REPOSITORY === "" ||
    WINDOWS_RESULT === undefined ||
    WINDOWS_RESULT === "" ||
    MAC_RESULT === undefined ||
    MAC_RESULT === ""
  ) {
    throw new Error("Missing release context");
  }
  await checkRollbackShape(
    "dist",
    LIFE_VERSION,
    GITHUB_REPOSITORY,
    WINDOWS_RESULT,
    sparklePublicKey,
    MAC_RESULT
  );
}
