import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";

import { resumeMove } from "./backups/move";
import {
  clearParkedState,
  parkedStatePath,
  writeParkedState,
} from "./backups/move-lease";
import { runCli } from "./cli";
import { buildAgentServiceCommand } from "./commands/agent-service-command";
import { runSatelliteCli } from "./commands/satellite-command";
import { nonHostRole } from "./host-role";
import { serve } from "./http/server";
import {
  ensureValidAccessToken,
  satellitePaths,
  writeSatelliteConfig,
  writeSatelliteToken,
} from "./watcher/satellite-store";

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
  const satRoot = join(machineDir, "satellite");
  writeSatelliteConfig(
    {
      collectors: { photos: true, screenWords: true },
      hostName: "Sample Host",
      origin: "https://sample-host.example.test",
      paused: false,
    },
    satRoot
  );
  writeSatelliteToken(
    {
      accessToken: "sample-access",
      clientId: "sample-client",
      expiresAt: 0,
      origin: "https://sample-host.example.test",
      refreshToken: "sample-refresh",
      status: "ok",
    },
    satRoot
  );
}

describe("nonHostRole & server-side host service guards", () => {
  test("detects valid and damaged helper/parked markers and leaves Windows hosts unaffected", () => {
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

    // Damaged markers must still block hosting (never fall back to host).
    const damagedDir = mkDir();
    writeFileSync(parkedStatePath(damagedDir), "{not-valid-json");
    expect(nonHostRole(damagedDir, true)).toBe("parked");
    mkdirSync(join(damagedDir, "satellite"), { recursive: true });
    writeFileSync(satellitePaths(join(damagedDir, "satellite")).config, "{bad");
    expect(nonHostRole(damagedDir, true)).toBe("helper");
  });

  test("CLI refuses gateway and other host daemons on parked/helper Macs before binding any port, Mac link, or OAuth; normal host serves OAuth", async () => {
    const machineDir = mkDir();
    const stateDir = mkDir();
    const publicPort = await pickFreePort();
    const localPort = await pickFreePort();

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

    // 1. Parked Mac: real `runCli(["gateway"])` and all host daemons exit 2 immediately with no listener or OAuth.
    writeSampleParked(machineDir);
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
      expect(await runCli(args, extra, machineDir)).toBe(2);
    }
    expect(agentRan).toBe(0);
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

    // Non-daemon subcommands (e.g. staged migration during restore) remain allowed.
    expect(await runCli(["agent-service", "migrate"], extra, machineDir)).toBe(
      0
    );
    expect(migrateRan).toBe(1);

    // 2. Helper Mac: same refusal via real CLI.
    clearParkedState(machineDir);
    writeSampleHelper(machineDir);
    for (const args of [["gateway"], ["agent-service"], ["watch"]]) {
      expect(await runCli(args, extra, machineDir)).toBe(2);
    }
    expect(agentRan).toBe(0);

    // 3. Normal host: gateway binds listener and answers OAuth.
    const holdPromotion = new Promise<void>(() => {
      // Intentionally unsettled so we verify the minimal gateway OAuth surface.
    });
    const hostServed = serve({
      beforePromote: () => holdPromotion,
      buildFullRoutes: () => new Hono().get("/mcp", () => new Response("ok")),
      localPort,
      minimalOptions: {
        origin: `http://127.0.0.1:${publicPort}`,
      },
      pairingDirectory: undefined,
      publicPort,
      retryPromotionMs: 0,
      startBackground: false,
      stateDir,
    });
    expect(hostServed).toBeDefined();
    expect(hostServed?.publicPort).toBe(publicPort);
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

  test("real satellite unpair removes config.json and photo-sync-state so helper becomes parked or host again", async () => {
    // A. Helper with move-parked.json -> unpair -> parked -> resumeMove -> host.
    const parkedDir = mkDir();
    const parkedSat = join(parkedDir, "satellite");
    writeSampleParked(parkedDir);
    writeSampleHelper(parkedDir);
    const paths = satellitePaths(parkedSat);
    writeFileSync(paths.photoSyncDb, "sample-sync-db");
    expect(nonHostRole(parkedDir, true)).toBe("helper");

    expect(await runSatelliteCli(["unpair"], parkedSat)).toBe(0);
    expect(existsSync(paths.config)).toBe(false);
    expect(existsSync(paths.token)).toBe(false);
    expect(existsSync(paths.photoSyncDb)).toBe(false);
    expect(nonHostRole(parkedDir, true)).toBe("parked");

    // B. Helper without move-parked.json -> unpair -> host immediately.
    const hostDir = mkDir();
    const hostSat = join(hostDir, "satellite");
    writeSampleHelper(hostDir);
    expect(nonHostRole(hostDir, true)).toBe("helper");
    expect(await runSatelliteCli(["unpair"], hostSat)).toBe(0);
    expect(existsSync(satellitePaths(hostSat).config)).toBe(false);
    expect(nonHostRole(hostDir, true)).toBeUndefined();
  });

  test("confirmed client_revoked removes config.json and photo-sync-state while transient errors and reauth_required keep config.json", async () => {
    // Transient network error keeps config.json.
    const dir = mkDir();
    const sat = join(dir, "satellite");
    writeSampleHelper(dir);
    writeFileSync(satellitePaths(sat).photoSyncDb, "sample-sync-db");

    const transient = await ensureValidAccessToken({
      fetchFn: () => Promise.resolve(new Response("down", { status: 503 })),
      forceRefresh: true,
      root: sat,
    });
    expect(transient.state).toBe("transient");
    expect(existsSync(satellitePaths(sat).config)).toBe(true);

    // Non-revoked invalid_grant marks reauth_required and keeps config.json.
    const reauth = await ensureValidAccessToken({
      fetchFn: () =>
        Promise.resolve(
          Response.json({ error: "invalid_grant" }, { status: 400 })
        ),
      forceRefresh: true,
      root: sat,
    });
    expect(reauth.state).toBe("reauth_required");
    expect(existsSync(satellitePaths(sat).config)).toBe(true);

    // Confirmed client_revoked purges config.json and photo-sync-state.sqlite.
    writeSampleHelper(dir);
    const revoked = await ensureValidAccessToken({
      fetchFn: () =>
        Promise.resolve(
          Response.json(
            {
              error: "invalid_grant",
              error_description: "client_revoked",
            },
            { status: 400 }
          )
        ),
      forceRefresh: true,
      root: sat,
    });
    expect(revoked.state).toBe("revoked");
    expect(existsSync(satellitePaths(sat).config)).toBe(false);
    expect(existsSync(satellitePaths(sat).photoSyncDb)).toBe(false);
  });

  test("damaged move-parked.json and damaged satellite/config.json are recoverable via resumeMove and unpair", async () => {
    const dir = mkDir();
    writeFileSync(parkedStatePath(dir), "{corrupt-parked");
    expect(nonHostRole(dir, true)).toBe("parked");

    const resumed = await resumeMove({ machineDir: dir });
    expect(resumed.repository).toBe("");
    expect(existsSync(parkedStatePath(dir))).toBe(false);
    expect(nonHostRole(dir, true)).toBeUndefined();

    const sat = join(dir, "satellite");
    mkdirSync(sat, { recursive: true });
    writeFileSync(satellitePaths(sat).config, "{corrupt-config");
    expect(nonHostRole(dir, true)).toBe("helper");

    const origWrite = process.stdout.write.bind(process.stdout);
    let statusOut = "";
    process.stdout.write = (chunk: string | Uint8Array): boolean => {
      statusOut +=
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    };
    try {
      expect(await runSatelliteCli(["status"], sat)).toBe(0);
    } finally {
      process.stdout.write = origWrite;
    }
    const statusJson: unknown = JSON.parse(statusOut);
    expect(statusJson).toMatchObject({
      paired: true,
      tokenStatus: "reauth_required",
    });

    expect(await runSatelliteCli(["unpair"], sat)).toBe(0);
    expect(existsSync(satellitePaths(sat).config)).toBe(false);
    expect(nonHostRole(dir, true)).toBeUndefined();
  });
});
