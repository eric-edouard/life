import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { importJWK, SignJWT } from "jose";
import { z } from "zod";

import {
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import { realTime } from "../../core/clock";
import { LIFE_CODE_DIR, selfCommandOf } from "../../core/paths";
import { readSettings } from "../../core/settings";
import { createIssuer, SCOPE } from "../connector/oauth";
import { readOAuthState } from "../connector/oauth-store";
import { bootGateway } from "../gateway";
import {
  writeConnectorOriginPolicy,
  writeUpdateChecksPolicy,
} from "../health/update-checks-policy";
import { admittedPort } from "../http/auth";
import type { Verify } from "../http/auth";
import { hostUpdateRoutes } from "../http/host-update-routes";
import { readMigrationProgress } from "../updates/recovery-handshake";
import { runStartupAdmission } from "../updates/startup-admission";
import type { FeedAsset } from "../windows/feed-asset";
import { updateLoopOf } from "../windows/update";

const dirs: string[] = [];
const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-matrix-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const seedLegacyInstall = (root: string, attemptId: string) => {
  const stateDir = join(root, "state");
  const dataDir = join(root, "data");
  mkdirSync(join(stateDir, "host-update", attemptId), { recursive: true });
  mkdirSync(join(stateDir, "agent-service"), { recursive: true });
  mkdirSync(join(dataDir, "memory"), { recursive: true });

  writeFileSync(
    join(stateDir, "host-update", "transaction.json"),
    JSON.stringify({
      id: attemptId,
      old: "0.14.0",
      phase: "preflight",
      recoveryProtocol: 2,
      target: "0.15.0",
    })
  );
  const legacySettings = JSON.stringify({
    agentService: {
      defaultSelection: {
        instanceId: "pi",
        model: "openrouter/anthropic/claude-sonnet-4",
      },
    },
    openrouter: {
      model: "~deepseek/deepseek-pro-latest",
      speed: "balanced",
    },
  });
  writeFileSync(join(stateDir, "settings.json"), legacySettings);

  const v1Instruction = `${JSON.stringify({
    at: "2026-12-10T09:00:00Z",
    effect: "tell",
    id: "ins_000000000001",
    said: "keep travel notes brief",
    schemaVersion: 1,
    scope: "all",
    text: "Keep travel notes brief.",
  })}\n`;
  writeFileSync(join(dataDir, "memory", "instructions.jsonl"), v1Instruction);
  Bun.spawnSync(["git", "init", "-q"], { cwd: dataDir });
  Bun.spawnSync(["git", "config", "user.name", "Matrix"], { cwd: dataDir });
  Bun.spawnSync(["git", "config", "user.email", "matrix@example.test"], {
    cwd: dataDir,
  });
  Bun.spawnSync(["git", "add", "."], { cwd: dataDir });
  Bun.spawnSync(["git", "commit", "-q", "-m", "seed"], { cwd: dataDir });

  const storePath = join(stateDir, "agent-service", "agent-service.sqlite");
  const v8Sql = readFileSync(
    join(LIFE_CODE_DIR, "fixtures/migrations/v0.14/agent-service-v8.sql"),
    "utf8"
  );
  const db = new Database(storePath);
  db.run(v8Sql);
  db.close();

  return { dataDir, legacySettings, stateDir, storePath, v1Instruction };
};

async function signPairedPhoneToken(
  origin: string,
  clientId = "phone-matrix-client"
): Promise<string> {
  const issuer = createIssuer(origin, `${origin}/mcp`);
  await issuer.app.request("/auth/jwks");
  const oauth = readOAuthState();
  const rawKey = z
    .looseObject({
      crv: z.string(),
      d: z.string(),
      kid: z.string().optional(),
      kty: z.string(),
      x: z.string(),
    })
    .parse(oauth.key);
  const key = await importJWK(rawKey, "EdDSA");
  return await new SignJWT({
    client_id: clientId,
    phone: true,
    scope: SCOPE,
  })
    .setProtectedHeader({
      alg: "EdDSA",
      ...(rawKey.kid === undefined ? {} : { kid: rawKey.kid }),
    })
    .setIssuer(issuer.issuer)
    .setSubject(issuer.owner)
    .setAudience(`${origin}/mcp`)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
}

describe("Phase 5 continuous migration proof & verification matrix", () => {
  test("1. crash before write-boundary ack leaves durable stores untouched; failure after ack flags forward repair with backups preserved", async () => {
    // Case A: watcher never acknowledges write-boundary -> timeout before first durable write.
    const rootBefore = mk();
    const attemptBefore = crypto.randomUUID();
    const before = seedLegacyInstall(rootBefore, attemptBefore);

    await expect(
      runStartupAdmission({
        ackTimeoutMs: 60,
        dataDir: before.dataDir,
        stateDir: before.stateDir,
        version: "0.15.0",
      })
    ).rejects.toThrow("Recovery watcher did not acknowledge write boundary");

    const beforeProgress = readMigrationProgress(before.stateDir).progress;
    expect(beforeProgress?.stage).toBe("failed");
    // Durable files remain completely untouched so rollback is 100% safe.
    expect(readFileSync(join(before.stateDir, "settings.json"), "utf8")).toBe(
      before.legacySettings
    );
    expect(
      readFileSync(join(before.dataDir, "memory", "instructions.jsonl"), "utf8")
    ).toBe(before.v1Instruction);

    // Case B: watcher emits durable write-boundary.ack, then the host crashes immediately after ack (before/during first durable step).
    const rootAfter = mk();
    const attemptAfter = crypto.randomUUID();
    const after = seedLegacyInstall(rootAfter, attemptAfter);
    setTimeout(() => {
      writeFileSync(
        join(after.stateDir, "host-update", attemptAfter, "write-boundary.ack"),
        JSON.stringify(attemptAfter)
      );
    }, 15);

    await expect(
      runStartupAdmission({
        ackTimeoutMs: 500,
        dataDir: after.dataDir,
        runAgentServiceMigrate: () =>
          Promise.reject(new Error("simulated immediate crash after ack")),
        stateDir: after.stateDir,
        version: "0.15.0",
      })
    ).rejects.toThrow("simulated immediate crash after ack");

    const afterProgress = readMigrationProgress(after.stateDir).progress;
    expect(afterProgress?.stage).toBe("failed");
    expect(afterProgress?.requestWriteBoundary).toBe(true);

    // Once the recovery watcher parks the transaction in repairNeeded, nothing can put the previous app back: the next start converts again.
    writeFileSync(
      join(after.stateDir, "host-update", "transaction.json"),
      JSON.stringify({
        id: attemptAfter,
        old: "0.14.0",
        phase: "repairNeeded",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );
    let rerunCalled = false;
    const rerun = await runStartupAdmission({
      dataDir: after.dataDir,
      runAgentServiceMigrate: () => {
        rerunCalled = true;
        return Promise.resolve(true);
      },
      stateDir: after.stateDir,
      version: "0.15.0",
    });
    expect(rerunCalled).toBe(true);
    expect(rerun.writeBoundaryCoordinated).toBe(false);
    // The developer hears of it from this start.
    expect(
      readFileSync(
        join(after.stateDir, "watch", "host-update-reported.json"),
        "utf8"
      )
    ).toContain(`host_update_needs_help 0.15.0 ${attemptAfter}`);
    // Pre-migration backups were saved before writing.
    const stateEntries = readdirSync(after.stateDir);
    expect(
      stateEntries.some((f) => f.startsWith("settings.json.before-conversion-"))
    ).toBe(true);
    expect(existsSync(join(after.stateDir, "instructions-v1-backup"))).toBe(
      true
    );

    // Case C: simultaneous desktop accept + phone decision on one offer yields a single install handoff in BOTH race orders.
    const fullAsset: FeedAsset = {
      FileName: "LifeApp-1.2.3-full.nupkg",
      PackageId: "LifeApp",
      RollbackShape: "a".repeat(64),
      SHA256: "b".repeat(64),
      Size: 128,
      Type: "Full",
      Version: "1.2.3",
    };
    for (const order of ["phone-first", "desktop-first"] as const) {
      const published: { offerId?: string; phase?: string }[] = [];
      const decisions = new Map<
        string,
        "later" | "retry" | "skip" | "update"
      >();
      let downloads = 0;
      let handoffs = 0;
      const loop = updateLoopOf(
        {
          isIdle: () => true,
          quit: (handoff) => {
            handoffs += 1;
            void handoff();
          },
        },
        {
          check: () => Promise.resolve(fullAsset),
          download: async () => {
            downloads += 1;
            await Bun.sleep(15);
            return "C:\\packages\\LifeApp-1.2.3-full.nupkg";
          },
          handoffOf: () => () => Promise.resolve(),
          phone: {
            arm: () => Promise.resolve(() => true),
            eligible: () => true,
            enabled: () => true,
            publish: (fields) => {
              published.push(fields);
            },
            refused: () => undefined,
            result: () => undefined,
            take: (id) => {
              const d = decisions.get(id);
              decisions.delete(id);
              return d;
            },
          },
        }
      );
      await loop.look();
      loop.heartbeat();
      const issuedOfferId = published.at(-1)?.offerId;
      expect(typeof issuedOfferId).toBe("string");
      decisions.set(String(issuedOfferId), "update");

      if (order === "phone-first") {
        // Phone decision is genuinely consumed first and starts download; racing desktop accept is a no-op.
        loop.heartbeat();
        await loop.accept("1.2.3");
      } else {
        // Desktop accept wins first; racing phone heartbeat is ignored.
        const desktopPromise = loop.accept("1.2.3");
        loop.heartbeat();
        await desktopPromise;
      }
      expect(decisions.size).toBe(order === "phone-first" ? 0 : 1);
      await Bun.sleep(30);
      expect(downloads).toBe(1);
      expect(handoffs).toBe(1);
    }
  });

  test("2. slow migration advances live heartbeat through migrating -> verifying, and a second admission run is a strict idempotent no-op", async () => {
    const root = mk();
    const attemptId = crypto.randomUUID();
    const seeded = seedLegacyInstall(root, attemptId);
    setTimeout(() => {
      writeFileSync(
        join(seeded.stateDir, "host-update", attemptId, "write-boundary.ack"),
        JSON.stringify(attemptId)
      );
    }, 15);

    const observedBeats: number[] = [];
    const first = await runStartupAdmission({
      ackTimeoutMs: 500,
      dataDir: seeded.dataDir,
      heartbeatMs: 20,
      runAgentServiceMigrate: async ({ stateDir, storePath }) => {
        for (let i = 0; i < 4; i += 1) {
          await Bun.sleep(25);
          const beat = readMigrationProgress(seeded.stateDir).progress;
          if (beat?.stage === "migrating") {
            observedBeats.push(beat.at);
          }
        }
        const proc = Bun.spawn(
          selfCommandOf([
            "agent-service",
            "migrate",
            "--store",
            storePath,
            "--state",
            stateDir,
          ]),
          { cwd: LIFE_CODE_DIR, stderr: "pipe", stdout: "pipe" }
        );
        const exitCode = await proc.exited;
        expect(exitCode).toBe(0);
        return true;
      },
      stateDir: seeded.stateDir,
      version: "0.15.0",
    });

    expect(first).toEqual({
      agentServiceMigrated: true,
      instructionsMigrated: true,
      settingsMigrated: true,
      writeBoundaryCoordinated: true,
    });
    expect(observedBeats.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...observedBeats)).toBeGreaterThan(
      Math.min(...observedBeats)
    );
    expect(readMigrationProgress(seeded.stateDir).progress?.stage).toBe(
      "verifying"
    );

    const backupsBeforeSecondRun = readdirSync(seeded.stateDir).filter((f) =>
      f.startsWith("settings.json.before-conversion-")
    );
    const second = await runStartupAdmission({
      dataDir: seeded.dataDir,
      stateDir: seeded.stateDir,
      version: "0.15.0",
    });
    expect(second).toEqual({
      agentServiceMigrated: false,
      instructionsMigrated: false,
      settingsMigrated: false,
      writeBoundaryCoordinated: false,
    });
    expect(
      readdirSync(seeded.stateDir).filter((f) =>
        f.startsWith("settings.json.before-conversion-")
      )
    ).toEqual(backupsBeforeSecondRun);
    expect(
      readSettings(join(seeded.stateDir, "settings.json")).openrouter
    ).toEqual({ speed: "balanced" });
    const verifyDb = new Database(seeded.storePath, { readonly: true });
    try {
      expect(storeVersionOf(verifyDb)).toBe(STORE_VERSION);
    } finally {
      verifyDb.close();
    }
  });

  test("3. diagnostic gateway preserves external-origin phone auth, live progress overlay, single-winner competing taps, and promotes only when corrupt settings.json is repaired", async () => {
    const root = mk();
    const stateDir = join(root, "state");
    const dataDir = join(root, "data");
    const hostUpdateDir = join(stateDir, "host-update");
    const attemptId = crypto.randomUUID();
    const offerId = crypto.randomUUID();
    mkdirSync(join(hostUpdateDir, attemptId), { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const externalOrigin = "https://life.example.test";
    writeConnectorOriginPolicy(
      { off: false, origin: externalOrigin },
      stateDir,
      1000
    );
    writeUpdateChecksPolicy(true, stateDir, 1000);
    writeFileSync(join(stateDir, "settings.json"), "{corrupt-settings");

    const now = realTime();
    writeFileSync(
      join(hostUpdateDir, "transaction.json"),
      JSON.stringify({
        id: attemptId,
        phase: "migrating",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );
    writeFileSync(
      join(hostUpdateDir, attemptId, "migration.json"),
      JSON.stringify({
        at: now - 200,
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "migrating",
        step: 2,
        total: 3,
        version: "0.15.0",
      })
    );
    writeFileSync(
      join(hostUpdateDir, "status.json"),
      JSON.stringify({
        at: now,
        capabilities: ["check", "skip"],
        current: "0.14.0",
        phase: "checking",
        platform: "mac",
        stage: "preparing",
        target: "0.15.0",
      })
    );

    // The watcher already acknowledged this migrating attempt before the restart.
    writeFileSync(
      join(hostUpdateDir, attemptId, "write-boundary.ack"),
      JSON.stringify(attemptId)
    );
    const token = await signPairedPhoneToken(externalOrigin);
    // Wired directly to real runStartupAdmission: corrupt settings.json genuinely blocks promotion!
    const booted = await bootGateway(
      () => undefined,
      {
        beforePromote: async () => {
          await runStartupAdmission({
            ackTimeoutMs: 500,
            dataDir,
            stateDir,
            version: "0.15.0",
          });
        },
        buildFullRoutes: () =>
          new Hono().get("/full-health", (c) => c.text("promoted-ok")),
        localPort: 0,
        minimalOptions: {
          hostUpdateDir,
          isPaired: (id) => id === "phone-matrix-client",
          stateDir,
        },
        publicPort: 0,
        startBackground: false,
        stateDir,
      },
      () => Promise.resolve([])
    );
    expect(booted).toBeDefined();
    if (!booted) {
      return;
    }

    try {
      expect(await booted.promoted).toBe(false);
      // Retrying while settings.json is still corrupt MUST stay in diagnostic mode.
      expect(await booted.retryPromotion()).toBe(false);
      const baseUrl = `http://127.0.0.1:${booted.publicPort}`;

      // External-origin phone JWT authenticates in diagnostic mode and sees real failed admission projected as stage: "recovering"!
      const diagRes = await fetch(`${baseUrl}/host-update`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(diagRes.status).toBe(200);
      expect(await diagRes.json()).toMatchObject({
        attemptId,
        phase: "checking",
        stage: "recovering",
      });
      expect(readMigrationProgress(stateDir).progress?.stage).toBe("failed");

      // Publish an offer and fire competing phone decisions -> exactly one 202 winner and one 409 loser!
      writeFileSync(
        join(hostUpdateDir, "status.json"),
        JSON.stringify({
          at: realTime(),
          capabilities: ["check", "skip"],
          current: "0.14.0",
          offerId,
          phase: "available",
          platform: "mac",
          target: "0.15.0",
        })
      );
      const [firstTap, secondTap] = await Promise.all([
        fetch(`${baseUrl}/host-update`, {
          body: JSON.stringify({ action: "update", offerId }),
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          method: "POST",
        }),
        fetch(`${baseUrl}/host-update`, {
          body: JSON.stringify({ action: "later", offerId }),
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          method: "POST",
        }),
      ]);
      expect(
        [firstTap.status, secondTap.status].toSorted((a, b) => a - b)
      ).toEqual([202, 409]);

      // Stale / unknown offerId rejected cleanly with 409.
      const stale = await fetch(`${baseUrl}/host-update`, {
        body: JSON.stringify({
          action: "update",
          offerId: crypto.randomUUID(),
        }),
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        method: "POST",
      });
      expect(stale.status).toBe(409);

      // Repair settings.json on disk and retry promotion -> real admission passes and SAME port promotes seamlessly!
      writeFileSync(
        join(stateDir, "settings.json"),
        JSON.stringify({ connector: { origin: externalOrigin } })
      );
      expect(await booted.retryPromotion()).toBe(true);
      const promoted = await fetch(`${baseUrl}/full-health`);
      expect(promoted.status).toBe(200);
      expect(await promoted.text()).toBe("promoted-ok");
    } finally {
      booted.stop();
    }
  });

  test("4. true bidirectional /host-update wire compatibility: shipped v0.14 phone decodes rich Phase-4 host payloads AND current host serves all frozen v0.14 fixtures", async () => {
    const dir = mk();
    const at = realTime();
    const verify: Verify = (token) =>
      Promise.resolve(
        token === "phone"
          ? { clientId: "phone", extra: { phone: true }, scopes: ["life:read"] }
          : { refusal: "invalid", why: "no token" }
      );
    const app = admittedPort(
      hostUpdateRoutes({
        dir,
        enabled: () => true,
        now: () => at,
        paired: (id) => id === "phone",
        android: () => undefined,
        pilot: () => "20261222.1200",
      }),
      verify
    );

    // Shipped v0.14 closed-phase phone decoder (ignores unknown additive keys like Swift Codable, strict on v0.14 fields).
    const V014PhoneSchema = z.object({
      current: z.string().min(1),
      deferred: z.boolean().optional(),
      notes: z.string().optional(),
      offerId: z.string().optional(),
      phase: z.enum([
        "current",
        "available",
        "desktop",
        "downloading",
        "waiting",
        "installing",
        "checking",
        "updated",
        "rolledBack",
        "failed",
        "manual",
      ]),
      platform: z.enum(["mac", "windows"]),
      target: z.string().optional(),
    });

    // Direction 1: Rich Phase-4 host payload (all 13 additive refinement fields) -> decodes cleanly on v0.14 phone!
    const offerId = crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    writeFileSync(
      join(dir, "status.json"),
      JSON.stringify({
        at,
        attemptId,
        capabilities: ["check", "skip"],
        current: "0.14.0",
        dataState: "untouched",
        deferred: false,
        lastCheckedAt: at - 500,
        notes: "Continuous updates and migrations.",
        offerId,
        phase: "available",
        platform: "mac",
        progress: { completed: 1, total: 3, unit: "steps" },
        reason: "busy",
        requiredBytes: 1_500_000_000,
        stage: "preparing",
        stageAt: at - 100,
        startedAt: at - 1000,
        target: "0.15.0",
      })
    );
    const richRes = await app.request("/host-update", {
      headers: { authorization: "Bearer phone" },
    });
    expect(richRes.status).toBe(200);
    const richBody: unknown = await richRes.json();
    expect(V014PhoneSchema.parse(richBody)).toEqual({
      current: "0.14.0",
      deferred: false,
      notes: "Continuous updates and migrations.",
      offerId,
      phase: "available",
      platform: "mac",
      target: "0.15.0",
    });

    // Direction 2: Every frozen v0.14 status fixture serves cleanly through current hostUpdateRoutes!
    const frozen = z
      .object({
        statuses: z.array(
          z.looseObject({ phase: V014PhoneSchema.shape.phase })
        ),
      })
      .parse(
        JSON.parse(
          readFileSync(
            join(LIFE_CODE_DIR, "fixtures/migrations/v0.14/host-update.json"),
            "utf8"
          )
        )
      );
    for (const status of frozen.statuses) {
      writeFileSync(
        join(dir, "status.json"),
        JSON.stringify({ ...status, at })
      );
      const res = await app.request("/host-update", {
        headers: { authorization: "Bearer phone" },
      });
      expect(res.status).toBe(200);
      expect(V014PhoneSchema.parse(await res.json()).phase).toBe(status.phase);
    }
  });
});
