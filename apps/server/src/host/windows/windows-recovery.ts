import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { MIN, realTime, SECOND } from "../../core/clock";
import { readJson, writeWhole } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import {
  powershellCommandOf,
  WINDOWS_POWERSHELL,
} from "../../core/windows-powershell";
import { isProcessAlive } from "../platform/children";
import { reportUnreadableUpdate } from "../updates/host-update-report";
import {
  hasNewerFailureRecord,
  isClearedFailureAttempt,
} from "../updates/host-update-status";
import { writeJsonRetried } from "../updates/parked-update";
import type { FeedAsset } from "./feed-asset";
import recovery from "./recover-update.ps1" with { type: "file" };

const local = process.env.LOCALAPPDATA ?? "";
const root = join(local, "LifeApp");
const current = join(root, "current");
const dir = join(LIFE_STATE_DIR, "host-update");
export const windowsVersion = process.env.LIFE_VERSION ?? "0.1.0";
const semver = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
const hex = /^[a-f0-9]{64}$/;
export const MIGRATION_STALL_LIMIT_MS = 120 * SECOND;

export function isRecoverableFullAsset(
  asset: FeedAsset,
  installedShape: string
) {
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
    hex.test(installedShape) &&
    hex.test(asset.RollbackShape?.toLowerCase() ?? "")
  );
}

/** Builds the exact PowerShell watcher argv used by `armRecovery`, carrying installed shape, target shape and protocol. */
export function recoveryWatcherArgsOf(input: {
  attemptId: string;
  installedShape: string;
  previousVersion: string;
  parentId: number;
  scriptPath: string;
  asset: FeedAsset;
}): string[] {
  const targetShape = input.asset.RollbackShape ?? input.installedShape;
  return [
    "-NoProfile",
    "-NonInteractive",
    "-WindowStyle",
    "Hidden",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    `"${input.scriptPath}"`,
    "-Attempt",
    input.attemptId,
    "-Old",
    input.previousVersion,
    "-Target",
    input.asset.Version,
    "-PackageName",
    input.asset.FileName,
    "-Digest",
    input.asset.SHA256,
    "-Bytes",
    String(input.asset.Size),
    "-Shape",
    input.installedShape,
    "-TargetShape",
    targetShape,
    "-RecoveryProtocol",
    "2",
    "-ParentId",
    String(input.parentId),
  ];
}

function readSmall<T>(file: string) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  return info?.isFile() === true && info.size <= 4096
    ? readJson<T>(file)
    : undefined;
}

export function takeDecision(folder: string, id: string, now: number) {
  const file = join(folder, `decision-${id}.json`);
  if (!existsSync(file)) {
    return undefined;
  }
  const d = readSmall<{
    offerId?: unknown;
    recoveryOfferId?: unknown;
    action?: unknown;
    at?: unknown;
  }>(file);
  rmSync(file);
  const action =
    d?.offerId === id &&
    (d.action === "update" || d.action === "later" || d.action === "skip")
      ? d.action
      : d?.recoveryOfferId === id &&
          (d.action === "retry" || d.action === "skip")
        ? d.action
        : undefined;
  if (
    d &&
    action !== undefined &&
    Object.keys(d).length === 3 &&
    typeof d.at === "number" &&
    Number.isSafeInteger(d.at) &&
    now >= d.at &&
    now - d.at < 60 * SECOND
  ) {
    return action;
  }
  return "invalid";
}

export function takeCancelDecision(
  folder: string,
  attemptId: string,
  now: number
): boolean {
  const file = join(folder, `decision-cancel-${attemptId}.json`);
  if (!existsSync(file)) {
    return false;
  }
  const d = readSmall<{
    attemptId?: unknown;
    action?: unknown;
    at?: unknown;
  }>(file);
  rmSync(file);
  return (
    d !== undefined &&
    d.attemptId === attemptId &&
    d.action === "cancel" &&
    Object.keys(d).length === 3 &&
    typeof d.at === "number" &&
    Number.isSafeInteger(d.at) &&
    now >= d.at &&
    now - d.at < 60 * SECOND
  );
}

