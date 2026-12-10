import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { join } from "node:path";

/** Bun walks an entry point's ancestors at startup. The Mac's shared temp directory can have a million entries. */
export function testWorkspace() {
  const root = join(import.meta.dir, "../../derived");
  mkdirSync(root, { recursive: true });
  return mkdtempDisposableSync(join(root, ".test-"));
}
