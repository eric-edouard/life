import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join, win32 } from "node:path";

import { sliceWellFormedOf } from "../../core/clip-words";
import { HOUR, MIN, realTime, SECOND } from "../../core/clock";
import { isWindowsRenameBusy } from "../../core/files";
import { sha256Of } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { exec } from "../../core/proc";
import { powershellCommandOf } from "../../core/windows-powershell";
import {
  isUpdateChecksAllowed,
  isUpdateDownloadsAllowed,
} from "../health/update-checks-policy";
import {
  clearLastFailureOnSuccess,
  markFailureCleared,
  recordTerminalFailure,
  takeHostUpdateCheck,
} from "../updates/host-update-status";
import type { FeedAsset } from "./feed-asset";
import type { TrayUpdate } from "./tray";
import {
  armRecovery,
  isServingUpdate,
  markRefused,
  mayOffer,
  outcome,
  publishWindows,
  readHostUpdateCancel,
  readHostUpdateDecision,
} from "./windows-recovery";

/** Closed host busy reasons published while waiting to install an accepted update. */
export type HostUpdateBusyReason =
  | "import"
  | "liveVoice"
  | "nightly"
  | "ownerStep"
  | "recoveryKey"
  | "voice";

/** Closed failure reasons published when an update attempt fails. */
export type HostUpdateFailureReason =
  | "busy_timeout"
  | "disk_space"
  | "download"
  | "permission"
  | "signature"
  | "unknown";

/** Velopack's package id: never `Life`, whose uninstall deletes `%LOCALAPPDATA%\Life`, which holds his data. */
export const PACKAGE_ID = "LifeApp";
/** The feed's name in the release (`scripts/packaging/windows.ts` packs it there). */
export const FEED_FILE = "releases.win.json";
const FEED_TIMEOUT_MS = 30 * SECOND;
/** How long a download may bring nothing before it fails. The whole file has no limit: a slow connection finishes. */
const DOWNLOAD_SILENCE_MS = MIN;
const MAX_VERSION_LEN = 32;
const MAX_NOTES_CHARS = 2000;
const MAX_NOTES_LINES = 40;
const SAFE_VERSION = /^\d+(?:\.\d+){1,3}$/;

const isStrippedControlCode = (code: number): boolean =>
  (code < 0x20 && code !== 0x0a && code !== 0x09) ||
  (code >= 0x7f && code <= 0x9f);

const stripControlChars = (text: string): string => {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (!isStrippedControlCode(code)) {
      out += text[i];
    }
  }
  return out;
};

/** Only a single safe package basename (non-empty, no `..`, no `/` or `\`, matching basename on POSIX and Windows). */
const isSafePackageFileName = (name: string): boolean =>
  /^[a-zA-Z0-9._-]+\.nupkg$/.test(name) &&
  name !== "." &&
  !name.includes("..") &&
  !name.includes("/") &&
  !name.includes("\\") &&
  !name.includes("\0") &&
  basename(name) === name &&
  win32.basename(name) === name;

/** A Velopack release version: 2 to 4 dotted integer parts, bounded so untrusted feed text never reaches the UI. */
export const isSafeVersion = (version: unknown): version is string =>
  typeof version === "string" &&
  version.length <= MAX_VERSION_LEN &&
  SAFE_VERSION.test(version);

