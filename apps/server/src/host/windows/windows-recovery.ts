import { verify as cryptoVerify } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { realTime, SECOND } from "../../core/clock";
import { readJson, writeJson, writeWhole } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { FeedAsset } from "./feed-asset";
import recovery from "./recover-update.ps1" with { type: "file" };

// Only the disposable installer rehearsal compiles with this on. Never a runtime switch.
const recoveryProven = false;
const isRecoveryProven = (proven: boolean = recoveryProven): boolean => proven;
const local = process.env.LOCALAPPDATA ?? "";
const root = join(local, "LifeApp");
const current = join(root, "current");
const dir = join(LIFE_STATE_DIR, "host-update");
export const windowsVersion = process.env.LIFE_VERSION ?? "0.1.0";
const semver = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
const hex = /^[a-f0-9]{64}$/;
export const MIGRATION_STALL_LIMIT_MS = 120 * SECOND;

/** Signed release metadata independently authenticating upgrade eligibility and protocol compatibility. */
export interface SignedReleaseMetadata {
  platform: "mac" | "windows";
  recoveryProtocol: number;
  rollbackShape: string;
  sha256: string;
  size: number;
  targetPhoneProtocolRange?: string;
  targetProtocolRange?: string;
  version: string;
}

const canonicalReleaseMetadataOf = (m: SignedReleaseMetadata): string =>
  JSON.stringify({
    platform: m.platform,
    recoveryProtocol: m.recoveryProtocol,
    rollbackShape: m.rollbackShape.toLowerCase(),
    sha256: m.sha256.toLowerCase(),
    size: m.size,
    ...(m.targetPhoneProtocolRange === undefined
      ? {}
      : { targetPhoneProtocolRange: m.targetPhoneProtocolRange }),
    ...(m.targetProtocolRange === undefined
      ? {}
      : { targetProtocolRange: m.targetProtocolRange }),
    version: m.version,
  });

/**
 * Verifies an Ed25519 signature over canonical release metadata so remote install eligibility never relies
 * solely on unauthenticated feed fields or same-feed hashes.
 */
export function verifySignedReleaseMetadata(
  metadata: SignedReleaseMetadata,
  signatureBase64: string,
  publicKeyPem: string
): boolean {
  if (
    !semver.test(metadata.version) ||
    !hex.test(metadata.rollbackShape.toLowerCase()) ||
    !hex.test(metadata.sha256.toLowerCase()) ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size <= 0 ||
    !Number.isSafeInteger(metadata.recoveryProtocol) ||
    metadata.recoveryProtocol < 1
  ) {
    return false;
  }
  try {
    return cryptoVerify(
      null,
      Buffer.from(canonicalReleaseMetadataOf(metadata), "utf8"),
      publicKeyPem,
      Buffer.from(signatureBase64, "base64")
    );
  } catch {
    return false;
  }
}

export interface WindowsMigrationProgress {
  at: number;
  attempt: string;
  error?: string;
  requestWriteBoundary: boolean;
  stage: "backingUp" | "failed" | "migrating" | "preflight" | "verifying";
  step?: number;
  total?: number;
  version: string;
}

export type WindowsRecoveryPhase =
  | "failed"
  | "installing"
  | "manual"
  | "migrating"
  | "preflight"
  | "prepared"
  | "repairNeeded"
  | "restarting"
  | "restored"
  | "restoring"
  | "rolledBack"
  | "updated"
  | "validating";

/**
 * Pure write-boundary-aware state transition for Windows recovery (mirrors Mac `Observation.swift`).
 * Once `writeBoundaryAt` is stamped (or `phase === "migrating"`), rollback (`"restoring"`) is permanently forbidden.
 */
