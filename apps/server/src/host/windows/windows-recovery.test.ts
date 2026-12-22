import { expect, test } from "bun:test";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FeedAsset } from "./feed-asset";
import { updateLoopOf } from "./update";
import {
  isRecoverableFullAsset,
  mayOffer,
  nextWindowsRecoveryPhase,
  takeDecision,
  verifySignedReleaseMetadata,
} from "./windows-recovery";

const shape = "a".repeat(64);
const full: FeedAsset = {
  Version: "1.2.3",
  FileName: "LifeApp-1.2.3-full.nupkg",
  Type: "Full",
  PackageId: "LifeApp",
  SHA256: "B".repeat(64),
  Size: 90,
  RollbackShape: shape,
};

test("only an exact Full with the installed store shape can qualify, release defaults off", () => {
  expect(isRecoverableFullAsset(full, shape)).toBe(true);
  expect(mayOffer(full)).toBe(false);
  for (const patch of [
    { RollbackShape: undefined },
    { RollbackShape: "b".repeat(64) },
    { Type: "Delta" },
    { FileName: "LifeApp-1.2.4-full.nupkg" },
    { FileName: "C:bad" },
    { SHA256: "bad" },
    { Size: -1 },
  ]) {
    expect(isRecoverableFullAsset({ ...full, ...patch }, shape)).toBe(false);
  }
});
test("decisions bind to one fresh offer, are bounded and consumed once", () => {
  const dir = mkdtempSync(join(tmpdir(), "update-"));
  try {
    const offerId = crypto.randomUUID();
    const file = join(dir, `decision-${offerId}.json`);
    const d = { offerId, action: "update", at: 100 };
    for (const value of [
      { ...d, at: 0 },
      { ...d, at: 60_001 },
      { ...d, offerId: "other" },
      { ...d, path: "bad" },
      { ...d, action: "bad" },
      "x".repeat(5000),
    ]) {
      writeFileSync(file, JSON.stringify(value));
      expect(takeDecision(dir, offerId, 60_000)).toBe("invalid");
      expect(takeDecision(dir, offerId, 60_000)).toBeUndefined();
    }
    writeFileSync(file, JSON.stringify(d));
    expect(takeDecision(dir, offerId, 60_000)).toBe("update");
    expect(takeDecision(dir, offerId, 60_000)).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("phone and desktop use one offer, defer rotates, opt-out cancels and recovery precedes handoff", async () => {
  let asset = full;
  let idle = false;
  let enabled = true;
  let status: { offerId?: string; phase?: string; deferred?: boolean } = {};
  let decision: string | undefined;
  const events: string[] = [];
  let quit: Promise<void> | undefined;
  const loop = updateLoopOf(
    {
      isIdle: () => idle,
      quit: (handoff) => {
        quit = handoff();
      },
    },
    {
      check: () => Promise.resolve(asset),
      download: () => {
        events.push("download");
        return Promise.resolve("file");
      },
      handoffOf: () => () => {
        events.push("apply");
        return Promise.resolve();
      },
      phone: {
        enabled: () => enabled,
        eligible: () => true,
        result: () => undefined,
        refused: () => {
          events.push("refused");
        },
        publish: (s) => {
          status = s;
        },
        take: (id) =>
          id === decision
            ? "update"
            : decision === "later"
              ? "later"
              : undefined,
        arm: () => {
          events.push("arm");
          return Promise.resolve(() => true);
        },
      },
    }
  );
  const poll = () => {
    loop.heartbeat();
    return status.offerId;
  };
  await loop.look();
  const initial = poll();
  expect(initial).toBeDefined();
  loop.later(asset.Version);
  const next = poll();
  expect(next).not.toBe(initial);
  asset = { ...full, SHA256: "c".repeat(64) };
  await loop.look();
  const replaced = poll();
  expect(replaced).not.toBe(next);
  decision = initial;
  poll();
  expect(events).toEqual([]);
  decision = replaced;
  poll();
  await loop.accept(full.Version);
  poll();
  expect(status.phase).toBe("waiting");
  expect(status.offerId).toBeUndefined();
  enabled = false;
  poll();
  idle = true;
  loop.tick();
  expect(events).toEqual(["download"]);
  enabled = true;
  await loop.look();
  decision = poll();
  poll();
  await loop.accept(full.Version);
  await quit;
  expect(events).toEqual(["download", "download", "arm", "apply"]);
});

test("failed arming cannot reach Velopack, and recovery suppresses the failed release", async () => {
  let phase = "";
  let refused = false;
  let apply = false;
  let id: string | undefined;
  let handoff: Promise<void> | undefined;
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: (run) => {
        handoff = run().catch(() => {
          phase = "refused";
        });
      },
    },
    {
      check: () => Promise.resolve(full),
      download: () => Promise.resolve("verified"),
      handoffOf: () => () => {
        apply = true;
        return Promise.resolve();
      },
      phone: {
        arm: () => Promise.reject(new Error("No login recovery")),
        enabled: () => true,
        eligible: () => true,
        result: () =>
          refused ? { phase: "failed", target: full.Version } : undefined,
        publish: (status) => {
          if ("offerId" in status && typeof status.offerId === "string") {
            id = status.offerId;
          }
        },
        refused: () => {
          refused = true;
        },
        take: (offerId) => (offerId === id ? "update" : undefined),
      },
    }
  );
  await loop.look();
  loop.heartbeat();
  loop.heartbeat();
  await loop.accept(full.Version);
  await handoff;
  expect(phase).toBe("refused");
  expect(apply).toBe(false);
  await loop.look();
  expect(loop.trayUpdate()?.version).toBe(full.Version);
  expect(loop.deferred()).toBe(true);
  const reopened = loop.trayUpdate()?.prompt;
  await loop.look();
  expect(loop.trayUpdate()?.prompt).toBe(reopened);
  id = undefined;
  loop.heartbeat();
  expect(id).toBeUndefined();
  await loop.accept(full.Version);
  await handoff;
  expect(apply).toBe(false);
});

function explicitCheckFixture(rolledBack: boolean) {
  let requested = false;
  let status: { phase?: string; offerId?: string } = {};
  let downloads = 0;
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: () => {
        throw new Error("unexpected handoff");
      },
    },
    {
      check: () => Promise.resolve(full),
      takeCheck: () => {
        const take = requested;
        requested = false;
        return take;
      },
      download: () => {
        downloads++;
        return Promise.resolve("file");
      },
      handoffOf: () => undefined,
      phone: {
        enabled: () => true,
        eligible: () => true,
        result: () =>
          rolledBack
            ? { phase: "rolledBack", target: full.Version }
            : undefined,
        refused: () => undefined,
        publish: (s) => {
          status = s;
        },
        take: () => undefined,
        arm: () => {
          throw new Error("unexpected recovery");
        },
      },
    }
  );
  return {
    loop,
    request: () => {
      requested = true;
    },
    status: () => status,
    downloads: () => downloads,
  };
}