/** Untrusted feed `ReleaseNotes` turned into bounded plain text, or undefined when missing, non-string or blank. */
export function releaseNotesOf(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const cleaned = stripControlChars(
    raw.toWellFormed().replaceAll(/\r\n?/gu, "\n")
  )
    .replaceAll("\t", "  ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
  if (cleaned.length === 0) {
    return undefined;
  }
  const lines = cleaned.split("\n");
  const capped = lines.slice(0, MAX_NOTES_LINES);
  const kept: string[] = [];
  let total = 0;
  for (const line of capped) {
    const added = kept.length === 0 ? line.length : line.length + 1;
    if (total + added > MAX_NOTES_CHARS) {
      break;
    }
    kept.push(line);
    total += added;
  }
  if (kept.length > 0) {
    const joined = kept.join("\n").trimEnd();
    if (
      lines.length > MAX_NOTES_LINES &&
      kept.length === MAX_NOTES_LINES &&
      joined.length + 1 <= MAX_NOTES_CHARS
    ) {
      return `${joined}…`;
    }
    return joined;
  }
  // Single first line exceeds MAX_NOTES_CHARS: fall back to well-formed slice.
  return `${sliceWellFormedOf(lines[0] ?? cleaned, MAX_NOTES_CHARS - 1).trimEnd()}…`;
}

/** Whether `a` is a higher version than `b`, part by part: Velopack's feed carries no prerelease. */
export function isNewerVersion(a: string, b: string) {
  const parts = (v: string) =>
    v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [theirs, ours] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(theirs.length, ours.length); i += 1) {
    if ((theirs[i] ?? 0) !== (ours[i] ?? 0)) {
      return (theirs[i] ?? 0) > (ours[i] ?? 0);
    }
  }
  return false;
}

/** The newest Full package of `assets` above `current`, or none: a Delta needs the package it patches already here. */
export const newestUpdateOf = (current: string, assets: FeedAsset[]) =>
  assets
    .filter(
      (a) =>
        a.Type === "Full" &&
        isSafeVersion(a.Version) &&
        isNewerVersion(a.Version, current)
    )
    .reduce<FeedAsset | undefined>(
      (best, a) =>
        best && !isNewerVersion(a.Version, best.Version) ? best : a,
      undefined
    );

/**
 * Where the feed is: `LIFE_UPDATE_FEED`, a local folder holding the feed and its packages (tests, `docs/operations.md`),
 * else `LIFE_UPDATE_FEED_URL`, the release's own, which `scripts/packaging/windows.ts` bakes into the exe (nothing sets it on his PC).
 */
export const updateFeed = () =>
  process.env.LIFE_UPDATE_FEED ?? process.env.LIFE_UPDATE_FEED_URL;

/** A file of the feed's own folder: a local folder as a path, the release as the address beside its feed. */
const inFeed = (source: string, name: string) =>
  source.includes("://") ? new URL(name, source).href : join(source, name);

const isFeedAsset = (value: unknown): value is FeedAsset =>
  typeof value === "object" &&
  value !== null &&
  "FileName" in value &&
  typeof value.FileName === "string" &&
  "PackageId" in value &&
  typeof value.PackageId === "string" &&
  "SHA256" in value &&
  typeof value.SHA256 === "string" &&
  "Size" in value &&
  typeof value.Size === "number" &&
  "Type" in value &&
  typeof value.Type === "string" &&
  "Version" in value &&
  typeof value.Version === "string";

/** The feed's assets, read from that folder or over the network. */
export async function readFeed(source: string) {
  const at = inFeed(source, FEED_FILE);
  let text: string;
  if (at.includes("://")) {
    const res = await fetch(at, {
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`${at}: ${res.status}`);
    }
    text = await res.text();
  } else {
    text = await readFile(at, "utf-8");
  }
  const parsed: unknown = JSON.parse(text);
  const rawAssets =
    typeof parsed === "object" && parsed !== null && "Assets" in parsed
      ? parsed.Assets
      : undefined;
  return Array.isArray(rawAssets)
    ? rawAssets.filter(
        (a): a is FeedAsset => isFeedAsset(a) && a.PackageId === PACKAGE_ID
      )
    : [];
}

/** The package at `from` into `file` as it comes, never more than one chunk past the `size` it should have. */
async function download(
  from: string,
  file: string,
  size: number,
  silenceMs: number,
  cancelled: AbortSignal
) {
  const silence = new AbortController();
  const timer = setTimeout(() => {
    silence.abort(new Error(`${from}: nothing arrived for ${silenceMs} ms`));
  }, silenceMs);
  try {
    const res = await fetch(from, {
      signal: AbortSignal.any([silence.signal, cancelled]),
    });
    if (!(res.ok && res.body)) {
      throw new Error(`${from}: ${res.status}`);
    }
    const out = await open(file, "w");
    try {
      let written = 0;
      for await (const chunk of res.body) {
        timer.refresh();
        await out.writeFile(chunk);
        written += chunk.byteLength;
        if (written > size) {
          break;
        }
      }
    } finally {
      await out.close();
    }
  } finally {
    clearTimeout(timer);
  }
}

