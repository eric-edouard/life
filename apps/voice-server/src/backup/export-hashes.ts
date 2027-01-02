import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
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
const isGone = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

// The file to stat for `file`'s hash: its source, or the copy itself when the source is gone since
// it was copied (a fragment its block replaced meanwhile); with no source nothing is cached, as the
// next export won't find it either.
const statOf = async (
  file: string,
  source: string | undefined
): Promise<{ source: string | undefined; stat: Stats }> => {
  const stat = await lstat(source ?? file).catch((error: unknown) =>
    source !== undefined && isGone(error)
      ? undefined
      : Promise.reject(
          error instanceof Error ? error : new Error(String(error))
        )
  );
  return stat === undefined
    ? { source: undefined, stat: await lstat(file) }
    : { source, stat };
};

/** Rebuildable hashes, keyed by source-relative names, never by the daily staging folder. */
export async function exportHashes(path?: string) {
  const parsed = Cache.safeParse(
    path !== undefined && path !== ""
      ? await readFile(path, "utf8")
          .then(JSON.parse)
          .catch(() => null)
      : null
  );
  const before = parsed.success ? parsed.data : {};
  const kept: z.infer<typeof Cache> = {};
  return {
    async commit() {
      if (path === undefined || path === "") {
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
    async hash(file: string, key: string, given?: string) {
      const { source, stat } = await statOf(file, given);
      const hasSource = source !== undefined && source !== "";
      const cached = hasSource ? before[key] : undefined;
      const sha256 =
        cached && cached.size === stat.size && cached.mtime === stat.mtimeMs
          ? cached.sha256
          : await sha256Of(file);
      if (hasSource) {
        kept[key] = { mtime: stat.mtimeMs, sha256, size: stat.size };
      }
      return { sha256, size: stat.size };
    },
  };
}
