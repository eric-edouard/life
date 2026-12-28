import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";

import { clearParkedState, writeParkedState } from "./backups/move-lease";
import { runCli } from "./cli";
import { buildAgentServiceCommand } from "./commands/agent-service-command";
import { nonHostRole } from "./host-role";
import { serve } from "./http/server";
import { writeSatelliteConfig } from "./watcher/satellite-store";

const dirs: string[] = [];

function mkDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "life-host-role-"));
  dirs.push(dir);
  return dir;
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

function writeSampleParked(machineDir: string): void {
  writeParkedState(
    {
      hostId: "sample-host-id",
      lifeSnapshotId: "snap-1",
      parkedAt: "2026-12-28T10:00:00.000Z",
      repository: "/tmp/sample-backup/restic",
      version: 1,
    },
    machineDir
  );
}

function writeSampleHelper(machineDir: string): void {
  writeSatelliteConfig(
    {
      collectors: { photos: true, screenWords: true },
      hostName: "Sample Host",
      origin: "https://sample-host.example.test",
      paused: false,
    },
    join(machineDir, "satellite")
  );
}

describe("nonHostRole & server-side host service guards", () => {
  test("detects helper and parked markers and leaves Windows hosts unaffected", () => {
    const dir = mkDir();
    expect(nonHostRole(dir, true)).toBeUndefined();

    writeSampleParked(dir);
    expect(nonHostRole(dir, true)).toBe("parked");
    expect(nonHostRole(dir, false)).toBeUndefined();

    writeSampleHelper(dir);
    expect(nonHostRole(dir, true)).toBe("helper");
    expect(nonHostRole(dir, false)).toBeUndefined();

    clearParkedState(dir);
    expect(nonHostRole(dir, true)).toBe("helper");
  });

  test("gateway serve() refuses parked and helper Macs with zero listener, Mac link, web address, or OAuth answer, and starts normally for a host", async () => {
    const machineDir = mkDir();
    const stateDir = mkDir();
    const publicPort = await pickFreePort();
    const localPort = await pickFreePort();
    let macLinkStarts = 0;
    let webAddressStarts = 0;

    // 1. Parked Mac: serve() exits before binding any port, starting Mac link/web address, or answering OAuth.
    writeSampleParked(machineDir);
    const parkedServed = serve({
      buildFullRoutes: () => new Hono().get("/mcp", () => new Response("ok")),
      enforceMacHostRole: true,
      localPort,
      machineDir,
      minimalOptions: {
        origin: `http://127.0.0.1:${publicPort}`,
      },
      publicPort,
      retryPromotionMs: 0,
      startBackground: true,
      startMacLink: () => {
        macLinkStarts += 1;
      },
      startWebAddress: () => {
        webAddressStarts += 1;
      },
      stateDir,
    });
    expect(parkedServed).toBeUndefined();
    expect(macLinkStarts).toBe(0);
    expect(webAddressStarts).toBe(0);
    await expect(
      fetch(
        `http://127.0.0.1:${publicPort}/.well-known/oauth-authorization-server`
      )
    ).rejects.toThrow();
    await expect(
      fetch(`http://127.0.0.1:${publicPort}/auth/oauth2/token`, {
        body: "grant_type=refresh_token&refresh_token=made-up",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        method: "POST",
      })
    ).rejects.toThrow();

    // 2. Helper Mac (both satellite/config.json and move-parked.json): same refusal.
    writeSampleHelper(machineDir);
    const helperServed = serve({
      buildFullRoutes: () => new Hono().get("/mcp", () => new Response("ok")),
      enforceMacHostRole: true,
      localPort,
      machineDir,
      minimalOptions: {
        origin: `http://127.0.0.1:${publicPort}`,
      },
      publicPort,
      retryPromotionMs: 0,
      startBackground: true,
      startMacLink: () => {
        macLinkStarts += 1;
      },
      startWebAddress: () => {
        webAddressStarts += 1;
      },
      stateDir,
    });
    expect(helperServed).toBeUndefined();
    expect(macLinkStarts).toBe(0);
    expect(webAddressStarts).toBe(0);

    // 3. Normal host (fresh machineDir, or after unparking): binds listener, starts Mac link & web address, and answers OAuth.
    const hostMachineDir = mkDir();
    const holdPromotion = new Promise<void>(() => {
      // Intentionally unsettled so the test inspects the minimal gateway before promotion.
    });
    const hostServed = serve({
      beforePromote: () => holdPromotion,
      buildFullRoutes: () => new Hono().get("/mcp", () => new Response("ok")),
      enforceMacHostRole: true,
      localPort,
      machineDir: hostMachineDir,
      minimalOptions: {
        origin: `http://127.0.0.1:${publicPort}`,
      },
      pairingDirectory: undefined,
      publicPort,
      retryPromotionMs: 0,
      startBackground: true,
      startMacLink: () => {
        macLinkStarts += 1;
      },
      startWebAddress: () => {
        webAddressStarts += 1;
      },
      stateDir,
    });
    expect(hostServed).toBeDefined();
    expect(hostServed?.publicPort).toBe(publicPort);
    expect(macLinkStarts).toBe(1);
    expect(webAddressStarts).toBe(1);
    try {
      const meta = await fetch(
        `http://127.0.0.1:${publicPort}/.well-known/oauth-authorization-server`
      );
      expect(meta.status).toBe(200);
      const tokenRes = await fetch(
        `http://127.0.0.1:${publicPort}/auth/oauth2/token`,
        {
          body: "grant_type=refresh_token&refresh_token=made-up",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          method: "POST",
        }
      );
      expect(tokenRes.status).toBe(400);
      expect(await tokenRes.json()).toMatchObject({ error: "invalid_grant" });
    } finally {
      hostServed?.stop();
    }
  });

  test("CLI preAction refuses gateway, agent-service, chat-sync, archive, and watch on parked and helper Macs while allowing non-daemon subcommands", async () => {
    const machineDir = mkDir();
    writeSampleParked(machineDir);

    let agentRan = 0;
    let migrateRan = 0;
    const extra = [
      (slot: { code: number }) =>
        buildAgentServiceCommand(slot, {
          migrate: () => {
            migrateRan += 1;
            return 0;
          },
          providers: () => Promise.resolve(0),
          reportLine: () => 0,
          run: () => {
            agentRan += 1;
            return Promise.resolve(0);
          },
          t3Pair: () => Promise.resolve(0),
        }),
    ];

    for (const args of [
      ["gateway"],
      ["agent-service"],
      ["agent-service", "run"],
      ["chat-sync"],
      ["chat-sync", "run"],
      ["archive"],
      ["archive", "run"],
      ["watch"],
      ["watch", "run"],
    ]) {
      const code = await runCli(args, extra, machineDir);
      expect(code).toBe(2);
    }
    expect(agentRan).toBe(0);

    // Non-daemon subcommands (e.g. staged migration during restore) remain allowed.
    expect(await runCli(["agent-service", "migrate"], extra, machineDir)).toBe(
      0
    );
    expect(migrateRan).toBe(1);

    // Same refusals when helper config is present.
    clearParkedState(machineDir);
    writeSampleHelper(machineDir);
    for (const args of [["gateway"], ["agent-service"], ["watch"]]) {
      expect(await runCli(args, extra, machineDir)).toBe(2);
    }
    expect(agentRan).toBe(0);
  });
});