/** A download under way: never a package's own name, so one cut short is never taken for a package. */
const PARTIAL_FILE = "download.partial";

/** Windows refuses a rename while something (its virus scan) still reads the file: tried again for 3 seconds. */
async function renameOnceFree(from: string, to: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt >= 5 || !isWindowsRenameBusy(error)) {
        throw error;
      }
      await Bun.sleep(300 * attempt);
    }
  }
}

/** Whether `file` is the package the feed names, by its size and sha256. */
const isPackageOf = async (asset: FeedAsset, file: string) =>
  statSync(file, { throwIfNoEntry: false })?.size === asset.Size &&
  (await sha256Of(file)) === asset.SHA256.toLowerCase();

/**
 * `asset`'s package into `packages` (Velopack's own folder), copied from the feed's folder or downloaded beside it. It
 * takes its own name only once its sha256 and size are checked: a file that is not the one the feed names is removed and
 * refused, never installed. One that is there already (`updateDownloads`) is checked again and not downloaded twice. One
 * at a time (`updateLoopOf`): they share the partial file.
 */
export async function downloadUpdate(
  asset: FeedAsset,
  source: string,
  packages: string,
  cancelled = new AbortController().signal,
  silenceMs = DOWNLOAD_SILENCE_MS
): Promise<string> {
  if (!isSafePackageFileName(asset.FileName)) {
    throw new Error(`unsafe package file name: ${asset.FileName}`);
  }
  const file = join(packages, asset.FileName);
  const partial = join(packages, PARTIAL_FILE);
  const from = inFeed(source, asset.FileName);
  if (await isPackageOf(asset, file)) {
    return file;
  }
  await mkdir(packages, { recursive: true });
  // One a crash left.
  await rm(partial, { force: true });
  try {
    await (from.includes("://")
      ? download(from, partial, asset.Size, silenceMs, cancelled)
      : copyFile(from, partial));
    const { size } = statSync(partial);
    const sum = await sha256Of(partial);
    if (size !== asset.Size || sum !== asset.SHA256.toLowerCase()) {
      throw new Error(
        `${asset.FileName} is not the file the feed names (${size} bytes, ${sum})`
      );
    }
    cancelled.throwIfAborted();
    await renameOnceFree(partial, file);
    return file;
  } catch (error) {
    // Best effort: the next download clears it, and the reason it failed is what matters.
    await rm(partial, { force: true }).catch((left: unknown) => {
      log("run.error", { ...errorOf(left), step: "windows-update.partial" });
    });
    throw error;
  }
}

/**
 * Where Velopack installed Life (`%LOCALAPPDATA%\LifeApp`), or none when it did not install it: its `Update.exe` sits two
 * folders above the exe (`current\life.exe`). A checkout or a copied exe is updated by hand, never by this.
 */
export const velopackRoot = (exe = process.execPath) => {
  const root = dirname(dirname(exe));
  return existsSync(join(root, "Update.exe")) ? root : undefined;
};

/**
 * `Update.exe` applies `file` once this supervisor is gone: detached, waiting on its parent (`--wait`) and starting the
 * new `life.exe` itself. `--wait` (not `--waitPid`) is required on Velopack 1.2.161: `wait_for_parent_to_exit` opens the
 * parent with `PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION` and checks start times against PID reuse, whereas
 * `wait_for_pid_to_exit` opens `PROCESS_SYNCHRONIZE` alone so `GetExitCodeProcess` fails with `Access is denied` after
 * the wait finishes. The supervisor calls this with every child already stopped and exits right after (`supervise.ts`'s `quitOf`).
 */
export function applyUpdate(
  packageFile: string,
  root: string,
  spawn: (cmd: string[]) => { unref: () => void } = (cmd) =>
    Bun.spawn(cmd, {
      detached: true,
      stderr: "ignore",
      stdin: "ignore",
      stdout: "ignore",
      windowsHide: true,
    })
) {
  spawn([
    join(root, "Update.exe"),
    "apply",
    "--wait",
    "--package",
    packageFile,
  ]).unref();
}

