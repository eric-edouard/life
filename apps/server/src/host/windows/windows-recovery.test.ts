import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readJson } from "../../core/files";
import {
  clearLastFailureOnSuccess,
  markFailureCleared,
  readLastFailure,
  recordTerminalFailure,
} from "../updates/host-update-status";
import { clearParkedUpdate } from "../updates/parked-update";
import type { FeedAsset } from "./feed-asset";
import { supervisorOf } from "./supervisor-loop";
import { updateLoopOf } from "./update";
import {
  ARM_LIMIT_MS,
  isRecoverableFullAsset,
  markRefused,
  mayOffer,
  isRecoveryRunning,
  isServingUpdate,
  outcome,
  publishWindows,
  recoveryWatcherArgsOf,
  takeCancelDecision,
  takeDecision,
  untilArmed,
  windowsVersion,
} from "./windows-recovery";

interface PublishedStatus {
  attemptId?: string;
  capabilities?: readonly string[];
  dataState?: string;
  deferred?: boolean;
  phase?: string;
  reason?: string;
  recoveryOfferId?: string;
  stageAt?: number;
  target?: string;
}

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

test("only an exact Full with a known store shape can qualify, and only on an installed Windows app", () => {
  expect(isRecoverableFullAsset(full, shape)).toBe(true);
  expect(mayOffer(full)).toBe(false);
  for (const patch of [
    { RollbackShape: undefined },
    { RollbackShape: "bad" },
    { Type: "Delta" },
    { FileName: "LifeApp-1.2.4-full.nupkg" },
    { FileName: "C:bad" },
    { SHA256: "bad" },
    { Size: -1 },
  ]) {
    expect(isRecoverableFullAsset({ ...full, ...patch }, shape)).toBe(false);
  }
});

