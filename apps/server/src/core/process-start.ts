import { dlopen, FFIType } from "bun:ffi";

import { isMac, WINDOWS } from "./platform";

// When a process started, from the system's own record (no child process spawned): what tells a lock's writer from a
// later process that reused its pid (`isLiveLock`, lock.ts). Windows through kernel32's `GetProcessTimes`, macOS
// through `sysctl(KERN_PROC_PID)`'s `kinfo_proc`; Linux (not a target, only CI) and any failure give undefined.

type StartReader = (pid: number) => number | undefined;

/** `PROCESS_QUERY_LIMITED_INFORMATION`: enough for `GetProcessTimes`, granted across integrity levels. */
const QUERY_LIMITED = 0x10_00;
/** FILETIME's 100 ns ticks per millisecond. */
const TICKS_PER_MS = 10_000n;
/** Milliseconds from 1601-01-01 (FILETIME's epoch) to 1970-01-01. */
const FILETIME_EPOCH_MS = 11_644_473_600_000;
/** `CTL_KERN`, `KERN_PROC`, `KERN_PROC_PID`. */
const KERN_PROC_PID = [1, 14, 1];
/** `sizeof(struct kinfo_proc)` on 64-bit macOS; `kp_proc.p_starttime` (a `timeval`) is its first field. */
const KINFO_PROC_SIZE = 648;
/** Where `p_starttime.tv_usec` sits, after the 8-byte `tv_sec`. */
const TV_USEC_AT = 8;
const MS = 1000;

const windowsStartOf = (): StartReader => {
  // A handle is pointer-sized, so a u64 here: no pointer conversion (Bun builds no 32-bit Windows).
  const { symbols } = dlopen("kernel32.dll", {
    CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    GetProcessTimes: {
      args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    OpenProcess: {
      args: [FFIType.u32, FFIType.i32, FFIType.u32],
      returns: FFIType.u64,
    },
  });
  return (pid) => {
    const handle = BigInt(symbols.OpenProcess(QUERY_LIMITED, 0, pid));
    let started: number | undefined;
    if (handle !== 0n) {
      // Creation, exit, kernel and user time: four FILETIMEs (100 ns since 1601).
      const created = new BigUint64Array(1);
      try {
        const isRead =
          symbols.GetProcessTimes(
            handle,
            created,
            new BigUint64Array(1),
            new BigUint64Array(1),
            new BigUint64Array(1)
          ) !== 0;
        const at = created[0] ?? 0n;
        if (isRead && at > 0n) {
          started = Number(at / TICKS_PER_MS) - FILETIME_EPOCH_MS;
        }
      } finally {
        symbols.CloseHandle(handle);
      }
    }
    return started;
  };
};

const macStartOf = (): StartReader => {
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    sysctl: {
      args: [
        FFIType.ptr,
        FFIType.u32,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.u64,
      ],
      returns: FFIType.i32,
    },
  });
  return (pid) => {
    const info = new Uint8Array(KINFO_PROC_SIZE);
    const size = new BigUint64Array([BigInt(KINFO_PROC_SIZE)]);
    const mib = new Int32Array([...KERN_PROC_PID, pid]);
    let started: number | undefined;
    // A pid with no process answers 0 with a size of 0.
    if (
      symbols.sysctl(mib, mib.length, info, size, null, 0) === 0 &&
      size[0] === BigInt(KINFO_PROC_SIZE)
    ) {
      const view = new DataView(info.buffer);
      const seconds = Number(view.getBigInt64(0, true));
      if (seconds > 0) {
        started =
          seconds * MS + Math.floor(view.getInt32(TV_USEC_AT, true) / MS);
      }
    }
    return started;
  };
};

const readerHere = (): StartReader | undefined => {
  if (WINDOWS) {
    return windowsStartOf();
  }
  return isMac ? macStartOf() : undefined;
};

let reader: { read: StartReader | undefined } | undefined;

/** When `pid` started, in ms since the epoch; undefined when unknown (no such process, access refused, no reader here). */
export function readProcessStart(pid: number): number | undefined {
  if (reader === undefined) {
    try {
      reader = { read: readerHere() };
    } catch {
      reader = { read: undefined };
    }
  }
  try {
    return reader.read?.(pid);
  } catch {
    return undefined;
  }
}