/**
 * How long the supervisor outlives the hand-off: `Update.exe` usually opens its parent handle within a second (its log),
 * took 5 on a busy PC, and took ~17 on a busy Windows runner (run 53259644848); exiting before it can open it makes
 * `OpenProcess` fail with `ERROR_INVALID_PARAMETER` instead of waiting cleanly. Both `Update.exe` and the recovery
 * script wait 60 s at most, so 25 s stays well under that. Past this, a late `Update.exe` still stops whatever runs
 * from its folder before it replaces it.
 */
export const HANDOFF_GRACE_MS = 25 * SECOND;

/** The version Life reports when the build names none (`LIFE_VERSION`): one place, for the update's look and the build. */
export const DEFAULT_VERSION = "0.1.0";

/** User-facing verification failure shown in the tray prompt when SHA256, size or package name fails. */
export const UPDATE_VERIFY_ERROR =
  "The update package failed verification. Nothing was installed.";
/** User-facing download failure shown in the tray prompt when fetching or copying the package fails. */
export const UPDATE_DOWNLOAD_ERROR =
  "Couldn't download the update. Try again later.";

/** The package isn't the one the feed names. */
const isUnverified = (error: unknown): boolean => {
  const text = error instanceof Error ? error.message : String(error);
  return (
    text.includes("is not the file the feed names") ||
    text.includes("unsafe package file name")
  );
};

export const updateErrorMessageOf = (error: unknown): string =>
  isUnverified(error) ? UPDATE_VERIFY_ERROR : UPDATE_DOWNLOAD_ERROR;

export const updateFailureReasonOf = (
  error: unknown
): HostUpdateFailureReason => {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  const text = (
    error instanceof Error ? error.message : String(error)
  ).toLowerCase();
  if (
    code === "ENOSPC" ||
    text.includes("enospc") ||
    text.includes("no space") ||
    text.includes("disk full")
  ) {
    return "disk_space";
  }
  if (
    code === "EACCES" ||
    code === "EPERM" ||
    text.includes("access is denied") ||
    text.includes("permission denied")
  ) {
    return "permission";
  }
  return isUnverified(error) ? "signature" : "download";
};

/** What the update loop does to this PC: a test gives its own, so a tick installs nothing and reaches no feed. */
export interface UpdateMachine {
  /**
   * The newest Full asset above the installed version, or none: no feed, `updateChecks` off, or Velopack did not
   * install Life. Does not download any package; throws on feed/network errors so existing offers stay intact.
   */
  check: () => Promise<FeedAsset | undefined>;
  takeCheck?: () => boolean;
  phone?: {
    enabled: () => boolean;
    eligible: typeof mayOffer;
    result: typeof outcome;
    isServing?: typeof isServingUpdate;
    publish: typeof publishWindows;
    take: typeof readHostUpdateDecision;
    takeCancel?: typeof readHostUpdateCancel;
    arm: typeof armRecovery;
    refused: typeof markRefused;
    recordFailure?: typeof recordTerminalFailure;
    clearLastFailure?: typeof clearLastFailureOnSuccess;
    markFailureCleared?: typeof markFailureCleared;
  };
  /**
   * Downloads and verifies `asset` into Velopack's `packages` folder; called only after acceptance for that version, and
   * never while another runs. `cancelled` ends it.
   */
  download: (asset: FeedAsset, cancelled: AbortSignal) => Promise<string>;
  /** His `updateDownloads` switch, whether this network is free to use now, and how a package he won't install goes. */
  ahead?: {
    enabled: () => boolean;
    isFreeNetwork: () => Promise<boolean>;
    remove: (file: string) => Promise<void>;
  };
  /**
   * The hand-off of `file` to `Update.exe`, run by Quit once every child has stopped; none where Velopack did not install
   * Life, so the package is kept.
   */
  handoffOf: (file: string) => (() => Promise<void>) | undefined;
}

