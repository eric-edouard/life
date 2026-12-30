import { dlopen, FFIType } from "bun:ffi";

/**
 * Runs the calling thread ahead of ordinary work: what answers the owner. A worker is a thread of its own and calls it
 * itself; what it spawns stays ordinary. macOS schedules by quality of service, never by `nice`: 40 ms of work took
 * 210 ms beside 36 busy threads at nice 20, and 35 with this or 42 with `cmdBehindOtherWork` on them (30 Dec 2026).
 * Kept free of `core/paths` so the voice server can call it without pulling in Life.app's path guards.
 */
export const runThreadAheadOfOtherWork = (platform: NodeJS.Platform): void => {
  if (platform === "darwin") {
    const userInitiated = 0x19; // QOS_CLASS_USER_INITIATED
    dlopen("/usr/lib/libSystem.B.dylib", {
      pthread_set_qos_class_self_np: {
        args: [FFIType.u32, FFIType.i32],
        returns: FFIType.i32,
      },
    }).symbols.pthread_set_qos_class_self_np(userInitiated, 0);
  }
};

/** `cmd` run behind ordinary work, with everything it starts: heavy work nobody waits on. */
export const cmdBehindOtherWork = (
  cmd: string[],
  platform: NodeJS.Platform
): string[] =>
  platform === "darwin"
    ? ["/usr/sbin/taskpolicy", "-c", "utility", ...cmd]
    : cmd;
