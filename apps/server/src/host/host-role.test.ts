import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { Hono } from "hono";

import { parkedStatePath } from "../core/host-lease";
import { expand } from "../core/settings";
import { resumeMove } from "./backups/move";
import {
  clearParkedState,
  readOrCreateHostId,
  writeActiveHostLease,
  writeParkedState,
} from "./backups/move-lease";
import { runCli } from "./cli";
import { buildAgentServiceCommand } from "./commands/agent-service-command";
import { runSatelliteCli } from "./commands/satellite-command";
import { serve } from "./http/server";
import { nonHostRole } from "./platform/host-role";
import {
  ensureValidAccessToken,
  SATELLITE_ROOT,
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

function writeSampleHelper(
  machineDir: string,
  origin = "https://sample-host.example.test"
): void {
  const satRoot = join(machineDir, "satellite");
  writeSatelliteConfig(
    {
      collectors: { photos: true, screenWords: true },
      hostName: "Sample Host",
      origin,
      paused: false,
    },
    satRoot
  );
  writeSatelliteToken(
    {
      accessToken: "sample-access",
      clientId: "sample-client",
      expiresAt: 0,
      origin,
      refreshToken: "sample-refresh",
      status: "ok",
    },
    satRoot
  );
}

async function captureSatelliteStatus(satRoot: string): Promise<unknown> {
  const origWrite = process.stdout.write.bind(process.stdout);
  let statusOut = "";
  process.stdout.write = (chunk: string | Uint8Array): boolean => {
    statusOut +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  };
  try {
    expect(await runSatelliteCli(["status"], satRoot)).toBe(0);
  } finally {
    process.stdout.write = origWrite;
  }
  return JSON.parse(statusOut);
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

  test("CLI refuses gateway and other host daemons on parked/helper Macs; real gateway subprocess binds nothing on LIFE_PORT while normal host serves OAuth", async () => {
    const machineDir = mkDir();
    const stateDir = mkDir();
    const dataDir = mkDir();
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

    // 1. Parked Mac: CLI refuses all host daemons with exit 2.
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

    // Non-daemon subcommands (e.g. staged migration during restore) remain allowed.
    expect(await runCli(["agent-service", "migrate"], extra, machineDir)).toBe(
      0
    );
    expect(migrateRan).toBe(1);

    // 2. Real subprocess `life gateway` with LIFE_PORT + LIFE_MACHINE_DIR (parked, then helper) exits 2 and binds nothing on LIFE_PORT.
    const repoRoot = join(import.meta.dir, "../../../..");
    for (const setup of [
      () => writeSampleParked(machineDir),
      () => {
        clearParkedState(machineDir);
        writeSampleHelper(machineDir);
      },
    ]) {
      setup();
      const proc = Bun.spawn(
        [
          process.execPath,
          join(repoRoot, "apps/server/src/agent-service/life-entry.ts"),
          "gateway",
        ],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            LIFE_MACHINE_DIR: machineDir,
            LIFE_OWNER_DATA_DIR: dataDir,
            LIFE_PORT: String(publicPort),
            LIFE_STATE_DIR: stateDir,
          },
          stderr: "pipe",
          stdout: "pipe",
        }
      );
      expect(await proc.exited).toBe(2);
      await expect(
        fetch(
          `http://127.0.0.1:${publicPort}/.well-known/oauth-authorization-server`
        )
      ).rejects.toThrow();
    }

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

  test("only explicit satellite unpair removes config.json and photo-sync-state so helper becomes parked or host again", async () => {
    // A. Helper with move-parked.json -> unpair -> parked.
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

  test("live-jobs-stopped-by-a-test: an unpair that may not touch this Mac's job tells the other computer nothing and keeps the pairing", async () => {
    const asked = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("no network in this test")
    );
    writeSampleHelper(dirname(SATELLITE_ROOT));
    try {
      await expect(runSatelliteCli(["unpair"])).rejects.toThrow(
        /would change the Life running on this Mac/
      );
      expect(asked).not.toHaveBeenCalled();
      expect(existsSync(satellitePaths(SATELLITE_ROOT).config)).toBe(true);
    } finally {
      asked.mockRestore();
      rmSync(SATELLITE_ROOT, { force: true, recursive: true });
    }
  });

  test("automatic revocation (including real serve() with empty sign-in list) keeps config.json, stays helper, and reports reauth_required", async () => {
    const dir = mkDir();
    const sat = join(dir, "satellite");
    writeSampleHelper(dir);

    // 1. Transient error keeps config.json.
    const transient = await ensureValidAccessToken({
      fetchFn: () => Promise.resolve(new Response("down", { status: 503 })),
      forceRefresh: true,
      root: sat,
    });
    expect(transient.state).toBe("transient");
    expect(existsSync(satellitePaths(sat).config)).toBe(true);

    // 2. Confirmed client_revoked purges token/spool but MUST keep config.json so the Mac stays a helper.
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
    expect(existsSync(satellitePaths(sat).config)).toBe(true);
    expect(existsSync(satellitePaths(sat).token)).toBe(false);
    expect(nonHostRole(dir, true)).toBe("helper");
    expect(await captureSatelliteStatus(sat)).toMatchObject({
      paired: true,
      tokenStatus: "reauth_required",
    });

    // 3. Real serve() with an empty sign-in list against a paired helper leaves role helper.
    const emptyHostState = mkDir();
    const publicPort = await pickFreePort();
    const localPort = await pickFreePort();
    const holdPromotion = new Promise<void>(() => {
      // Keep minimal gateway live.
    });
    const served = serve({
      beforePromote: () => holdPromotion,
      buildFullRoutes: () => new Hono().get("/mcp", () => new Response("ok")),
      localPort,
      minimalOptions: {
        isPaired: () => false,
        origin: `http://127.0.0.1:${publicPort}`,
      },
      pairingDirectory: undefined,
      publicPort,
      retryPromotionMs: 0,
      startBackground: false,
      stateDir: emptyHostState,
    });
    expect(served).toBeDefined();
    try {
      const helperDir = mkDir();
      const helperSat = join(helperDir, "satellite");
      writeSampleHelper(helperDir, "https://sample-host.example.test");
      const res = await ensureValidAccessToken({
        fetchFn: (_input, init) =>
          fetch(`http://127.0.0.1:${publicPort}/auth/oauth2/token`, init),
        forceRefresh: true,
        root: helperSat,
      });
      expect(res.state === "revoked" || res.state === "reauth_required").toBe(
        true
      );
      expect(existsSync(satellitePaths(helperSat).config)).toBe(true);
      expect(nonHostRole(helperDir, true)).toBe("helper");
      expect(await captureSatelliteStatus(helperSat)).toMatchObject({
        paired: true,
        tokenStatus: "reauth_required",
      });
    } finally {
      served?.stop();
    }
  });

  test("damaged move-parked.json checks active-elsewhere lease or refuses without repo, and damaged satellite/config.json recovers via unpair", async () => {
    const dir = mkDir();
    const repoParent = mkDir();
    const repo = join(repoParent, "restic");
    mkdirSync(repo, { recursive: true });
    writeFileSync(parkedStatePath(dir), "{corrupt-parked");
    expect(nonHostRole(dir, true)).toBe("parked");

    // A. Another Mac holds an active lease -> resumeMove refuses active_elsewhere and stays parked.
    writeActiveHostLease(repo, {
      hostId: "other-active-mac",
      platform: "darwin",
      state: "active",
      updatedAt: "2026-12-28T12:00:00.000Z",
      version: 1,
    });
    await expect(
      resumeMove({
        machineDir: dir,
        readBackupRepository: () => repo,
      })
    ).rejects.toMatchObject({ code: "active_elsewhere" });
    expect(existsSync(parkedStatePath(dir))).toBe(true);
    expect(nonHostRole(dir, true)).toBe("parked");

    // A1. The same folder saved as ~/… still finds that lease.
    await expect(
      resumeMove({
        machineDir: dir,
        readBackupRepository: () => `~/${relative(expand("~"), repo)}`,
      })
    ).rejects.toMatchObject({ code: "active_elsewhere" });
    expect(nonHostRole(dir, true)).toBe("parked");

    // A2. Another Mac parked it later: with no readable date here, this older copy still refuses.
    writeActiveHostLease(repo, {
      hostId: "other-parked-mac",
      platform: "darwin",
      state: "parked",
      updatedAt: "2026-12-28T12:00:00.000Z",
      version: 1,
    });
    await expect(
      resumeMove({
        machineDir: dir,
        readBackupRepository: () => repo,
      })
    ).rejects.toMatchObject({ code: "active_elsewhere" });
    expect(nonHostRole(dir, true)).toBe("parked");

    // B. No backup repo in settings -> refuses parked_damaged and stays parked.
    await expect(
      resumeMove({
        machineDir: dir,
        readBackupRepository: () => undefined,
      })
    ).rejects.toMatchObject({ code: "parked_damaged" });
    expect(existsSync(parkedStatePath(dir))).toBe(true);
    expect(nonHostRole(dir, true)).toBe("parked");

    // C. When this Mac itself holds the parked lease, damaged move-parked.json claims lease and unparks cleanly.
    writeActiveHostLease(repo, {
      hostId: readOrCreateHostId(dir),
      platform: "darwin",
      state: "parked",
      updatedAt: "2026-12-28T12:00:00.000Z",
      version: 1,
    });
    const resumed = await resumeMove({
      machineDir: dir,
      readBackupRepository: () => repo,
    });
    expect(resumed.repository).toBe(repo);
    expect(existsSync(parkedStatePath(dir))).toBe(false);
    expect(nonHostRole(dir, true)).toBeUndefined();

    // D. Damaged satellite/config.json reports reauth_required and recovers via unpair.
    const sat = join(dir, "satellite");
    mkdirSync(sat, { recursive: true });
    writeFileSync(satellitePaths(sat).config, "{corrupt-config");
    expect(nonHostRole(dir, true)).toBe("helper");
    expect(await captureSatelliteStatus(sat)).toMatchObject({
      paired: true,
      tokenStatus: "reauth_required",
    });
    expect(await runSatelliteCli(["unpair"], sat)).toBe(0);
    expect(existsSync(satellitePaths(sat).config)).toBe(false);
    expect(nonHostRole(dir, true)).toBeUndefined();
  });

  test("voiceRun and nightly refuse to run on a helper Mac (satellite/config.json)", async () => {
    const helperDir = mkDir();
    const stateDir = mkDir();
    const dataDir = mkDir();
    writeSampleHelper(helperDir);
    const repoRoot = join(import.meta.dir, "../../../..");

    const script = `
      import { voiceRun } from "./apps/server/src/host/processes/voice";
      import { nightly } from "./apps/server/src/host/night/nightly";
      const vr = await voiceRun("server");
      const nr = await nightly();
      console.log(JSON.stringify({ vr, nr }));
    `;
    const proc = Bun.spawn([process.execPath, "-e", script], {
      cwd: repoRoot,
      env: {
        ...process.env,
        LIFE_MACHINE_DIR: helperDir,
        LIFE_OWNER_DATA_DIR: dataDir,
        LIFE_STATE_DIR: stateDir,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    const parsed: unknown = JSON.parse(out.trim().split("\n").at(-1) ?? "{}");
    expect(parsed).toMatchObject({
      vr: { state: "refused" },
    });
  });
});