/** Checks the release feed without downloading any package: none if not Velopack-installed, no feed, or `updateChecks` is off. */
export async function checkForUpdate({
  current = process.env.LIFE_VERSION ?? DEFAULT_VERSION,
  read = readFeed,
  root = velopackRoot(),
  source = updateFeed(),
  updateChecks = isUpdateChecksAllowed(),
}: {
  current?: string;
  read?: typeof readFeed;
  root?: string;
  source?: string;
  updateChecks?: boolean;
} = {}): Promise<FeedAsset | undefined> {
  if (root === undefined || source === undefined || updateChecks === false) {
    return undefined;
  }
  return newestUpdateOf(current, await read(source));
}

/** Downloads and verifies an accepted asset into Velopack's `packages` folder. */
export const downloadAcceptedUpdate = async (
  asset: FeedAsset,
  cancelled: AbortSignal
): Promise<string> => {
  const root = velopackRoot();
  const source = updateFeed();
  if (root === undefined || source === undefined) {
    throw new Error("Windows update feed or Velopack install is unavailable");
  }
  return await downloadUpdate(asset, source, join(root, "packages"), cancelled);
};

/**
 * Whether the network's cost and roaming, as Windows tells them, leave a download free: a phone's hotspot, a data plan or
 * no answer waits. Windows knows no cost for some wired networks, and its guidance is to treat those as free. Pure.
 */
export const isFreeCost = (answer: string): boolean =>
  ["Unknown False", "Unrestricted False"].includes(answer.trim());

export const isFreeNetwork = async () =>
  isFreeCost(
    (
      await exec(
        powershellCommandOf(
          "$cost = [Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]::GetInternetConnectionProfile().GetConnectionCost(); [string]$cost.NetworkCostType + ' ' + $cost.Roaming"
        ),
        { timeout: 20 * SECOND }
      )
    ).stdout
  );

/** `downloadAcceptedUpdate`'s package handed to `Update.exe`, where Velopack installed Life, the supervisor still there for it to wait on. */
export const handoffToVelopack = (file: string) => {
  const root = velopackRoot();
  return root === undefined
    ? undefined
    : async () => {
        applyUpdate(file, root);
        await Bun.sleep(HANDOFF_GRACE_MS);
      };
};

/** How often the supervisor looks for a Velopack update: six hours. */
export const UPDATE_MINUTES = (6 * HOUR) / MIN;

/** How long a download ahead that failed, or met a limited network, rests before the next try. */
export { HOUR as AHEAD_REST_MS } from "../../core/clock";

export interface ActiveOffer {
  asset: FeedAsset;
  attemptId?: string;
  deferred: boolean;
  error?: string;
  failedAt?: number;
  notes?: string;
  prompt: number;
  readyFile?: string;
  reason?: HostUpdateBusyReason | HostUpdateFailureReason;
  requiredBytes?: number;
  offerId?: string;
  recoveryOfferId?: string;
  remote?: boolean;
  stageAt?: number;
  state: TrayUpdate["state"];
}

export type PhoneUpdateResult = ReturnType<
  NonNullable<UpdateMachine["phone"]>["result"]
>;

/** Records a terminal update outcome (`updated`, `failed`, `rolledBack`, `manual`) into host-update-status. */
export function syncPhoneUpdateOutcome(
  phone: NonNullable<UpdateMachine["phone"]>,
  rawResult: PhoneUpdateResult
): void {
  if (rawResult?.phase === "updated") {
    if (rawResult.at !== undefined) {
      phone.clearLastFailure?.(undefined, rawResult.at);
    }
    return;
  }
  if (
    rawResult &&
    (rawResult.phase === "failed" ||
      rawResult.phase === "rolledBack" ||
      rawResult.phase === "manual") &&
    rawResult.attemptId !== undefined
  ) {
    const rawDataState =
      "dataState" in rawResult ? rawResult.dataState : undefined;
    phone.recordFailure?.({
      at: rawResult.at ?? realTime(),
      attemptId: rawResult.attemptId,
      ...(rawDataState === undefined ? {} : { dataState: rawDataState }),
      phase: rawResult.phase,
      ...("reason" in rawResult ? { reason: rawResult.reason } : {}),
      ...(rawResult.target === undefined ? {} : { target: rawResult.target }),
    });
  }
}