test("explicit check reopens Later on desktop", async () => {
  const f = explicitCheckFixture(false);
  await f.loop.look();
  f.loop.later(full.Version);
  expect(f.loop.deferred()).toBe(true);
  const before = f.loop.trayUpdate()?.prompt ?? 0;
  f.request();
  f.loop.heartbeat();
  f.loop.heartbeat();
  expect(f.loop.deferred()).toBe(false);
  expect(f.loop.trayUpdate()?.prompt).toBeGreaterThan(before);
  expect(f.status().phase).toBe("available");
  expect(f.downloads()).toBe(0);
});

test("explicit check reopens a suppressed cold-start target on desktop only", async () => {
  const f = explicitCheckFixture(true);
  const first = f.loop.look();
  const before = f.loop.trayUpdate()?.prompt ?? 0;
  f.request();
  f.loop.heartbeat();
  await first;
  f.loop.heartbeat();
  expect(f.loop.deferred()).toBe(false);
  expect(f.loop.trayUpdate()?.prompt).toBeGreaterThan(before);
  expect(f.status().phase).toBe("rolledBack");
  expect(f.status().offerId).toBeUndefined();
  expect(f.downloads()).toBe(0);
});

test("recover-update.ps1 stays ASCII-safe without unspaced PowerShell arithmetic", () => {
  const path = join(import.meta.dir, "recover-update.ps1");
  const script = readFileSync(path, "utf-8");
  expect(Buffer.from(script, "utf8").every((byte) => byte < 128)).toBe(true);
  // PowerShell lexes `$a-15000`, `(fn)+600000`, `(fn)-$a` and `$a-$b` without spaces as signed tokens, failing parse.
  expect(script).not.toMatch(/(?:\$[\w]+|\))[-+](?:\d+|\$[\w]+)/u);
  // Get-FileHash is a PS 5.1 .psm1 function that fails to auto-load when PSModulePath is inherited from pwsh 7.
  expect(script).not.toContain("Get-FileHash");
});