export function nextWindowsRecoveryPhase(input: {
  elapsedMs: number;
  installed: "missing" | "new" | "old" | "other";
  migration?: WindowsMigrationProgress;
  migrationHeartbeatAt?: number;
  nowMs: number;
  phase: WindowsRecoveryPhase;
  recoveryProtocol?: number;
  shape: string;
  stable: boolean;
  target: string;
  targetShape?: string;
  attemptId: string;
  writeBoundaryAt?: number;
}): WindowsRecoveryPhase {
  const {
    attemptId,
    elapsedMs,
    installed,
    migration,
    migrationHeartbeatAt,
    nowMs,
    phase,
    recoveryProtocol = 1,
    shape,
    stable,
    target,
    targetShape,
    writeBoundaryAt,
  } = input;
  const terminal: readonly WindowsRecoveryPhase[] = [
    "failed",
    "updated",
    "rolledBack",
    "manual",
    "repairNeeded",
  ];
  if (terminal.includes(phase)) {
    return phase;
  }
  const crossed =
    writeBoundaryAt !== undefined ||
    phase === "migrating" ||
    phase === "repairNeeded";
  if (elapsedMs < 0 || installed === "other") {
    return crossed ? "repairNeeded" : "manual";
  }
  const expired = elapsedMs >= 600_000;
  const effectiveTargetShape = targetShape ?? shape;
  const matching =
    migration?.attempt === attemptId && migration.version === target
      ? migration
      : undefined;
  const safeRollback = !crossed && effectiveTargetShape === shape;

  switch (phase) {
    case "installing": {
      if (installed === "new") {
        return recoveryProtocol >= 2 ? "preflight" : "validating";
      }
      if (installed === "missing") {
        return expired ? "restoring" : "installing";
      }
      return expired ? "restarting" : "installing";
    }
    case "preflight": {
      if (installed !== "new") {
        return expired ? "restoring" : "preflight";
      }
      if (matching?.stage === "failed") {
        return "restoring";
      }
      if (matching?.requestWriteBoundary === true) {
        return "migrating";
      }
      if (matching?.stage === "verifying") {
        return "validating";
      }
      if (matching === undefined && stable) {
        return "updated";
      }
      return expired ? "restoring" : "preflight";
    }
    case "migrating": {
      if (installed !== "new" || matching?.stage === "failed") {
        return "repairNeeded";
      }
      if (matching?.stage === "verifying") {
        return "validating";
      }
      const lastBeat =
        matching?.at ?? migrationHeartbeatAt ?? nowMs - elapsedMs;
      if (nowMs < lastBeat || nowMs - lastBeat >= MIGRATION_STALL_LIMIT_MS) {
        return "repairNeeded";
      }
      return "migrating";
    }
    case "validating": {
      if (installed === "new" && stable) {
        return "updated";
      }
      if (expired) {
        return safeRollback ? "restoring" : "repairNeeded";
      }
      return "validating";
    }
    case "restoring": {
      if (crossed) {
        return "repairNeeded";
      }
      if (installed === "old") {
        return "restored";
      }
      return elapsedMs >= 120_000 ? "manual" : "restoring";
    }
    case "restarting":
    case "restored": {
      if (installed === "old" && stable) {
        return phase === "restored" ? "rolledBack" : "failed";
      }
      return expired ? "manual" : phase;
    }
    case "prepared":
    case "failed":
    case "updated":
    case "rolledBack":
    case "manual":
    case "repairNeeded": {
      return phase;
    }
  }
  return phase;
}

export function isRecoverableFullAsset(asset: FeedAsset, shape: string) {
  return (
    semver.test(asset.Version) &&
    asset.Type === "Full" &&
    asset.PackageId === "LifeApp" &&
    new RegExp(
      `^LifeApp-${asset.Version.replaceAll(".", "\\.")}(?:-win)?-full\\.nupkg$`
    ).test(asset.FileName) &&
    Number.isSafeInteger(asset.Size) &&
    asset.Size > 0 &&
    hex.test(asset.SHA256.toLowerCase()) &&
    hex.test(shape) &&
    asset.RollbackShape === shape
  );
}

function readSmall<T>(file: string) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  return info?.isFile() === true && info.size <= 4096
    ? readJson<T>(file)
    : undefined;
}

