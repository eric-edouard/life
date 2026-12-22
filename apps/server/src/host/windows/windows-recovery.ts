import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { realTime, SECOND } from "../../core/clock";
import { readJson, writeJson, writeWhole } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { reportParkedUpdate } from "../updates/host-update-report";
import { isParkedPhase } from "../updates/recovery-handshake";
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

interface Transaction {
  phase: string;
  target: string;
  old: string;
  id: string;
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
export function markRefused(asset: FeedAsset) {
  writeJsonRetried(join(dir, "refused.json"), {
    old: windowsVersion,
    target: asset.Version,
  });
}
export function outcome(folder = dir) {
  const t = transaction(folder);
  if (!t || ["updated", "rolledBack", "failed"].includes(t.phase)) {
    const failed = readSmall<{ old: string; target: string }>(
      join(folder, "refused.json")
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
      return windowsVersion === target
        ? { dataState: "verified", phase: t.phase, target }
        : undefined;
    }
    case "failed": {
      return "old" in t && windowsVersion === t.old
        ? { dataState: "untouched", phase: t.phase, target }
        : undefined;
    }
    case "rolledBack": {
      return "old" in t && windowsVersion === t.old
        ? { dataState: "restored", phase: t.phase, target }
        : undefined;
    }
    case "repairNeeded": {
      return {
        phase: "manual",
        stage: "recovering",
        target,
      };
    }
    case "manual": {
      return { phase: "manual", target };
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
        attemptId: "id" in t ? t.id : undefined,
        phase: "checking",
        ...(stageMap[t.phase] === undefined
          ? {}
          : { stage: stageMap[t.phase] }),
        target,
      };
    }
    default: {
      return { phase: "manual", target };
    }
  }
}

/**
 * Life runs again after a parked update (its admission passed): the journal joins its attempt's records, so the next
 * update is offered. Called only once admitted; until then the phone keeps showing that recovery needs attention.
 */
export function clearParkedUpdate(folder = dir): void {
  const t = transaction(folder);
  if (!t || !("id" in t) || !isParkedPhase(t.phase)) {
    return;
  }
  reportParkedUpdate(t, dirname(folder));
  if (t.old === windowsVersion) {
    // The previous version still runs: that release failed here, so it isn't offered again as if new.
    writeJsonRetried(join(folder, "refused.json"), {
      old: t.old,
      target: t.target,
    });
  }
  const attempt = join(folder, t.id);
  mkdirSync(attempt, { recursive: true });
  renameSync(
    join(folder, "transaction.json"),
    join(attempt, "transaction.json")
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
  const capabilities: ("check" | "retry" | "skip")[] = ["check"];
  if (
    "recoveryOfferId" in status &&
    typeof status.recoveryOfferId === "string"
  ) {
    capabilities.push("retry", "skip");
  } else if ("offerId" in status && typeof status.offerId === "string") {
    capabilities.push("skip");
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

const recoveryScript = join(dir, "recover-update.ps1");

/** Starts the recovery script on its own, outliving this supervisor, and returns its process id. */
function launchWatcher(watcherArgs: string): number {
  const powershell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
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
    const { mtimeMs } = lstatSync(join(dir, "transaction.json"));
    reportParkedUpdate({ id: `unreadable-${mtimeMs}` }, LIFE_STATE_DIR);
  }
  launchWatcher(
    `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${recoveryScript}"`
  );
}

export async function armRecovery(asset: FeedAsset) {
  if (!mayOffer(asset)) {
    throw new Error("Windows recovery unavailable");
  }
  rmSync(join(dir, "refused.json"), { force: true });
  const script = recoveryScript;
  if (script.includes('"')) {
    throw new Error("Invalid Windows recovery script path");
  }
  writeWhole(script, readFileSync(recovery));
  const id = crypto.randomUUID();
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
