import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { localKey } from "../connector/local-key";
import { serve } from "./server";

const OVER = 300 * 1024;

/** A body that says its length, and one sent in chunks that never does. */
const bodies = () => [
  new Uint8Array(OVER),
  new ReadableStream<Uint8Array>({
    start(to) {
      for (let i = 0; i < 3; i += 1) {
        to.enqueue(new Uint8Array(OVER / 3));
      }
      to.close();
    },
  }),
];

test("only Life's window's export goes past 256 KiB on the loopback port", async () => {
  const free = Bun.serve({ fetch: () => new Response(), port: 0 });
  const localPort = free.port ?? 0;
  await free.stop(true);
  const stateDir = mkdtempSync(join(tmpdir(), "life-local-limit-"));
  const served = serve({
    localPort,
    publicPort: 0,
    startBackground: false,
    stateDir,
  });
  const origin = `http://127.0.0.1:${localPort}`;
  const post = (path: string, body: BodyInit, key?: string) =>
    fetch(`${origin}${path}`, {
      body,
      headers: {
        origin,
        ...(key !== undefined && { authorization: `Bearer ${key}` }),
      },
      method: "POST",
    });
  try {
    // No key: the key refuses it, not its size.
    for (const body of bodies()) {
      expect((await post("/overview/export?source=x", body)).status).toBe(401);
    }
    // With it, the route's own answer (a source it refuses, so nothing runs).
    for (const body of bodies()) {
      const answer = await post("/overview/export?source=.", body, localKey());
      expect(await answer.text()).toBe("not a source");
    }
    for (const path of [
      "/paired-phones/made-up",
      "/status/settings",
      "/overview/press",
      "/overview/export/more",
      "/unknown",
    ]) {
      for (const body of bodies()) {
        expect((await post(path, body, localKey())).status, path).toBe(413);
      }
    }
  } finally {
    served?.stop();
    rmSync(stateDir, { force: true, recursive: true });
  }
});