test("a parked update clears once Life runs again; one still being recovered never does", () => {
  const state = mkdtempSync(join(tmpdir(), "parked-"));
  const dir = join(state, "host-update");
  const id = crypto.randomUUID();
  const journal = join(dir, "transaction.json");
  const write = (phase: string, old: string, target: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(journal, JSON.stringify({ id, old, phase, target }));
  };
  try {
    for (const phase of ["migrating", "validating", "restoring", "updated"]) {
      write(phase, "0.0.1", windowsVersion);
      clearParkedUpdate(windowsVersion, state);
      expect(existsSync(journal)).toBe(true);
    }
    write("repairNeeded", "0.0.1", windowsVersion);
    expect(outcome(dir)?.phase).toBe("manual");
    clearParkedUpdate(windowsVersion, state);
    expect(outcome(dir)).toBeUndefined();
    expect(existsSync(join(dir, id, "transaction.json"))).toBe(true);
    // The previous version is the one running: the release that failed here isn't offered as if new.
    write("manual", windowsVersion, "99.0.0");
    clearParkedUpdate(windowsVersion, state);
    expect(outcome(dir)).toEqual({ phase: "failed", target: "99.0.0" });
    // Unreadable: the recovery script's to move, never this one's.
    writeFileSync(journal, "");
    clearParkedUpdate(windowsVersion, state);
    expect(existsSync(journal)).toBe(true);
  } finally {
    rmSync(state, { force: true, recursive: true });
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
    asset: { ...full, RollbackShape: targetShape },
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
  // Verify Wait-Migration never jumps from preflight to validate without write-boundary.ack when store shapes differ.
  expect(script).toContain(
    "(!$t.targetShape -or $t.targetShape -ceq $t.shape) -and (Healthy $t.target) -and !$mig"
  );
  // Verify Wait-Migration samples $now AFTER reading migration.json and tolerates Windows 15.6ms vs Bun timer granularity.
  const waitMigBody = script.slice(
    script.indexOf("function Wait-Migration {"),
    script.indexOf("function Recover {")
  );
  expect(waitMigBody.indexOf("$now = NowMs")).toBeGreaterThan(
    waitMigBody.indexOf("Read-State $migFile")
  );
  expect(waitMigBody).toContain(
    "if (($now + 1000) -lt $t.migrationHeartbeatAt -or ($now - $t.migrationHeartbeatAt) -ge $stallMs)"
  );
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

        # Case 4: an unreadable journal is moved aside only while an app is installed.
        $exe = Join-Path $dir 'life.exe'
        if ((Read-Journal).id -ne $attemptId) { throw 'A good journal was not read' }
        [IO.File]::WriteAllBytes($journal, [byte[]]@())
        $kept = $false
        try { $null = Read-Journal } catch { $kept = $true }
        if (!$kept -or !(Test-Path -LiteralPath $journal)) { throw 'Moved a journal aside with no app installed' }
        [IO.File]::WriteAllText($exe, 'app')
        if (Read-Journal) { throw 'Read an empty journal' }
        if ((Test-Path -LiteralPath $journal) -or !(Test-Path -LiteralPath "$journal.unreadable")) { throw 'Unreadable journal left in place' }

        # Case 5: a copy that can't be moved in puts the replaced app back.
        $failed = Join-Path $work 'failed'
        $current = Join-Path $dir 'current'
        $ready = Join-Path $work 'ready'
        foreach ($folder in @($current, $ready, $backup)) { $null = New-Item -ItemType Directory -Path $folder }
        [IO.File]::WriteAllText((Join-Path $current 'life.exe'), 'new')
        $held = [IO.File]::Open((Join-Path $ready 'life.exe'), 'Create', 'Write', 'None')
        function Fingerprint($path) { return 'tree' }
        function Stop-Replacement { }
        $t = [pscustomobject]@{id=$attemptId; old='1.2.2'; target='1.2.3'; shape='${shape}'; targetShape='${shape}'; tree='tree';
          recoveryProtocol=2; writeBoundaryAt=$null; migrationHeartbeatAt=$null; restored=$false; phase='restoring'; watcher=$PID}
        $refused = $false
        try { $null = Recover } catch { $refused = $true } finally { $held.Dispose() }
        if (!$refused -or (Test-Path -LiteralPath $failed) -or [IO.File]::ReadAllText((Join-Path $current 'life.exe')) -ne 'new') { throw 'A failed restore left no app installed' }
        Remove-Item -LiteralPath $current, $ready, $backup -Recurse -Force

        # Case 6: When shapes differ, Healthy without migration.json must NOT skip write-boundary ack into validating.
        Remove-Item -LiteralPath $migPath, $ackPath -Force -ErrorAction SilentlyContinue
        function Healthy($v) { return '100,101' }
        $t = [pscustomobject]@{id=$attemptId; old='1.2.2'; target='1.2.3'; shape='${shape}'; targetShape='${"b".repeat(64)}';
          recoveryProtocol=2; writeBoundaryAt=$null; migrationHeartbeatAt=$null; restored=$false; phase='preflight'; watcher=$PID}
        $polls = 0
        function Start-Sleep([int]$Seconds) {
          $script:polls += 1
          if ($script:polls -eq 1) {
            [IO.File]::WriteAllText($migPath, (@{ attempt=$attemptId; version='1.2.3'; stage='migrating'; requestWriteBoundary=$true; at=(NowMs) } | ConvertTo-Json -Compress))
          } elseif (Test-Path -LiteralPath $ackPath) {
            [IO.File]::WriteAllText($migPath, (@{ attempt=$attemptId; version='1.2.3'; stage='verifying'; requestWriteBoundary=$true; at=(NowMs) } | ConvertTo-Json -Compress))
          }
        }
        $r6 = Wait-Migration
        if ($r6 -ne 'validate' -or !(Test-Path -LiteralPath $ackPath)) { throw "Expected validate AFTER write-boundary.ack, got $r6 (ack=$(Test-Path -LiteralPath $ackPath))" }

        # Case 7: Small timer-granularity skew (Bun precise clock slightly ahead of PowerShell 5.1 15.6ms clock) must not false-fail migrating; large future timestamps still fail closed.
        $t = [pscustomobject]@{id=$attemptId; old='1.2.2'; target='1.2.3'; shape='${shape}'; targetShape='${"b".repeat(64)}';
          recoveryProtocol=2; writeBoundaryAt=(NowMs); migrationHeartbeatAt=(NowMs); restored=$false; phase='migrating'; watcher=$PID}
        [IO.File]::WriteAllText($migPath, (@{ attempt=$attemptId; version='1.2.3'; stage='migrating'; requestWriteBoundary=$true; at=((NowMs) + 25) } | ConvertTo-Json -Compress))
        function Start-Sleep([int]$Seconds) {
          [IO.File]::WriteAllText($migPath, (@{ attempt=$attemptId; version='1.2.3'; stage='verifying'; requestWriteBoundary=$true; at=(NowMs) } | ConvertTo-Json -Compress))
        }
        $r7a = Wait-Migration
        if ($r7a -ne 'validate') { throw "Expected validate with 25ms timer skew, got $r7a" }
        $t.migrationHeartbeatAt = (NowMs)
        [IO.File]::WriteAllText($migPath, (@{ attempt=$attemptId; version='1.2.3'; stage='migrating'; requestWriteBoundary=$true; at=((NowMs) + 60000) } | ConvertTo-Json -Compress))
        $r7b = Wait-Migration
        if ($r7b -ne 'repairNeeded') { throw "Expected repairNeeded on 60s future timestamp, got $r7b" }

        # Case 8: old app copies go, records stay.
        $null = New-Item -ItemType Directory -Path $backup
        [IO.File]::WriteAllText((Join-Path $backup 'life.exe'), 'old app')
        Remove-OldCopies
        if ((Test-Path -LiteralPath $backup) -or !(Test-Path -LiteralPath $ackPath)) { throw 'Old copies not cleaned' }
      `;
      const run = Bun.spawnSync(
        [ps, "-NoProfile", "-NonInteractive", "-Command", harness],
        {
          env: { ...process.env, RECOVER_SCRIPT: path, TEST_DIR: tempDir },
          stderr: "pipe",
          stdout: "pipe",
        }
      );
      // Case 4's damaged journal is logged, and nothing else goes wrong.
      expect(run.stderr.toString().trim()).toMatch(
        /^\S+ line=\d+ Unreadable recovery journal moved aside$/u
      );
      expect(run.exitCode).toBe(0);
    } finally {
      rmSync(tempDir, { force: true, recursive: true });
    }
  },
  // PowerShell starts twice.
  120_000
);

test("an update that changes stored data can be offered", () => {
  expect(
    isRecoverableFullAsset({ ...full, RollbackShape: "b".repeat(64) }, shape)
  ).toBe(true);
});

test("the recovery script holds an update only while it runs: one that died leaves Life's restart to Life", () => {
  const dir = mkdtempSync(join(tmpdir(), "test-win-recovery-holds-"));
  const write = (phase: string, watcher: number) =>
    writeFileSync(
      join(dir, "transaction.json"),
      JSON.stringify({
        id: crypto.randomUUID(),
        old: windowsVersion,
        phase,
        target: "99.0.0",
        watcher,
      })
    );
  try {
    expect(isRecoveryRunning(dir)).toBe(false);
    write("installing", process.pid);
    expect(isRecoveryRunning(dir)).toBe(true);
    write("failed", process.pid);
    expect(isRecoveryRunning(dir)).toBe(false);
    const ended = Bun.spawnSync([process.execPath, "-e", ""]).pid;
    write("installing", ended);
    expect(isRecoveryRunning(dir)).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("Windows advertises only executable capabilities, omits unverified dataState on repairNeeded, and enforces bounded recovery retry and skip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "test-win-recovery-cap-"));
  try {
    // 1. repairNeeded journal NEVER claims backupVerified without evidence and preserves attemptId.
    const repairId = crypto.randomUUID();
    writeFileSync(
      join(dir, "transaction.json"),
      JSON.stringify({
        id: repairId,
        old: "1.0.0",
        phase: "repairNeeded",
        target: "1.2.3",
      })
    );
    expect(outcome(dir)).toEqual({
      attemptId: repairId,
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
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Regression case newer-release-after-a-parked-update.
test("after an update that needs repair, only a newer release is offered, and at the computer alone", async () => {
  const repair = { phase: "manual", stage: "recovering", target: "1.2.3" };
  let parked: { phase: string; target: string | undefined } = repair;
  let feed: FeedAsset = full;
  let requested = false;
  const published: PublishedStatus[] = [];
  const events: string[] = [];
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: (handoff) => {
        void handoff();
      },
    },
    {
      check: () => Promise.resolve(feed),
      download: () => Promise.resolve("file"),
      handoffOf: () => () => {
        events.push("apply");
        return Promise.resolve();
      },
      phone: {
        arm: () => {
          events.push("arm");
          return Promise.resolve(() => true);
        },
        // What `mayOffer` answers while an update is parked.
        eligible: () => false,
        enabled: () => true,
        publish: (fields) => {
          published.push(fields);
        },
        refused: () => undefined,
        result: () => parked,
        take: () => undefined,
      },
      takeCheck: () => requested,
    }
  );
  const offered = async () => {
    await loop.look();
    loop.heartbeat();
    return loop.trayUpdate()?.version;
  };
  // The release that failed, never again by itself.
  expect(await offered()).toBeUndefined();
  feed = { ...full, FileName: "LifeApp-1.2.4-full.nupkg", Version: "1.2.4" };
  // A check he asks for looks, parked or not.
  requested = true;
  loop.heartbeat();
  requested = false;
  await Bun.sleep(1);
  expect(loop.trayUpdate()?.version).toBe("1.2.4");
  // His phone still says it needs the computer.
  expect(published.at(-1)).toMatchObject({ phase: "manual", target: "1.2.3" });
  // Still under way, or a journal no one can read: nothing.
  for (const other of [
    { phase: "checking", target: "1.2.3" },
    { phase: "manual", target: undefined },
  ]) {
    parked = other;
    expect(await offered()).toBeUndefined();
  }
  parked = repair;
  expect(await offered()).toBe("1.2.4");
  await loop.accept("1.2.4");
  expect(events).toEqual(["apply"]);
});

test("Windows waiting publishes busy reason, stageAt, cancel capability, and honors cancel cleanly without marking failed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "test-win-cancel-"));
  try {
    const attemptId = crypto.randomUUID();
    const cancelFile = join(dir, `decision-cancel-${attemptId}.json`);
    writeFileSync(
      cancelFile,
      JSON.stringify({ action: "cancel", at: 100, attemptId })
    );
    expect(takeCancelDecision(dir, attemptId, 60_000)).toBe(true);
    expect(takeCancelDecision(dir, attemptId, 60_000)).toBe(false);

    // publishWindows auto-advertises cancel while waiting/downloading with attemptId.
    publishWindows({ attemptId, phase: "waiting", reason: "nightly" }, dir);
    expect(
      readJson<{ capabilities?: string[] }>(join(dir, "status.json"))
        ?.capabilities
    ).toEqual(["check", "cancel"]);

    const published: PublishedStatus[] = [];
    const activeTransitions: boolean[] = [];
    let cancelId: string | undefined;
    let downloadError: Error | undefined;
    const loop = updateLoopOf(
      {
        busyReason: () => "nightly",
        isIdle: () => false,
        onActiveChange: (active) => {
          activeTransitions.push(active);
        },
        quit: () => {
          throw new Error("unexpected quit");
        },
      },
      {
        check: () => Promise.resolve(full),
        download: () =>
          downloadError
            ? Promise.reject(downloadError)
            : Promise.resolve("C:\\packages\\LifeApp-1.2.3-full.nupkg"),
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
          take: () => undefined,
          takeCancel: (id) => {
            if (id !== cancelId) {
              return false;
            }
            cancelId = undefined;
            return true;
          },
        },
      }
    );

    await loop.look();
    await loop.accept(full.Version);
    loop.heartbeat();
    const waiting = published.at(-1);
    expect(waiting?.phase).toBe("waiting");
    expect(waiting?.reason).toBe("nightly");
    expect(typeof waiting?.stageAt).toBe("number");
    expect(waiting?.capabilities).toEqual(["check", "cancel"]);
    expect(typeof waiting?.attemptId).toBe("string");
    expect(activeTransitions).toEqual([true]);

    // Cancel while waiting returns cleanly to available (deferred), never failed, and clears active.
    cancelId = String(waiting?.attemptId);
    loop.heartbeat();
    expect(published.at(-1)?.phase).toBe("available");
    expect(published.at(-1)?.deferred).toBe(true);
    expect(loop.isActive()).toBe(false);
    expect(activeTransitions).toEqual([true, false]);

    // Disk-space failure publishes explicit closed reason "disk_space" + dataState "untouched".
    downloadError = Object.assign(
      new Error("ENOSPC: no space left on device"),
      {
        code: "ENOSPC",
      }
    );
    await loop.accept(full.Version);
    loop.heartbeat();
    expect(published.at(-1)?.phase).toBe("failed");
    expect(published.at(-1)?.reason).toBe("disk_space");
    expect(published.at(-1)?.dataState).toBe("untouched");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("Windows supervisor holds nightly while an accepted update is active and runs it once cleared", async () => {
  const started: string[] = [];
  const supervisor = supervisorOf({
    app: () =>
      Promise.resolve({
        nightlyEveryMinutes: 1,
        phonePaired: true,
        restartAfterSeconds: 5,
        started: true,
        supervised: [],
      }),
    letGoOfScreen: () => undefined,
    menu: () =>
      Promise.resolve({
        broken: false,
        rows: [],
        showExportRecordings: false,
        showTeachVoice: false,
      }),
    now: () => 1000,
    start: (name) => {
      started.push(name);
      return { exited: Promise.resolve(0), pid: 100 };
    },
    stop: () => undefined,
    wait: () => Promise.resolve(),
  });

  await supervisor.reconcile();
  supervisor.setUpdateActive(true);
  await supervisor.minute();
  expect(started).toEqual([]);

  supervisor.setUpdateActive(false);
  expect(started).toEqual(["memory nightly"]);
});

test("Windows cancel during download ignores a concurrent download completion and never installs", async () => {
  const published: PublishedStatus[] = [];
  let cancelId: string | undefined;
  let quitCalls = 0;
  let resolveDownload!: (value: string) => void;
  const loop = updateLoopOf(
    {
      isIdle: () => true,
      quit: () => {
        quitCalls += 1;
      },
    },
    {
      check: () => Promise.resolve(full),
      download: () =>
        new Promise<string>((resolve) => {
          // Intentionally ignore AbortSignal to simulate a download that finished right as cancel arrived.
          resolveDownload = resolve;
        }),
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
        take: () => undefined,
        takeCancel: (id) => {
          if (id !== cancelId) {
            return false;
          }
          cancelId = undefined;
          return true;
        },
      },
    }
  );

  await loop.look();
  const acceptPromise = loop.accept(full.Version);
  loop.heartbeat();
  const downloading = published.at(-1);
  expect(downloading?.phase).toBe("downloading");
  expect(typeof downloading?.attemptId).toBe("string");

  // Phone cancels while download is in flight.
  cancelId = String(downloading?.attemptId);
  loop.heartbeat();
  expect(published.at(-1)?.phase).toBe("available");
  expect(published.at(-1)?.deferred).toBe(true);
  expect(loop.isActive()).toBe(false);

  // Concurrent download resolves anyway: must NOT transition to waiting_idle or install!
  resolveDownload("C:\\packages\\Life-1.2.0-full.nupkg");
  await acceptPromise;
  expect(quitCalls).toBe(0);
  expect(loop.trayUpdate()?.state).toBe("available");
  expect(loop.isActive()).toBe(false);
});

test("pr1-case-16-windows-durable-failure: markRefused preserves original at and skip suppresses outcome resurrection", () => {
  const dir = mkdtempSync(join(tmpdir(), "test-win-durable-fail-"));
  try {
    const attemptId = crypto.randomUUID();
    const t0 = 1_700_000_000_000;
    markRefused(full, attemptId, t0, dir);
    // Repeated markRefused for same attemptId preserves original timestamp.
    markRefused(full, attemptId, t0 + 99_000, dir);
    expect(outcome(dir)).toEqual({
      at: t0,
      attemptId,
      phase: "failed",
      reason: "watcher",
      target: full.Version,
    });
    // Explicit skip clears last-failure.json -> outcome() must NOT resurrect the skipped attempt!
    markFailureCleared(
      { at: t0, attemptId, phase: "failed", target: full.Version },
      dir
    );
    expect(outcome(dir)).toBeUndefined();

    // Same guard for terminal transaction.json (rolledBack / failed / manual).
    const txId = crypto.randomUUID();
    writeFileSync(
      join(dir, "transaction.json"),
      JSON.stringify({
        id: txId,
        old: windowsVersion,
        phase: "rolledBack",
        since: t0,
        target: full.Version,
      })
    );
    rmSync(join(dir, "refused.json"), { force: true });
    expect(outcome(dir)).toEqual({
      at: t0,
      attemptId: txId,
      dataState: "restored",
      phase: "rolledBack",
      target: full.Version,
    });
    markFailureCleared(
      {
        at: t0,
        attemptId: txId,
        dataState: "restored",
        phase: "rolledBack",
        target: full.Version,
      },
      dir
    );
    expect(outcome(dir)).toBeUndefined();

    // Production recover-update.ps1 persists `since` at creation and on every phase transition.
    const ps1 = readFileSync(
      join(import.meta.dir, "recover-update.ps1"),
      "utf8"
    );
    expect(ps1).toContain("since=$started");
    expect(ps1).toContain("Set-Prop $t 'since' $now");

    // Exact PS1 journal shape (both with `since` and legacy `start`-only fallback) projects original `at`.
    const ps1Id = crypto.randomUUID();
    const ps1Start = t0 + 10_000;
    const ps1Since = t0 + 25_000;
    writeFileSync(
      join(dir, "transaction.json"),
      JSON.stringify({
        id: ps1Id,
        migrationHeartbeatAt: null,
        newHash: "b".repeat(64),
        old: windowsVersion,
        oldHash: "a".repeat(64),
        phase: "failed",
        recoveryProtocol: 2,
        restored: false,
        shape: "a".repeat(64),
        since: ps1Since,
        start: ps1Start,
        target: full.Version,
        targetShape: "a".repeat(64),
        tree: "treehash",
        watcher: 1234,
        writeBoundaryAt: null,
      })
    );
    expect(outcome(dir)).toEqual({
      at: ps1Since,
      attemptId: ps1Id,
      dataState: "untouched",
      phase: "failed",
      target: full.Version,
    });
    // Fallback to `start` when `since` is absent on a pre-existing journal.
    writeFileSync(
      join(dir, "transaction.json"),
      JSON.stringify({
        id: ps1Id,
        old: windowsVersion,
        phase: "failed",
        start: ps1Start,
        target: full.Version,
        watcher: 1234,
      })
    );
    expect(outcome(dir)?.at).toBe(ps1Start);

    // Chronological reconciliation: older `.updated` or `.failed` transaction never replaces/clears a newer pre-arm failure.
    const newerFailId = crypto.randomUUID();
    const newerFailAt = ps1Since + 50_000;
    recordTerminalFailure(
      {
        at: newerFailAt,
        attemptId: newerFailId,
        dataState: "untouched",
        phase: "failed",
        reason: "download",
        target: "9.9.9",
      },
      dir
    );
    // Older `.failed` transaction on disk is superseded on restart.
    expect(outcome(dir)).toBeUndefined();
    // Older `.updated` transaction on disk is also superseded on restart and cannot clear newer failure.
    writeFileSync(
      join(dir, "transaction.json"),
      JSON.stringify({
        id: crypto.randomUUID(),
        old: "0.0.1",
        phase: "updated",
        since: ps1Since,
        start: ps1Start,
        target: windowsVersion,
        watcher: 1234,
      })
    );
    expect(outcome(dir)).toBeUndefined();
    clearLastFailureOnSuccess(dir, ps1Since);
    expect(readLastFailure(dir, newerFailAt + 1_000)?.attemptId).toBe(
      newerFailId
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("pr1-case-17-windows-continuous-attemptId: one UUID from accept through installing, armRecovery, and markRefused", async () => {
  const published: PublishedStatus[] = [];
  const armedAttemptIds: (string | undefined)[] = [];
  const refusedAttemptIds: (string | undefined)[] = [];
  let idle = false;
  let handoff: Promise<void> | undefined;
  const loop = updateLoopOf(
    {
      isIdle: () => idle,
      quit: (run) => {
        handoff = run().catch(() => undefined);
      },
    },
    {
      check: () => Promise.resolve(full),
      download: () => Promise.resolve("C:\\packages\\LifeApp-1.2.3-full.nupkg"),
      handoffOf: () => () => Promise.resolve(),
      phone: {
        arm: (_asset, attemptId) => {
          armedAttemptIds.push(attemptId);
          return Promise.reject(new Error("arm failed"));
        },
        eligible: () => true,
        enabled: () => true,
        publish: (s: PublishedStatus) => {
          published.push(s);
        },
        refused: (_asset, attemptId) => {
          refusedAttemptIds.push(attemptId);
        },
        result: () => undefined,
        take: () => undefined,
      },
    }
  );
  await loop.look();
  const dlPromise = loop.accept(full.Version);
  loop.heartbeat();
  const dlId = published.at(-1)?.attemptId;
  expect(typeof dlId).toBe("string");
  await dlPromise;
  loop.heartbeat();
  const waitingId = published.at(-1)?.attemptId;
  expect(waitingId).toBe(dlId);
  idle = true;
  loop.tick();
  const installingStatus = published.at(-1);
  expect(installingStatus?.phase).toBe("installing");
  expect(installingStatus?.attemptId).toBe(dlId);
  await handoff;
  expect(armedAttemptIds).toEqual([dlId]);
  expect(refusedAttemptIds).toEqual([dlId]);
});

test("the new version serves only with every helper up, its own connector answering and no conversion to come", () => {
  const dir = mkdtempSync(join(tmpdir(), "test-win-serving-"));
  const id = crypto.randomUUID();
  const now = 1_000_000_000;
  const write = (
    patch: {
      helpers?: object;
      journal?: object;
      serving?: object;
    } = {}
  ) => {
    const put = (name: string, value: object) =>
      writeFileSync(join(dir, name), JSON.stringify(value));
    put("transaction.json", {
      id,
      old: "0.0.1",
      phase: "validating",
      target: windowsVersion,
      ...patch.journal,
    });
    put("helpers.json", {
      at: now,
      complete: true,
      helpers: { gateway: 7 },
      id,
      version: windowsVersion,
      ...patch.helpers,
    });
    put("serving.json", { at: now, pid: 7, ...patch.serving });
    return isServingUpdate(dir, now);
  };
  const same = { shape: "a", targetShape: "a" };
  try {
    expect(isServingUpdate(dir, now)).toBe(false);
    expect(write()).toBe(true);
    expect(write({ journal: { phase: "preflight", ...same } })).toBe(true);
    expect(
      write({ journal: { phase: "preflight", ...same, targetShape: "b" } })
    ).toBe(false);
    for (const phase of ["installing", "migrating", "restoring", "updated"]) {
      expect(write({ journal: { phase } })).toBe(false);
    }
    expect(write({ journal: { target: "99.0.0" } })).toBe(false);
    expect(write({ helpers: { complete: false } })).toBe(false);
    expect(write({ helpers: { id: crypto.randomUUID() } })).toBe(false);
    expect(write({ helpers: { at: now - 60_000 } })).toBe(false);
    expect(write({ serving: { pid: 8 } })).toBe(false);
    expect(write({ serving: { at: now - 60_000 } })).toBe(false);
    expect(write({ serving: { at: now + 60_000 } })).toBe(false);
    mkdirSync(join(dir, id));
    writeFileSync(join(dir, id, "migration.json"), "{}");
    expect(write({ journal: { phase: "preflight", ...same } })).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("a safety copy slower than 5 minutes still arms; a script that died or hangs doesn't", async () => {
  const armedAfter = async (armsAt: number, diesAt = Infinity) => {
    let at = 0;
    const isArmed = await untilArmed(
      () => at < diesAt,
      () => at >= armsAt,
      () => at,
      (ms) => {
        at += ms;
        return Promise.resolve();
      }
    );
    return { at, isArmed };
  };
  expect((await armedAfter(12 * 60_000)).isArmed).toBe(true);
  expect(await armedAfter(Infinity, 1000)).toEqual({
    at: 1000,
    isArmed: false,
  });
  expect(await armedAfter(Infinity)).toEqual({
    at: ARM_LIMIT_MS,
    isArmed: false,
  });
});