const isWindowsRenameBusy = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "EPERM" || error.code === "EBUSY" || error.code === "EACCES");

// Concurrent Windows readers briefly block atomic renameSync with EPERM/EBUSY.
const writeJsonRetried = (path: string, value: unknown): void => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      writeJson(path, value);
      return;
    } catch (error) {
      if (attempt >= 5 || !isWindowsRenameBusy(error)) {
        throw error;
      }
      Bun.sleepSync(20 * (attempt + 1));
    }
  }
};

export function takeDecision(folder: string, id: string, now: number) {
  const file = join(folder, `decision-${id}.json`);
  if (!existsSync(file)) {
    return undefined;
  }
  const d = readSmall<{
    offerId?: unknown;
    action?: unknown;
    at?: unknown;
  }>(file);
  rmSync(file);
  if (
    d?.offerId === id &&
    Object.keys(d).length === 3 &&
    typeof d.at === "number" &&
    Number.isSafeInteger(d.at) &&
    now >= d.at &&
    now - d.at < 60 * SECOND &&
    (d.action === "update" || d.action === "later")
  ) {
    return d.action;
  }
  return "invalid";
}

interface Transaction {
  phase: string;
  target: string;
  old: string;
  id: string;
  watcher: number;
}
function transaction() {
  const file = join(dir, "transaction.json");
  if (!existsSync(file)) {
    return undefined;
  }
  const t = readSmall<Transaction>(file);
  if (!t || !semver.test(t.target) || !semver.test(t.old)) {
    return { phase: "manual" } as const;
  }
  return t;
}
// No installer started and the supervisor has drained. Relaunch only after its single-instance guard is released.
export function markRefused(asset: FeedAsset) {
  writeJsonRetried(join(dir, "refused.json"), {
    old: windowsVersion,
    target: asset.Version,
  });
}
export function outcome() {
  const t = transaction();
  if (!t || ["updated", "rolledBack", "failed"].includes(t.phase)) {
    const failed = readSmall<{ old: string; target: string }>(
      join(dir, "refused.json")
    );
    if (failed?.old === windowsVersion && semver.test(failed.target)) {
      return { phase: "failed", target: failed.target };
    }
  }
  if (!t) {
    return undefined;
  }
  const target = "target" in t ? t.target : undefined;
  switch (t.phase) {
    case "updated": {
      return windowsVersion === target ? { phase: t.phase, target } : undefined;
    }
    case "failed":
    case "rolledBack": {
      return "old" in t && windowsVersion === t.old
        ? { phase: t.phase, target }
        : undefined;
    }
    case "manual":
    case "repairNeeded": {
      return { phase: "manual", target };
    }
    case "prepared":
    case "installing":
    case "preflight":
    case "migrating":
    case "validating":
    case "restoring":
    case "restarting": {
      return { phase: "checking", target };
    }
    default: {
      return { phase: "manual", target };
    }
  }
}

export function mayOffer(asset: FeedAsset) {
  try {
    if (
      !isRecoveryProven() ||
      !local ||
      !semver.test(windowsVersion) ||
      !["updated", "rolledBack", "failed", undefined].includes(outcome()?.phase)
    ) {
      return false;
    }
    if (
      process.execPath.toLowerCase() !==
        join(current, "life.exe").toLowerCase() ||
      LIFE_STATE_DIR.toLowerCase() !==
        join(local, "Life", "state").toLowerCase()
    ) {
      return false;
    }
    for (const p of [
      root,
      current,
      dir,
      process.execPath,
      join(root, "Update.exe"),
    ]) {
      if (realpathSync.native(p).toLowerCase() !== p.toLowerCase()) {
        return false;
      }
    }
    if (
      !isRecoverableFullAsset(
        asset,
        readFileSync(
          join(current, "resources", "rollback-shape.txt"),
          "utf-8"
        ).trim()
      )
    ) {
      return false;
    }
    const disk = statfsSync(root);
    if (disk.bavail * disk.bsize < asset.Size * 3) {
      return false;
    }
    const probe = join(root, crypto.randomUUID());
    writeFileSync(probe, "", { flag: "wx" });
    rmSync(probe);
    return true;
  } catch {
    return false;
  }
}

