import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { rollbackShape } from "../packaging/rollback-shape";
import { isSignedBy, sparklePublicKey } from "./sparkle-signature";

// Publish runs on Ubuntu without bun install. Python's standard library reads
// XML and ZIP, then we verify the exact enclosure with the app's public key.
export async function checkRollbackShape(
  dist: string,
  version: string,
  repo: string,
  windows: string,
  key = sparklePublicKey
) {
  const result = Bun.spawnSync([
    "python3",
    join(import.meta.dir, "check-rollback-shape.py"),
    dist,
    version,
    rollbackShape(),
    repo,
    windows,
  ]);
  if (!result.success) {
    throw new Error(result.stderr.toString());
  }
  const zip = await readFile(join(dist, `Life-${version}.zip`));
  if (!(await isSignedBy(zip, result.stdout.toString().trim(), key))) {
    throw new Error("Mac ZIP fails Sparkle signature verification");
  }
}

if (import.meta.main) {
  const { LIFE_VERSION, GITHUB_REPOSITORY, WINDOWS_RESULT } = process.env;
  if (!(LIFE_VERSION && GITHUB_REPOSITORY && WINDOWS_RESULT)) {
    throw new Error("Missing release context");
  }
  await checkRollbackShape(
    "dist",
    LIFE_VERSION,
    GITHUB_REPOSITORY,
    WINDOWS_RESULT
  );
}
