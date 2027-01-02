import { randomBytes } from "node:crypto";
import {
  closeSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { dirname, join } from "node:path";

import { clock, MIN } from "./clock";
import { LIFE_PROCESSES } from "./life-processes";
import type { LifeServiceName as Service } from "./life-processes";
import { LIFE_STATE_DIR, real } from "./paths";
import { MACHINE_DIR, runAheadOfOtherWork } from "./platform";
import { readProcessStart } from "./process-start";
import { errorCodeOf } from "./thrown-error";

// Lock files: one process holds each, its pid on the first line, an optional note on the second, and its unique owner
// token on the third. Memory's lock (`locked`, memory-lock.ts) and the services' (`hold`): one Life per Mac.

const PID = /^[1-9]\d*$/;
/** Largest 32-bit signed POSIX `pid_t`: guards `process.kill` against integer wrap-around. */
const MAX_PID = 2_147_483_647;
/** How much later than its lock file's mtime a holder may seem to start and still be its writer: clock and timestamp grain. */
// shortcut: both are wall clock, so a backward clock step over 2 s between a start and its lock write makes a live
// holder look like a reused pid; widen it if a time sync at login ever shows that (a wider slack strands quick restarts).
const WRITER_START_SLACK_MS = 2000;

interface LockRecord {
  note: string;
  owner: string;
  pid: string;
  since: Date;
}

/** Reads a lock file's stat and fields from one descriptor; null when missing or unreadable. */
function readLockRaw(path: string): LockRecord | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const since = fstatSync(fd).mtime;
    const [pid = "", note = "", owner = ""] = readFileSync(fd, "utf8").split(
      "\n"
    );
    return { note, owner, pid, since };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether a parsed lock record belongs to a live process started since boot that could have written it: a process
 * started after the file was written holds a reused pid (Windows reuses them fast, and `taskkill /F` leaves the file).
 * Where the start is unknown (Linux, access refused), any live pid counts, as before.
 */
function isLiveLock(record: LockRecord): boolean {
  if (!PID.test(record.pid)) {
    return false;
  }
  const n = Number(record.pid);
  if (!Number.isSafeInteger(n) || n > MAX_PID) {
    return false;
  }
  try {
    process.kill(n, 0);
  } catch {
    return false;
  }
  const started = readProcessStart(n);
  if (
    started !== undefined &&
    started > record.since.getTime() + WRITER_START_SLACK_MS
  ) {
    return false;
  }
  // ponytail: the lock's real mtime and boot time against the clock.
  return record.since.getTime() >= clock().getTime() - uptime() * 1000;
}

/**
 * Who holds the lock file `path`: its pid, since when and its note; null when none does (no file, an empty or corrupt
 * file, a dead pid, or a lock from before the boot: pids are reused).
 */
export function held(path: string) {
  const record = readLockRaw(path);
  if (!(record && isLiveLock(record))) {
    return null;
  }
  return { note: record.note, pid: record.pid, since: record.since };
}

function tryLink(temp: string, target: string): "exists" | "error" | "linked" {
  try {
    linkSync(temp, target);
    return "linked";
  } catch (e) {
    return errorCodeOf(e) === "EEXIST" ? "exists" : "error";
  }
}

/**
 * Reaps a stale `path` under a single-winner sibling reap lock and links `temp` into place: concurrent contenders never
 * unlink a fresh winner's lock.
 */
function takeOverStale(temp: string, path: string, owner: string): boolean {
  const reap = `${path}.reap.lock`;
  let gotReap = tryLink(temp, reap);
  if (gotReap === "exists") {
    if (held(reap)) {
      return false;
    }
    const reapTomb = `${reap}.${process.pid}.${owner}.stale.tmp`;
    let renamed = false;
    try {
      renameSync(reap, reapTomb);
      renamed = true;
      if (held(reapTomb)) {
        tryLink(reapTomb, reap);
        return false;
      }
    } catch {
      // Another contender already moved or cleared the stale reap lock.
    } finally {
      if (renamed) {
        rmSync(reapTomb, { force: true });
      }
    }
    gotReap = tryLink(temp, reap);
  }
  if (gotReap !== "linked") {
    return false;
  }
  try {
    // One read: a stale file stays until we move it (only the reap lock's holder does), but a free path
    // can be taken at any instant, so nothing is moved that wasn't read here.
    const record = readLockRaw(path);
    if (record && isLiveLock(record)) {
      return false;
    }
    if (record) {
      const tomb = `${path}.${process.pid}.${owner}.stale.tmp`;
      try {
        renameSync(path, tomb);
        rmSync(tomb, { force: true });
      } catch (e) {
        if (errorCodeOf(e) !== "ENOENT") {
          return false;
        }
      }
    }
    return tryLink(temp, path) === "linked";
  } finally {
    releasePath(reap, owner);
  }
}

/**
 * Publishes a populated lock file at `path` atomically (unique sibling temp file + hard link, never leaving a 0-byte
 * lock on crash) and returns its unique owner token, or null when another live holder keeps it.
 */
export function takeOwned(path: string, note?: string): string | null {
  const owner = randomBytes(12).toString("hex");
  const temp = `${path}.${process.pid}.${owner}.tmp`;
  const cleanNote = (note ?? "").replaceAll(/[\r\n]+/g, " ");
  try {
    writeFileSync(temp, [String(process.pid), cleanNote, owner].join("\n"), {
      flag: "wx",
    });
  } catch {
    return null;
  }
  try {
    const first = tryLink(temp, path);
    if (first === "linked") {
      return owner;
    }
    if (first === "error" || held(path)) {
      return null;
    }
    return takeOverStale(temp, path, owner) ? owner : null;
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Releases `path` only when it still belongs to this process (and, when `owner` is given, to that exact acquisition):
 * a stale holder can never delete a newer holder's lock.
 */
export function releasePath(path: string, owner?: string): boolean {
  const current = readLockRaw(path);
  if (!current || current.pid !== String(process.pid)) {
    return false;
  }
  if (owner !== undefined && current.owner !== owner) {
    return false;
  }
  rmSync(path, { force: true });
  return true;
}

export const SERVICES = LIFE_PROCESSES.filter((p) => p.isService).map(
  (p) => p.name
);
/** A service's lock: one per Mac, so two installs never run the same service at once (two archivers, two gateways, two
 * watchers, two agent services). */
export const serviceLock = (name: Service) => join(MACHINE_DIR, `${name}.lock`);
const serviceOwners = new Map<Service, string>();

/** Who runs a service now: its pid, since when, and the state dir it runs on as its note; null when none does. */
export const holder = (name: Service) => held(serviceLock(name));

/** Whether the service holder `live` is another install's than the one whose state dir is `state`. */
export const isOtherLife = (
  live: { note: string } | null,
  state: string = LIFE_STATE_DIR
) => live !== null && real(live.note) !== real(state);

/**
 * Waits until this process runs `name` on this Mac (while another install's copy runs, it says so once and checks
 * each minute), and keeps it until it exits; a crash or a SIGTERM leaves a stale lock the next start clears.
 */
export async function hold(name: Service, note = LIFE_STATE_DIR, every = MIN) {
  const path = serviceLock(name);
  mkdirSync(dirname(path), { recursive: true });
  const owner = await waitToTake(path, note, every, () => {
    process.stdout.write(
      `${clock().toISOString()} ${name}: another runs it (${holder(name)?.note}), waiting\n`
    );
  });
  serviceOwners.set(name, owner);
  process.on("exit", () => {
    releasePath(path, owner);
  });
  // Every service serves the owner's requests but the archive, which only collects.
  if (name !== "archive") {
    runAheadOfOtherWork();
  }
}

/** Throws an AbortError when `signal` is already aborted. */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw Object.assign(new Error("aborted"), { name: "AbortError" });
  }
}

/** Sleeps `ms` milliseconds, rejecting immediately with AbortError if `signal` aborts. */
function sleepLock(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (!signal) {
    return Bun.sleep(ms);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Takes the lock file `path` once it is free, trying each `every` ms; `waiting` runs once, on the first wait. */
export async function waitToTake(
  path: string,
  note: string | undefined,
  every: number,
  waiting?: () => void,
  signal?: AbortSignal
): Promise<string> {
  throwIfAborted(signal);
  let owner = takeOwned(path, note);
  if (typeof owner === "string" && owner !== "") {
    return owner;
  }
  waiting?.();
  do {
    await sleepLock(every, signal);
    throwIfAborted(signal);
    owner = takeOwned(path, note);
  } while (typeof owner !== "string" || owner === "");
  return owner;
}

/** Lets go of `name` if this process holds it: before its exit, when what needed it is done. */
export function release(name: Service) {
  const owner = serviceOwners.get(name);
  if (owner !== undefined) {
    if (releasePath(serviceLock(name), owner)) {
      serviceOwners.delete(name);
    }
    return;
  }
  releasePath(serviceLock(name));
}

/**
 * One chain within this process: each call's `run` starts once the one before it ended, a failure included, so the
 * calls sharing it never overlap. Each resource keeps its own (`const inTurn = oneAtATime()`); across processes,
 * `oneAtATimeAcross`.
 */
export function oneAtATime() {
  let turn: Promise<void> = Promise.resolve();
  return <T>(run: () => Promise<T>) => {
    const next = turn.then(run);
    // The tail keeps no result: an idle chain holds nothing its last call returned.
    turn = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };
}

/**
 * `oneAtATime` per key, within this process: calls with the same key never overlap, a failure included; calls with
 * different keys run side by side. A call with nothing ahead under its key starts at once, in the caller's tick. A key
 * is forgotten once its last call ends.
 */
export function oneAtATimePer() {
  const tails = new Map<string, Promise<void>>();
  return <T>(key: string, run: () => Promise<T>) => {
    const tail = tails.get(key);
    const next = tail ? tail.then(run) : Promise.try(run);
    const settled = next.then(
      () => undefined,
      () => undefined
    );
    tails.set(key, settled);
    const cleanup = async (): Promise<void> => {
      await settled;
      if (tails.get(key) === settled) {
        tails.delete(key);
      }
    };
    void cleanup();
    return next;
  };
}

/** A synchronous lock stayed held past its acquisition deadline. */
export class SyncLockTimeout extends Error {
  override name = "SyncLockTimeout";
}

const SYNC_WAIT = new Int32Array(new SharedArrayBuffer(4));

/**
 * Synchronous cross-process lock over `path` (`takeOwned` / `releasePath`): waits up to `timeoutMs` for this process to
 * hold `path`, runs `run`, and releases it. For short file read-modify-write critical sections (`oauth.ts`). A
 * `timeoutMs` of 0 tries once: a busy lock throws `SyncLockTimeout` at once, for a loop that must never wait.
 */
export function withSyncLock<T>(
  path: string,
  run: () => T,
  every = 10,
  timeoutMs = 10_000
): T {
  mkdirSync(dirname(path), { recursive: true });
  const deadline = performance.now() + timeoutMs;
  let owner = takeOwned(path);
  while (typeof owner !== "string" || owner === "") {
    const left = deadline - performance.now();
    if (left <= 0) {
      throw new SyncLockTimeout(`lock held for ${timeoutMs} ms: ${path}`);
    }
    Atomics.wait(SYNC_WAIT, 0, 0, Math.min(every, Math.ceil(left)));
    owner = takeOwned(path);
  }
  try {
    return run();
  } finally {
    releasePath(path, owner);
  }
}

/**
 * `oneAtATime` across processes too: each call also holds the lock file `path` (waited for, never refused; a dead
 * holder's cleared by `take`), so calls from every process sharing `path` never overlap. When `signal` aborts before
 * the lock is acquired, the queued caller rejects immediately without running `run` or holding the lock; once `run`
 * starts, `path` is released only after `run` settles (including subprocess cleanup on abort).
 */
export function oneAtATimeAcross(path: string, every = 100) {
  const inTurn = oneAtATime();
  mkdirSync(dirname(path), { recursive: true });
  return <T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    throwIfAborted(signal);
    if (!signal) {
      return inTurn(async () => {
        const owner = await waitToTake(path, undefined, every);
        try {
          return await run();
        } finally {
          releasePath(path, owner);
        }
      });
    }
    return new Promise<T>((resolve, reject) => {
      let started = false;
      const onAbortWhileQueued = () => {
        if (!started) {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        }
      };
      signal.addEventListener("abort", onAbortWhileQueued, { once: true });
      const queued = async () => {
        try {
          await inTurn(async () => {
            if (signal.aborted) {
              return;
            }
            const owner = await waitToTake(
              path,
              undefined,
              every,
              undefined,
              signal
            );
            started = true;
            signal.removeEventListener("abort", onAbortWhileQueued);
            try {
              throwIfAborted(signal);
              resolve(await run());
            } catch (error: unknown) {
              reject(error instanceof Error ? error : new Error(String(error)));
            } finally {
              releasePath(path, owner);
            }
          });
        } catch (error: unknown) {
          signal.removeEventListener("abort", onAbortWhileQueued);
          if (!started) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
      };
      void queued();
    });
  };
}
