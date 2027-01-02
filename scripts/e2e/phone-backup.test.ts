import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Of } from "@life/server/src/core/hash";
import { publicPortRoutes } from "@life/server/src/host/http/server";
import { pairedAccessTokenOf } from "@life/server/src/test-data/connector/paired-token";

import { createApp } from "../../apps/voice-server/src/app";
import { services } from "../../apps/voice-server/src/services";
import { diskAudioStore } from "../../apps/voice-server/src/store/audio/audio-store";
import {
  OWNER_TOKEN,
  testConfig,
  testDb,
} from "../../apps/voice-server/test-support/testing";
import { backupFiles } from "../../packages/voice-db/src/schema";

test("source snapshots stream through the phone origin and restore beyond pack size", async () => {
  const env = testDb();
  const dir = await mkdtemp(join(tmpdir(), "phone-backup-"));
  const audio = diskAudioStore(dir);
  const app = createApp(
    services(testConfig("http://127.0.0.1:1"), env.db, { audio })
  );
  const original = audio.put;
  let staged = 0;
  audio.put = (key, bytes, sha) => {
    if (bytes instanceof Uint8Array) {
      throw new TypeError("buffered upload");
    }
    staged = bytes.size;
    return original(key, bytes, sha);
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });
  const origin = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: publicPortRoutes(
      server.url.origin,
      undefined,
      undefined,
      () => OWNER_TOKEN
    ).fetch,
  });
  const path = join(dir, "phone.sqlite");
  const db = new Database(path);
  try {
    const phone = await pairedAccessTokenOf(
      (path, init) => fetch(new URL(path, origin.url), init),
      "phone"
    );
    db.run("CREATE TABLE receipt (n INTEGER, payload BLOB)");
    for (const mib of [74.4, 120]) {
      db.run("DELETE FROM receipt");
      db.run(
        "INSERT OR REPLACE INTO receipt(rowid,n,payload) VALUES(1,?,zeroblob(?))",
        [Math.round(mib), Math.round(mib * 1024 * 1024)]
      );
      const sha = await sha256Of(path);
      const res = await fetch(
        new URL("/voice/backup/source-db/pendant-1", origin.url),
        {
          method: "PUT",
          body: Bun.file(path),
          headers: {
            Authorization: `Bearer ${phone}`,
            "X-Content-Sha256": sha,
          },
          signal: AbortSignal.timeout(30_000),
        }
      );
      await res.text();
      expect(res.status).toBe(200);
      expect(staged).toBe(Bun.file(path).size);
      const row = env.db.select().from(backupFiles).get();
      if (!row) {
        throw new Error("missing backup file row");
      }
      expect(row.sha256).toBe(sha);
      const restored = new Database(join(dir, row.key), { readonly: true });
      try {
        expect(restored.query("select n from receipt").get()).toEqual({
          n: Math.round(mib),
        });
      } finally {
        restored.close();
      }
    }
  } finally {
    db.close();
    await origin.stop(true);
    await server.stop(true);
    env.drop();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