/** Publishes a non-available active offer (`downloading`, `waiting_idle`, or `error`) to the phone status file. */
export function publishNonAvailableOffer(
  phone: NonNullable<UpdateMachine["phone"]>,
  active: ActiveOffer & { state: "downloading" | "waiting_idle" | "error" },
  lastCheckedAt: number | undefined,
  busyReason?: () => HostUpdateBusyReason | undefined
): void {
  const target = active.asset.Version;
  const waitingReason =
    active.state === "waiting_idle" ? busyReason?.() : undefined;
  const reason =
    active.state === "waiting_idle"
      ? waitingReason
      : active.state === "error"
        ? (active.reason ?? "unknown")
        : undefined;
  phone.publish({
    target,
    notes: active.notes,
    ...(active.attemptId === undefined ? {} : { attemptId: active.attemptId }),
    ...(active.stageAt === undefined ? {} : { stageAt: active.stageAt }),
    ...(reason === undefined ? {} : { reason }),
    ...(active.state === "error" ? { dataState: "untouched" } : {}),
    ...(active.state === "error" && active.requiredBytes !== undefined
      ? { requiredBytes: active.requiredBytes }
      : {}),
    ...(active.state === "error" && active.recoveryOfferId !== undefined
      ? { recoveryOfferId: active.recoveryOfferId }
      : {}),
    ...(active.state === "downloading" || active.state === "waiting_idle"
      ? { capabilities: ["check", "cancel"] as const }
      : {}),
    ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
    phase: {
      error: "failed",
      waiting_idle: "waiting",
      downloading: "downloading",
    }[active.state],
  });
}

/** Default production `UpdateMachine` wired to Velopack and the host-update status files. */
export const defaultUpdateMachineOf = (): UpdateMachine => ({
  check: () => checkForUpdate(),
  takeCheck: takeHostUpdateCheck,
  phone: {
    enabled: () => isUpdateChecksAllowed(),
    eligible: mayOffer,
    result: outcome,
    isServing: isServingUpdate,
    publish: publishWindows,
    take: readHostUpdateDecision,
    takeCancel: readHostUpdateCancel,
    arm: armRecovery,
    refused: markRefused,
    recordFailure: recordTerminalFailure,
    clearLastFailure: clearLastFailureOnSuccess,
    markFailureCleared,
  },
  download: downloadAcceptedUpdate,
  ahead: {
    enabled: isUpdateDownloadsAllowed,
    isFreeNetwork,
    remove: async (file) => await rm(file, { force: true }),
  },
  handoffOf: handoffToVelopack,
});

/**
 * Whether the last update still bars `version`: one under way bars all. A parked one is over and nothing watches it
 * any more, so a release newer than the one that failed may repair it, at the computer alone (`mayOffer` stays false).
 */
export const isUpdateBarred = (
  result: PhoneUpdateResult,
  version: string
): boolean =>
  result?.phase === "checking" ||
  (result?.phase === "manual" &&
    (result.target === undefined || !isNewerVersion(version, result.target)));

export const isSameOfferVersionChanged = (
  existing: ActiveOffer,
  asset: ActiveOffer["asset"],
  notes: string | undefined,
  shouldRemind: boolean
): boolean =>
  existing.asset.RollbackShape !== asset.RollbackShape ||
  shouldRemind ||
  existing.notes !== notes ||
  existing.asset.SHA256 !== asset.SHA256 ||
  existing.asset.Size !== asset.Size ||
  existing.asset.FileName !== asset.FileName;

export const trayUpdateOf = (
  offer: ActiveOffer | undefined
): TrayUpdate | undefined =>
  offer === undefined
    ? undefined
    : {
        ...(offer.error === undefined ? {} : { error: offer.error }),
        ...(offer.notes === undefined ? {} : { notes: offer.notes }),
        prompt: offer.prompt,
        state: offer.state,
        version: offer.asset.Version,
      };
