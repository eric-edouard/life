import { dlopen, FFIType } from "bun:ffi";

import { isMac } from "../../core/platform";

// What a process really costs in memory: macOS's physical footprint, which counts the pages it compressed or swapped
// out, where RSS counts only those resident now. One system call, no child process. None on Windows: its sample takes each
// process's private memory with the rest of the reading (`resource-windows.ts`).

/** `rusage_info_v0`'s `ri_phys_footprint`, in 64-bit words: after the 16-byte uuid and seven counters. */
const FOOTPRINT_AT = 9;
/** Room for every version of `rusage_info`. */
const RUSAGE_WORDS = 64;

type FootprintReader = (pid: number) => number | undefined;

const macFootprintOf = (): FootprintReader => {
  const { symbols } = dlopen("/usr/lib/libproc.dylib", {
    proc_pid_rusage: {
      args: [FFIType.i32, FFIType.i32, FFIType.ptr],
      returns: FFIType.i32,
    },
  });
  return (pid) => {
    const usage = new BigUint64Array(RUSAGE_WORDS);
    return symbols.proc_pid_rusage(pid, 0, usage) === 0
      ? Number(usage[FOOTPRINT_AT])
      : undefined;
  };
};

let reader: { read: FootprintReader | undefined } | undefined;

/** `pid`'s physical footprint in bytes; undefined when unknown (no such process, another user's, no reader here). */
export function readProcessFootprint(pid: number): number | undefined {
  try {
    reader ??= { read: isMac ? macFootprintOf() : undefined };
  } catch {
    reader = { read: undefined };
  }
  try {
    return reader.read?.(pid);
  } catch {
    return undefined;
  }
}
