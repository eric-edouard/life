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
  writeJson(join(dir, "refused.json"), {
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
    case "manual": {
      return { phase: t.phase, target };
    }
    case "prepared":
    case "installing":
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
  writeJson(join(dir, "status.json"), {
    ...status,
    platform: "windows",
    current: windowsVersion,
    at: realTime(),
  });
}

export function readDecision(id: string) {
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
  writeJson(join(dir, "helpers.json"), {
    id: t.id,
    at: realTime(),
    pid: process.pid,
    version: windowsVersion,
    helpers,
    complete,
    nightly,
  });
}

export async function armRecovery(asset: FeedAsset) {
  if (!mayOffer(asset)) {
    throw new Error("Windows recovery unavailable");
  }
  rmSync(join(dir, "refused.json"), { force: true });
  const script = join(dir, "recover-update.ps1");
  writeWhole(script, readFileSync(recovery));
  const id = crypto.randomUUID();
  const watcher = Bun.spawn(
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
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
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
    ],
    {
      cwd: dir,
      detached: true,
      windowsHide: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    }
  );
  const until = realTime() + 300 * SECOND;
  while (watcher.exitCode === null && realTime() < until) {
    const t = transaction();
    if (
      t?.phase === "installing" &&
      "id" in t &&
      t.id === id &&
      t.watcher === watcher.pid
    ) {
      watcher.unref();
      return () =>
        watcher.exitCode === null && transaction()?.phase === "installing";
    }
    await Bun.sleep(250);
  }
  if (watcher.exitCode === null) {
    watcher.kill();
  }
  throw new Error("Windows recovery did not arm");
}