test.skipIf(process.platform !== "win32")(
  "recover-update.ps1 parses cleanly under Windows PowerShell 5.1",
  () => {
    const path = join(import.meta.dir, "recover-update.ps1");
    const parse = Bun.spawnSync(
      [
        join(
          process.env.SystemRoot ?? "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe"
        ),
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:RECOVER_SCRIPT, [ref]$null, [ref]$errors); if ($errors) { $errors | ForEach-Object { [Console]::Error.WriteLine($_.Message) }; exit 1 }",
      ],
      {
        env: { ...process.env, RECOVER_SCRIPT: path },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    expect(parse.stderr.toString()).toBe("");
    expect(parse.exitCode).toBe(0);
  }
);

test("Windows write-boundary recovery allows rollback before first write and forbids rollback after write boundary", () => {
  const attemptId = crypto.randomUUID();
  const oldShape = "a".repeat(64);
  const newShape = "b".repeat(64);
  const base = {
    attemptId,
    elapsedMs: 1000,
    installed: "new" as const,
    nowMs: 1_000_000,
    recoveryProtocol: 2,
    shape: oldShape,
    stable: false,
    target: "1.2.3",
    targetShape: newShape,
  };

  // Installing -> preflight under protocol v2.
  expect(nextWindowsRecoveryPhase({ ...base, phase: "installing" })).toBe(
    "preflight"
  );
  // Failure BEFORE write boundary rolls back cleanly.
  expect(
    nextWindowsRecoveryPhase({
      ...base,
      migration: {
        at: base.nowMs,
        attempt: attemptId,
        error: "disk full",
        requestWriteBoundary: false,
        stage: "failed",
        version: "1.2.3",
      },
      phase: "preflight",
    })
  ).toBe("restoring");
  // Requesting write boundary enters migrating.
  expect(
    nextWindowsRecoveryPhase({
      ...base,
      migration: {
        at: base.nowMs,
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "migrating",
        step: 1,
        total: 3,
        version: "1.2.3",
      },
      phase: "preflight",
    })
  ).toBe("migrating");
  // Slow migration (>10 min) with fresh heartbeat stays migrating (never rolls back).
  expect(
    nextWindowsRecoveryPhase({
      ...base,
      elapsedMs: 900_000,
      migration: {
        at: base.nowMs - 10_000,
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "migrating",
        step: 2,
        total: 3,
        version: "1.2.3",
      },
      phase: "migrating",
      writeBoundaryAt: base.nowMs - 890_000,
    })
  ).toBe("migrating");
  // Stalled or failed migration AFTER write boundary parks in repairNeeded (NEVER restoring).
  expect(
    nextWindowsRecoveryPhase({
      ...base,
      elapsedMs: 900_000,
      migration: {
        at: base.nowMs - 130_000,
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "migrating",
        version: "1.2.3",
      },
      phase: "migrating",
      writeBoundaryAt: base.nowMs - 890_000,
    })
  ).toBe("repairNeeded");
  // Validating timeout after write boundary -> repairNeeded (NEVER restoring); unchanged shape without boundary -> restoring.
  expect(
    nextWindowsRecoveryPhase({
      ...base,
      elapsedMs: 600_000,
      phase: "validating",
      writeBoundaryAt: base.nowMs - 590_000,
    })
  ).toBe("repairNeeded");
  expect(
    nextWindowsRecoveryPhase({
      ...base,
      elapsedMs: 600_000,
      phase: "validating",
      targetShape: oldShape,
    })
  ).toBe("restoring");
});

test("verifySignedReleaseMetadata authenticates Ed25519 release metadata and rejects tampered or malformed fields", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ format: "pem", type: "spki" }).toString();
  const metadata = {
    platform: "windows" as const,
    recoveryProtocol: 2,
    rollbackShape: "b".repeat(64),
    sha256: "c".repeat(64),
    size: 123_456,
    targetPhoneProtocolRange: "1-2",
    targetProtocolRange: "1-2",
    version: "1.2.3",
  };
  const canonical = JSON.stringify({
    platform: metadata.platform,
    recoveryProtocol: metadata.recoveryProtocol,
    rollbackShape: metadata.rollbackShape,
    sha256: metadata.sha256,
    size: metadata.size,
    targetPhoneProtocolRange: metadata.targetPhoneProtocolRange,
    targetProtocolRange: metadata.targetProtocolRange,
    version: metadata.version,
  });
  const sig = cryptoSign(
    null,
    Buffer.from(canonical, "utf8"),
    privateKey
  ).toString("base64");
  expect(verifySignedReleaseMetadata(metadata, sig, pubPem)).toBe(true);
  // Tampering any field (version, rollbackShape, protocol range, size) fails verification.
  expect(
    verifySignedReleaseMetadata(
      { ...metadata, rollbackShape: "d".repeat(64) },
      sig,
      pubPem
    )
  ).toBe(false);
  expect(
    verifySignedReleaseMetadata(
      { ...metadata, targetProtocolRange: "2-2" },
      sig,
      pubPem
    )
  ).toBe(false);
  expect(verifySignedReleaseMetadata(metadata, "not-a-valid-sig", pubPem)).toBe(
    false
  );
});
