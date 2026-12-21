import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";

import { exportHashes } from "./export-hashes";

test("resumed backup hashes only changed files and always rehashes its archive", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voice-hashes-"));
  const file = join(dir, "audio.ogg");
  const archive = join(dir, "archive.sqlite");
  const cache = join(dir, "cache.json");
  const hashed = spyOn(await import("@life/server/src/core/hash"), "sha256Of");
  try {
    await writeFile(file, "old");
    await writeFile(archive, "db");
    const first = await exportHashes(cache);
    expect((await first.hash(file, "audio.ogg", file)).sha256).toBe(
      sha256Hex("old")
    );
    await first.commit();
    hashed.mockClear();
    const resumed = await exportHashes(cache);
    await resumed.hash(file, "audio.ogg", file);
    expect(hashed).toHaveBeenCalledTimes(0);
    await resumed.hash(archive, "archive.sqlite");
    expect(hashed).toHaveBeenCalledTimes(1);
    await writeFile(file, "a new length");
    expect((await resumed.hash(file, "audio.ogg", file)).sha256).toBe(
      sha256Hex("a new length")
    );
    expect(hashed).toHaveBeenCalledTimes(2);
    await resumed.commit();
  } finally {
    hashed.mockRestore();
    await rm(dir, { force: true, recursive: true });
  }
});