interface Transaction {
  phase: string;
  target: string;
  old: string;
  id: string;
  start?: number;
  since?: number;
  shape?: string;
  targetShape?: string;
  watcher: number;
}
function transaction(folder = dir) {
  const file = join(folder, "transaction.json");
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
export function markRefused(
  asset: FeedAsset,
  attemptId?: string,
  at = realTime(),
  folder = dir
) {
  const file = join(folder, "refused.json");
  const existing = readSmall<{
    old?: string;
    target?: string;
    attemptId?: string;
    at?: number;
  }>(file);
  const preservedAt =
    attemptId !== undefined &&
    existing?.attemptId === attemptId &&
    typeof existing.at === "number"
      ? existing.at
      : at;
  writeJsonRetried(file, {
    ...(attemptId === undefined ? {} : { attemptId }),
    at: preservedAt,
    old: windowsVersion,
    // The safety copy or the hand-over could not be made: no installer ran.
    reason: "watcher",
    target: asset.Version,
  });
}
export function outcome(folder = dir) {
  const t = transaction(folder);
  if (!t || ["updated", "rolledBack", "failed"].includes(t.phase)) {
    const failed = readSmall<{
      old: string;
      target: string;
      attemptId?: string;
      at?: number;
      reason?: string;
    }>(join(folder, "refused.json"));
    if (failed?.old === windowsVersion && semver.test(failed.target)) {
      if (
        isClearedFailureAttempt(failed.attemptId, folder) ||
        hasNewerFailureRecord(failed.at, failed.attemptId, folder)
      ) {
        return undefined;
      }
      return {
        ...(failed.attemptId === undefined
          ? {}
          : { attemptId: failed.attemptId }),
        ...(typeof failed.at === "number" ? { at: failed.at } : {}),
        phase: "failed",
        ...(failed.reason === "watcher" ? { reason: "watcher" as const } : {}),
        target: failed.target,
      };
    }
  }
  if (!t) {
    return undefined;
  }
  const target = "target" in t ? t.target : undefined;
  const attemptId =
    "id" in t && typeof t.id === "string" && t.id.length > 0 ? t.id : undefined;
  const since =
    "since" in t && typeof t.since === "number"
      ? t.since
      : "start" in t && typeof t.start === "number"
        ? t.start
        : undefined;
  const meta = {
    ...(attemptId === undefined ? {} : { attemptId }),
    ...(since === undefined ? {} : { at: since }),
  };
  switch (t.phase) {
    case "updated": {
      if (hasNewerFailureRecord(since, attemptId, folder)) {
        return undefined;
      }
      return windowsVersion === target
        ? { ...meta, dataState: "verified", phase: t.phase, target }
        : undefined;
    }
    case "failed": {
      if (
        isClearedFailureAttempt(attemptId, folder) ||
        hasNewerFailureRecord(since, attemptId, folder)
      ) {
        return undefined;
      }
      return "old" in t && windowsVersion === t.old
        ? { ...meta, dataState: "untouched", phase: t.phase, target }
        : undefined;
    }
    case "rolledBack": {
      if (
        isClearedFailureAttempt(attemptId, folder) ||
        hasNewerFailureRecord(since, attemptId, folder)
      ) {
        return undefined;
      }
      return "old" in t && windowsVersion === t.old
        ? { ...meta, dataState: "restored", phase: t.phase, target }
        : undefined;
    }
    case "repairNeeded": {
      if (
        isClearedFailureAttempt(attemptId, folder) ||
        hasNewerFailureRecord(since, attemptId, folder)
      ) {
        return undefined;
      }
      return {
        ...meta,
        phase: "manual",
        stage: "recovering",
        target,
      };
    }
    case "manual": {
      if (
        isClearedFailureAttempt(attemptId, folder) ||
        hasNewerFailureRecord(since, attemptId, folder)
      ) {
        return undefined;
      }
      return { ...meta, phase: "manual", target };
    }
    case "prepared":
    case "installing":
    case "preflight":
    case "migrating":
    case "validating":
    case "restoring":
    case "restarting": {
      const stageMap: Record<string, string> = {
        migrating: "migrating",
        preflight: "preparing",
        restarting: "restarting",
        restoring: "recovering",
        validating: "verifying",
      };
      return {
        ...meta,
        phase: "checking",
        ...(stageMap[t.phase] === undefined
          ? {}
          : { stage: stageMap[t.phase] }),
        target,
      };
    }
    default: {
      return { ...meta, phase: "manual", target };
    }
  }
}

/**
 * Whether the new version already works while the recovery script still watches it: every helper runs, the connector
 * answers and no conversion is to come. For the phone's words alone: `outcome` keeps saying `checking`, which is what
 * bars a new offer and keeps the script's evidence written.
 */
export function isServingUpdate(folder = dir, now = realTime()): boolean {
  const t = transaction(folder);
  if (!t || !("id" in t) || t.target !== windowsVersion) {
    return false;
  }
  const isWithin = (at: number | undefined, span: number) =>
    at !== undefined && at <= now && now - at < span;
  const isPastConversion =
    t.phase === "validating" ||
    (t.phase === "preflight" &&
      t.targetShape === t.shape &&
      !existsSync(join(folder, t.id, "migration.json")));
  const helpers = readSmall<{
    at?: number;
    complete?: boolean;
    helpers?: Record<string, number>;
    id?: string;
    version?: string;
  }>(join(folder, "helpers.json"));
  const serving = readSmall<{ at?: number; pid?: number }>(
    join(folder, "serving.json")
  );
  return (
    isPastConversion &&
    helpers?.id === t.id &&
    helpers.version === windowsVersion &&
    helpers.complete === true &&
    isWithin(helpers.at, 15 * SECOND) &&
    serving?.pid !== undefined &&
    serving.pid === helpers.helpers?.gateway &&
    isWithin(serving.at, 25 * SECOND)
  );
}

/** Whether the recovery script holds an update now, and so starts Life itself: a journal whose script died doesn't. */
export function isRecoveryRunning(folder = dir): boolean {
  const t = transaction(folder);
  return (
    t !== undefined &&
    "watcher" in t &&
    outcome(folder)?.phase === "checking" &&
    isProcessAlive(t.watcher)
  );
}

let installedSize: number | undefined;
/** The installed app's size on disk; one process runs one install. */
const installedSizeOf = (): number =>
  (installedSize ??= readdirSync(current, {
    recursive: true,
    withFileTypes: true,
  }).reduce(
    (sum, entry) =>
      entry.isFile()
        ? sum + lstatSync(join(entry.parentPath, entry.name)).size
        : sum,
    0
  ));

export function mayOffer(asset: FeedAsset) {
  try {
    if (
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
    // What `recover-update.ps1` asks for once the package is downloaded: refused there, Life would quit for nothing.
    const packages = existsSync(join(root, "packages", asset.FileName)) ? 1 : 2;
    if (
      disk.bavail * disk.bsize <
      installedSizeOf() * 3 + asset.Size * packages
    ) {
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

export function publishWindows(status: object, folder = dir) {
  const capabilities: ("cancel" | "check" | "retry" | "skip")[] = ["check"];
  if (
    "recoveryOfferId" in status &&
    typeof status.recoveryOfferId === "string"
  ) {
    capabilities.push("retry", "skip");
  } else if ("offerId" in status && typeof status.offerId === "string") {
    capabilities.push("skip");
  } else if (
    "phase" in status &&
    (status.phase === "waiting" || status.phase === "downloading") &&
    "attemptId" in status &&
    typeof status.attemptId === "string"
  ) {
    capabilities.push("cancel");
  }
  writeJsonRetried(join(folder, "status.json"), {
    capabilities,
    ...status,
    platform: "windows",
    current: windowsVersion,
    at: realTime(),
  });
}

export function readHostUpdateDecision(id: string) {
  return takeDecision(dir, id, realTime());
}

export function readHostUpdateCancel(attemptId: string) {
  return takeCancelDecision(dir, attemptId, realTime());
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

const recoveryScript = join(dir, "recover-update.ps1");

/** Starts the recovery script on its own, outliving this supervisor, and returns its process id. */
function launchWatcher(watcherArgs: string): number {
  // Bun.spawn({ detached: true }) passes DETACHED_PROCESS (no console -> powershell.exe 5.1 exits 0 immediately),
  // while non-detached Bun.spawn terminates the watcher when the supervisor exits for Update.exe.
  // Start-Process -WindowStyle Hidden detaches with a hidden console so the watcher survives supervisor exit.
  const launch = Bun.spawnSync(
    powershellCommandOf(
      "$p = Start-Process -FilePath $env:LIFE_PS -ArgumentList $env:LIFE_ARGS -WorkingDirectory $env:LIFE_CWD -WindowStyle Hidden -PassThru; [Console]::Out.Write($p.Id)",
      ["-WindowStyle", "Hidden"]
    ),
    {
      env: {
        ...process.env,
        LIFE_ARGS: watcherArgs,
        LIFE_CWD: dir,
        LIFE_PS: WINDOWS_POWERSHELL,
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
  return watcherPid;
}

/**
 * An update whose watcher died (its login entry turned off, a power cut) is picked up again at Life's start. The
 * script's own lock makes a second watcher exit at once; it also moves an unreadable journal aside.
 */
export function resumeRecovery(): void {
  const t = transaction();
  if (
    !t ||
    !existsSync(recoveryScript) ||
    ("id" in t && outcome()?.phase !== "checking")
  ) {
    return;
  }
  if (!("id" in t)) {
    reportUnreadableUpdate("transaction.json", LIFE_STATE_DIR);
  }
  launchWatcher(
    `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${recoveryScript}"`
  );
}

/**
 * How long the safety copy may take before the installer runs: it reads the whole app three times, and a slow disk or a
 * virus scan can take it past 5 minutes on every try. A script that fails exits by itself, so this only ends one that hangs.
 */
export const ARM_LIMIT_MS = 30 * MIN;

/** Whether the recovery script armed, waiting while it lives. */
export async function untilArmed(
  isAlive: () => boolean,
  isArmed: () => boolean,
  now = realTime,
  sleep: (ms: number) => Promise<void> = Bun.sleep
): Promise<boolean> {
  const until = now() + ARM_LIMIT_MS;
  while (isAlive() && now() < until) {
    if (isArmed()) {
      return true;
    }
    await sleep(250);
  }
  return false;
}

export async function armRecovery(
  asset: FeedAsset,
  attemptId: string = crypto.randomUUID()
) {
  if (!mayOffer(asset)) {
    throw new Error("Windows recovery unavailable");
  }
  rmSync(join(dir, "refused.json"), { force: true });
  const script = recoveryScript;
  if (script.includes('"')) {
    throw new Error("Invalid Windows recovery script path");
  }
  writeWhole(script, readFileSync(recovery));
  const id = attemptId;
  const installedShape = readFileSync(
    join(current, "resources", "rollback-shape.txt"),
    "utf-8"
  ).trim();
  const watcherArgs = recoveryWatcherArgsOf({
    asset,
    attemptId: id,
    installedShape,
    previousVersion: windowsVersion,
    parentId: process.pid,
    scriptPath: script,
  }).join(" ");
  const watcherPid = launchWatcher(watcherArgs);
  const isArmed = () => {
    const t = transaction();
    return (
      t?.phase === "installing" &&
      "id" in t &&
      t.id === id &&
      t.watcher === watcherPid
    );
  };
  if (await untilArmed(() => isProcessAlive(watcherPid), isArmed)) {
    return () =>
      isProcessAlive(watcherPid) && transaction()?.phase === "installing";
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
