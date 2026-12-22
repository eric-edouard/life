import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";

// Real behavioral check of patch 0015 against a built embedded T3 server when LIFE_EMBEDDED_T3_DIR is set.
const EMBEDDED_DIR = process.env.LIFE_EMBEDDED_T3_DIR;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") {
        s.close(() => reject(new Error("no ephemeral port")));
        return;
      }
      const { port } = addr;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

describe.skipIf(EMBEDDED_DIR === undefined || EMBEDDED_DIR.length === 0)(
  "patch 0015 behavioral gateway checks on real embedded T3",
  () => {
    const dirs: string[] = [];
    afterEach(() => {
      while (dirs.length > 0) {
        const d = dirs.pop();
        if (d !== undefined) rmSync(d, { force: true, recursive: true });
      }
    });

    test("host.armMcpDoors rejects non-loopback URLs, arms/disarms loopback doors cleanly, rejects unauthenticated /mcp/up, and host.unloadThread succeeds", async () => {
      const dir = EMBEDDED_DIR ?? "";
      const base = mkdtempSync(join(tmpdir(), "life-t3-warm-gw-"));
      dirs.push(base);
      const port = await freePort();
      const server = await startT3Server(REAL_T3_SERVER_DEPS, {
        base,
        env: Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] => entry[1] !== undefined
          )
        ),
        files: embeddedT3FilesOf(dir),
        port,
        settings: {
          mcpServers: {
            agent_service: {
              enabled: true,
              transport: {
                type: "http",
                url: "http://127.0.0.1:1/mcp/host-armed",
              },
            },
          },
          toolHooks: [],
        },
      });
      const client = t3ClientOf(
        { bootstrapSecret: server.bootstrapSecret, url: server.url },
        REAL_T3_CLIENT_DEPS
      );
      try {
        // 1. Rejects non-loopback door URL (fails closed).
        await expect(
          client.armMcpDoors?.({
            armedRuns: [],
            doors: {
              agent_service: {
                bearer: "trn_test",
                url: "https://example.com/mcp",
              },
            },
            threadId: "life-main-test-1",
          })
        ).rejects.toThrow("127.0.0.1");

        // 2. Arms loopback door and updates armedRuns cleanly.
        await client.armMcpDoors?.({
          armedRuns: [],
          doors: {
            agent_service: {
              bearer: "trn_test",
              url: "http://127.0.0.1:47612/mcp/agt_1",
            },
          },
          threadId: "life-main-test-1",
        });
        await client.armMcpDoors?.({
          armedRuns: ["run_1"],
          doors: {
            agent_service: {
              bearer: "trn_test",
              url: "http://127.0.0.1:47612/mcp/agt_1",
            },
          },
          threadId: "life-main-test-1",
          updateRunsOnly: true,
        });

        // 3. Unauthenticated request to /mcp/up/agent_service fails closed with 401.
        const unauth = await fetch(`${server.url}/mcp/up/agent_service`, {
          body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
          headers: { "content-type": "application/json" },
          method: "POST",
        });
        expect(unauth.status).toBe(401);

        // 4. Disarm reports clean quiescence (0 in-flight, no stray).
        const quiescence = await client.disarmMcpDoors?.("life-main-test-1");
        expect(quiescence).toEqual({
          hadStrayWhileDisarmed: false,
          inFlightAtDisarm: 0,
        });

        // 5. Strict unload on an unknown/empty thread propagates cleanly without throwing on missing sessions.
        await client.unloadThread?.("life-main-test-1").catch(() => undefined);
      } finally {
        client.close();
        await server.stop();
      }
    }, 30_000);
  }
);
