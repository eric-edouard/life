import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { sha256Of } from "@life/server/src/core/hash";
import { z } from "zod";
import { Hex64 } from "../shared/index";

const Cache = z.record(
  z.string(),
  z.object({
    mtime: z.number(),
    sha256: Hex64,
    size: z.number(),
  })
);
/** Rebuildable hashes, keyed by source-relative names, never by the daily staging folder. */
export async function exportHashes(path?: string) {
  const parsed = Cache.safeParse(
    path
      ? await readFile(path, "utf8")
          .then(JSON.parse)
          .catch(() => null)
      : null
  );
  const before = parsed.success ? parsed.data : {};
  const kept: z.infer<typeof Cache> = {};
  return {
    async commit() {
      if (!path) {
        return;
      }
      const part = `${path}.${randomUUID()}.part`;
      try {
        await writeFile(part, `${JSON.stringify(kept)}\n`);
        await rename(part, path);
      } finally {
        await rm(part, { force: true });
      }
    },
    async hash(file: string, key: string, source?: string) {
      const stat = await lstat(source ?? file);
      const old = source ? before[key] : undefined;
      const sha256 =
        old && old.size === stat.size && old.mtime === stat.mtimeMs
          ? old.sha256
          : await sha256Of(file);
      if (source) {
        kept[key] = { mtime: stat.mtimeMs, sha256, size: stat.size };
      }
      return { sha256, size: stat.size };
    },
  };
}