export function publishWindows(status: object) {
  writeJsonRetried(join(dir, "status.json"), {
    ...status,
    platform: "windows",
    current: windowsVersion,
    at: realTime(),
  });
}

export function readHostUpdateDecision(id: string) {
  return takeDecision(dir, id, realTime());
}

export function reportHelpers(
  helpers: Record<string, number>,
  nightly: boolean,
  complete: boolean
) {
  const t = transaction();
  if (!t || !("id" in t) || outcome()?.phase !== "checking") {
    return;
  }
  writeJsonRetried(join(dir, "helpers.json"), {
    id: t.id,
    at: realTime(),
    pid: process.pid,
    version: windowsVersion,
    helpers,
    complete,
    nightly,
  });
}

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export async function armRecovery(asset: FeedAsset) {
  if (!mayOffer(asset)) {
    throw new Error("Windows recovery unavailable");
  }
  rmSync(join(dir, "refused.json"), { force: true });
  const script = join(dir, "recover-update.ps1");
  if (script.includes('"')) {
    throw new Error("Invalid Windows recovery script path");
  }
  writeWhole(script, readFileSync(recovery));
  const id = crypto.randomUUID();
  const powershell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  const watcherArgs = [
    "-NoProfile",
    "-NonInteractive",
    "-WindowStyle",
    "Hidden",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    `"${script}"`,
    "-Attempt",
    id,
    "-Old",
    windowsVersion,
    "-Target",
    asset.Version,
    "-PackageName",
    asset.FileName,
    "-Digest",
    asset.SHA256,
    "-Bytes",
    String(asset.Size),
    "-Shape",
    String(asset.RollbackShape),
    "-ParentId",
    String(process.pid),
  ].join(" ");
  // Bun.spawn({ detached: true }) passes DETACHED_PROCESS (no console -> powershell.exe 5.1 exits 0 immediately),
  // while non-detached Bun.spawn terminates the watcher when the supervisor exits for Update.exe.
  // Start-Process -WindowStyle Hidden detaches with a hidden console so the watcher survives supervisor exit.
  const launch = Bun.spawnSync(
    [
      powershell,
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-Command",
      "$p = Start-Process -FilePath $env:LIFE_PS -ArgumentList $env:LIFE_ARGS -WorkingDirectory $env:LIFE_CWD -WindowStyle Hidden -PassThru; [Console]::Out.Write($p.Id)",
    ],
    {
      env: {
        ...process.env,
        LIFE_ARGS: watcherArgs,
        LIFE_CWD: dir,
        LIFE_PS: powershell,
      },
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
      timeout: 30 * SECOND,
      windowsHide: true,
    }
  );
  const pidText = launch.stdout.toString().trim();
  const watcherPid = /^\d+$/u.test(pidText) ? Number.parseInt(pidText, 10) : 0;
  if (
    launch.exitCode !== 0 ||
    !Number.isSafeInteger(watcherPid) ||
    watcherPid <= 0
  ) {
    throw new Error(
      `Windows recovery failed to launch (exit ${String(launch.exitCode)}): ${launch.stderr.toString().trim()}`
    );
  }
  const until = realTime() + 300 * SECOND;
  while (isProcessAlive(watcherPid) && realTime() < until) {
    const t = transaction();
    if (
      t?.phase === "installing" &&
      "id" in t &&
      t.id === id &&
      t.watcher === watcherPid
    ) {
      return () =>
        isProcessAlive(watcherPid) && transaction()?.phase === "installing";
    }
    await Bun.sleep(250);
  }
  if (isProcessAlive(watcherPid)) {
    try {
      process.kill(watcherPid);
    } catch {
      // Watcher already exited.
    }
  }
  throw new Error("Windows recovery did not arm");
}
