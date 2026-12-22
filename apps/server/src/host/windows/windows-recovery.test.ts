import { expect, test } from "bun:test";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readJson } from "../../core/files";
import type { FeedAsset } from "./feed-asset";
import { updateLoopOf } from "./update";
import {
  isRecoverableFullAsset,
  mayOffer,
  outcome,
  publishWindows,
  recoveryWatcherArgsOf,
  takeDecision,
  verifyFeedAssetMetadata,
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

test("only an exact Full with the installed store shape can qualify without signed v2 metadata, release defaults off", () => {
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

test("recoveryWatcherArgsOf passes installed -Shape, target -TargetShape, and -RecoveryProtocol to recover-update.ps1", () => {
  const targetShape = "b".repeat(64);
  const args = recoveryWatcherArgsOf({
    asset: { ...full, RecoveryProtocol: 2, RollbackShape: targetShape },
    attemptId: "11111111-2222-4333-8444-555555555555",
    installedShape: shape,
    previousVersion: "1.2.2",
    parentId: 4242,
    scriptPath: "C:\\Users\\test\\recover-update.ps1",
  });
  expect(args).toContain("-Shape");
  expect(args[args.indexOf("-Shape") + 1]).toBe(shape);
  expect(args).toContain("-TargetShape");
  expect(args[args.indexOf("-TargetShape") + 1]).toBe(targetShape);
  expect(args).toContain("-RecoveryProtocol");
  expect(args[args.indexOf("-RecoveryProtocol") + 1]).toBe("2");
});

test("recover-update.ps1 stays ASCII-safe, syntax-safe, and enforces write-boundary guard before any restore", () => {
  const path = join(import.meta.dir, "recover-update.ps1");
  const script = readFileSync(path, "utf-8");
  expect(Buffer.from(script, "utf8").every((byte) => byte < 128)).toBe(true);
  expect(script).not.toMatch(/(?:\$[\w]+|\))[-+](?:\d+|\$[\w]+)/u);
  expect(script).not.toContain("Get-FileHash");
  // Verify the real PowerShell script stamps writeBoundaryAt + Save-Phase 'migrating' BEFORE writing write-boundary.ack.
  const stampIdx = script.indexOf("$t.writeBoundaryAt = $now");
  const saveMigratingIdx = script.indexOf("Save-Phase 'migrating'", stampIdx);
  const ackWriteIdx = script.indexOf(
    "[IO.File]::WriteAllText($ackFile",
    stampIdx
  );
  expect(stampIdx).toBeGreaterThan(0);
  expect(saveMigratingIdx).toBeGreaterThan(stampIdx);
  expect(ackWriteIdx).toBeGreaterThan(saveMigratingIdx);
  // Verify Recover checks writeBoundaryAt -> repairNeeded BEFORE any restore copy/swap.
  const recoverBody = script.slice(script.indexOf("function Recover {"));
  const guardIdx = recoverBody.indexOf(
    "if ($t.writeBoundaryAt) { return 'repairNeeded' }"
  );
  const restoreIdx = recoverBody.indexOf("Save-Phase 'restoring'");
  expect(guardIdx).toBeGreaterThan(0);
  expect(restoreIdx).toBeGreaterThan(0);
  expect(guardIdx).toBeLessThan(recoverBody.indexOf("$t.restored = $true"));
});

test.skipIf(process.platform !== "win32")(
  "recover-update.ps1 parses cleanly and executes real write-boundary transitions under Windows PowerShell 5.1",
  () => {
    const path = join(import.meta.dir, "recover-update.ps1");
    const ps = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe"
    );
    const parse = Bun.spawnSync(
      [
        ps,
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

    // Dot-source recover-update.ps1 directly and exercise Wait-Migration + Recover with synthetic journals,
    // including simulated restart AFTER write-boundary acknowledgement -> repairNeeded (NEVER restoring).
    const tempDir = mkdtempSync(join(tmpdir(), "life-ps-recovery-"));
    try {
      const harness = `
        . $env:RECOVER_SCRIPT
        $dir = $env:TEST_DIR
        $journal = Join-Path $dir 'transaction.json'
        $attemptId = '11111111-2222-4333-8444-555555555555'
        $work = Join-Path $dir $attemptId
        $null = New-Item -ItemType Directory -Force -Path $work
        $backup = Join-Path $work 'previous'
        function Installer-Active { return $false }
        function Identity { return 'new' }
        function Healthy($v) { throw 'not ready' }
        function Wait-Healthy($v) { return $false }

        # Case 1: Preflight failure BEFORE write boundary returns 'rollback'
        $t = [pscustomobject]@{id=$attemptId; old='1.2.2'; target='1.2.3'; shape='${shape}'; targetShape='${"b".repeat(64)}';
          recoveryProtocol=2; writeBoundaryAt=$null; migrationHeartbeatAt=$null; restored=$false; phase='preflight'; watcher=$PID}
        $mig = @{ attempt=$attemptId; version='1.2.3'; stage='failed'; requestWriteBoundary=$false; at=(NowMs) }
        [IO.File]::WriteAllText((Join-Path $work 'migration.json'), ($mig | ConvertTo-Json -Compress))
        $r1 = Wait-Migration
        if ($r1 -ne 'rollback') { throw "Expected rollback, got $r1" }

        # Case 2: Real Wait-Migration write-boundary ack branch -> persists transaction.json + emits write-boundary.ack
        # Override Start-Sleep so a transition to 'failed' after ack happens on the very next poll without waiting 2s.
        $t.phase = 'preflight'
        $t.writeBoundaryAt = $null
        $t.migrationHeartbeatAt = $null
        Save-Phase 'preflight'
        $ackPath = Join-Path $work 'write-boundary.ack'
        $migPath = Join-Path $work 'migration.json'
        [IO.File]::WriteAllText($migPath, (@{ attempt=$attemptId; version='1.2.3'; stage='migrating'; requestWriteBoundary=$true; at=(NowMs) } | ConvertTo-Json -Compress))
        function Start-Sleep([int]$Seconds) {
          # Once write-boundary.ack has been emitted, simulate the migration failing after crossing the write boundary.
          if (Test-Path -LiteralPath $ackPath) {
            [IO.File]::WriteAllText($migPath, (@{ attempt=$attemptId; version='1.2.3'; stage='failed'; requestWriteBoundary=$true; at=(NowMs); error='schema failed' } | ConvertTo-Json -Compress))
          }
        }
        $r2 = Wait-Migration
        if ($r2 -ne 'repairNeeded') { throw "Expected repairNeeded after real ack + failure, got $r2" }
        if (!(Test-Path -LiteralPath $ackPath)) { throw "Expected write-boundary.ack to be emitted" }
        $ackBody = (Get-Content -LiteralPath $ackPath -Raw -Encoding UTF8).Trim()
        if ($ackBody -ne ('"' + $attemptId + '"')) { throw "Unexpected ack body: $ackBody" }

        # Case 3: Reload persisted transaction.json from disk (simulating host reboot/restart after ack) and run Recover.
        $t = Read-State $journal
        if ($t.phase -ne 'migrating') { throw "Expected persisted phase migrating, got $($t.phase)" }
        if (!$t.writeBoundaryAt) { throw "Expected persisted writeBoundaryAt to be stamped" }
        $r3 = Recover
        if ($r3 -ne 'repairNeeded') { throw "Expected repairNeeded after disk reload restart, got $r3" }
        if ($t.restored) { throw "Must never restore after writeBoundaryAt" }
      `;
      const run = Bun.spawnSync(
        [ps, "-NoProfile", "-NonInteractive", "-Command", harness],
        {
          env: { ...process.env, RECOVER_SCRIPT: path, TEST_DIR: tempDir },
          stderr: "pipe",
          stdout: "pipe",
        }
      );
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
    } finally {
      rmSync(tempDir, { force: true, recursive: true });
    }
  }
);

test("isRecoverableFullAsset wires verifySignedReleaseMetadata for authenticated cross-shape upgrades and rejects tampered metadata", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ format: "pem", type: "spki" }).toString();
  const nextShape = "b".repeat(64);
  const metadata = {
    platform: "windows" as const,
    recoveryProtocol: 2,
    rollbackShape: nextShape,
    sha256: full.SHA256.toLowerCase(),
    size: full.Size,
    targetPhoneProtocolRange: "1-2",
    targetProtocolRange: "1-2",
    version: full.Version,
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
  const signedAsset: FeedAsset = {
    ...full,
    RecoveryProtocol: 2,
    ReleaseMetadataSignature: sig,
    RollbackShape: nextShape,
    TargetPhoneProtocolRange: "1-2",
    TargetProtocolRange: "1-2",
  };
  expect(verifyFeedAssetMetadata(signedAsset, pubPem)).toBe(true);
  // Authenticated v2 metadata unlocks cross-shape upgrades (nextShape !== installed shape).
  expect(
    isRecoverableFullAsset(signedAsset, shape, { publicKeyPem: pubPem })
  ).toBe(true);
  // Tampering any signed field or removing signature with pinned key fails closed.
  expect(
    isRecoverableFullAsset(
      { ...signedAsset, TargetProtocolRange: "2-2" },
      shape,
      { publicKeyPem: pubPem }
    )
  ).toBe(false);
  expect(
    isRecoverableFullAsset(
      { ...signedAsset, ReleaseMetadataSignature: undefined },
      shape,
      { publicKeyPem: pubPem }
    )
  ).toBe(false);
});

test("Windows advertises only executable capabilities, omits unverified dataState on repairNeeded, and enforces bounded recovery retry and skip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "test-win-recovery-cap-"));
  try {
    // 1. repairNeeded journal NEVER claims backupVerified without evidence.
    writeFileSync(
      join(dir, "transaction.json"),
      JSON.stringify({
        id: crypto.randomUUID(),
        old: "1.0.0",
        phase: "repairNeeded",
        target: "1.2.3",
      })
    );
    expect(outcome(dir)).toEqual({
      phase: "manual",
      stage: "recovering",
      target: "1.2.3",
    });

    // 2. publishWindows advertises capabilities strictly matching executable actions.
    publishWindows({ phase: "current" }, dir);
    expect(
      readJson<{ capabilities?: string[] }>(join(dir, "status.json"))
        ?.capabilities
    ).toEqual(["check"]);

    const offerId = crypto.randomUUID();
    publishWindows({ offerId, phase: "available", target: "1.2.3" }, dir);
    expect(
      readJson<{ capabilities?: string[] }>(join(dir, "status.json"))
        ?.capabilities
    ).toEqual(["check", "skip"]);

    const recoveryOfferId = crypto.randomUUID();
    publishWindows(
      { phase: "rolledBack", recoveryOfferId, target: "1.2.3" },
      dir
    );
    expect(
      readJson<{ capabilities?: string[] }>(join(dir, "status.json"))
        ?.capabilities
    ).toEqual(["check", "retry", "skip"]);

    // 3. updateLoopOf issues a real recoveryOfferId on rolledBack, executes retry, and permanently skips a skipped version until newer arrives.
    interface PublishedStatus {
      phase?: string;
      recoveryOfferId?: string;
      target?: string;
      targetPhoneProtocolRange?: string;
      targetProtocolRange?: string;
    }
    const published: PublishedStatus[] = [];
    const decisions = new Map<string, "later" | "retry" | "skip" | "update">();
    let feed: FeedAsset | undefined = full;
    let armCount = 0;
    const loop = updateLoopOf(
      {
        isIdle: () => true,
        quit: (handoff) => {
          void handoff();
        },
      },
      {
        check: () => Promise.resolve(feed),
        download: () =>
          Promise.resolve("C:\\packages\\LifeApp-1.2.3-full.nupkg"),
        handoffOf: () => () => Promise.resolve(),
        phone: {
          arm: () => {
            armCount += 1;
            return Promise.resolve(() => true);
          },
          eligible: () => true,
          enabled: () => true,
          publish: (fields) => {
            published.push(fields);
          },
          refused: () => undefined,
          result: () => ({
            dataState: "restored",
            phase: "rolledBack",
            target: "1.2.3",
          }),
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
    const rolledBackStatus = published.at(-1);
    expect(rolledBackStatus?.phase).toBe("rolledBack");
    expect(typeof rolledBackStatus?.recoveryOfferId).toBe("string");

    // Skipping via recoveryOfferId clears rolledBack back to current and suppresses 1.2.3 on future scheduled checks.
    decisions.set(String(rolledBackStatus?.recoveryOfferId), "skip");
    loop.heartbeat();
    expect(published.at(-1)?.phase).toBe("current");
    await loop.look();
    loop.heartbeat();
    expect(published.at(-1)?.phase).toBe("current");

    // A newer release supersedes the skipped version immediately.
    feed = { ...full, FileName: "LifeApp-1.3.0-full.nupkg", Version: "1.3.0" };
    await loop.look();
    loop.heartbeat();
    expect(published.at(-1)?.phase).toBe("available");
    expect(published.at(-1)?.target).toBe("1.3.0");

    // Retrying via recoveryOfferId triggers accept + arm cleanly.
    feed = full;
    let retried = false;
    const retryLoop = updateLoopOf(
      {
        isIdle: () => true,
        quit: (handoff) => {
          retried = true;
          void handoff();
        },
      },
      {
        check: () => Promise.resolve(full),
        download: () =>
          Promise.resolve("C:\\packages\\LifeApp-1.2.3-full.nupkg"),
        handoffOf: () => () => Promise.resolve(),
        phone: {
          arm: () => {
            armCount += 1;
            return Promise.resolve(() => true);
          },
          eligible: () => true,
          enabled: () => true,
          publish: (fields) => {
            published.push(fields);
          },
          refused: () => undefined,
          result: () => ({
            dataState: "restored",
            phase: "rolledBack",
            target: "1.2.3",
          }),
          take: (id) => {
            const d = decisions.get(id);
            decisions.delete(id);
            return d;
          },
        },
      }
    );
    await retryLoop.look();
    retryLoop.heartbeat();
    const retryId = String(published.at(-1)?.recoveryOfferId);
    expect(retryId).not.toBe("undefined");
    decisions.set(retryId, "retry");
    retryLoop.heartbeat();
    await Bun.sleep(20);
    expect(retried).toBe(true);
    expect(armCount).toBe(1);

    // 4. Authenticated targetProtocolRange & targetPhoneProtocolRange are forwarded ONLY when metadata signature verifies.
    const rangePublished: PublishedStatus[] = [];
    let allowMeta = true;
    const rangedAsset: FeedAsset = {
      ...full,
      TargetPhoneProtocolRange: "1-2",
      TargetProtocolRange: "2-2",
    };
    const rangeLoop = updateLoopOf(
      { isIdle: () => false, quit: () => undefined },
      {
        check: () => Promise.resolve(rangedAsset),
        download: () => Promise.resolve("C:\\packages\\unused.nupkg"),
        handoffOf: () => undefined,
        phone: {
          arm: () => Promise.resolve(() => true),
          eligible: () => true,
          enabled: () => true,
          publish: (fields) => {
            rangePublished.push(fields);
          },
          refused: () => undefined,
          result: () => undefined,
          take: () => undefined,
          verifyMetadata: () => allowMeta,
        },
      }
    );
    await rangeLoop.look();
    rangeLoop.heartbeat();
    expect(rangePublished.at(-1)).toMatchObject({
      phase: "available",
      targetPhoneProtocolRange: "1-2",
      targetProtocolRange: "2-2",
    });
    allowMeta = false;
    rangeLoop.heartbeat();
    expect("targetProtocolRange" in (rangePublished.at(-1) ?? {})).toBe(false);
    expect("targetPhoneProtocolRange" in (rangePublished.at(-1) ?? {})).toBe(
      false
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
