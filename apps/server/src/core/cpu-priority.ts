import { dlopen, FFIType } from "bun:ffi";

/**
 * Runs the calling thread ahead of ordinary work: what answers the owner. A worker is a thread of its own and calls it
 * itself; what it spawns stays ordinary. macOS schedules by priority, never by `nice`: 40 ms of work took 210 ms beside
 * 36 busy threads at nice 20, and 35 with this or 42 with `cmdBehindOtherWork` on them (30 Dec 2026). Set as a priority,
 * not a quality of service: macOS accepts that one from what a background app starts, as Life.app does, and ignores it.
 * Kept free of `core/paths` so the voice server can call it without pulling in Life.app's path guards.
 */
export const runThreadAheadOfOtherWork = (platform: NodeJS.Platform): void => {
  if (platform === "darwin") {
    const { pthread_self: self, pthread_setschedparam: setPriority } = dlopen(
      "/usr/lib/libSystem.B.dylib",
      {
        pthread_self: { args: [], returns: FFIType.ptr },
        pthread_setschedparam: {
          args: [FFIType.ptr, FFIType.i32, FFIType.ptr],
          returns: FFIType.i32,
        },
      }
    ).symbols;
    const timeshare = 1; // SCHED_OTHER
    const userInitiated = 37; // ordinary is 31, what a person looks at 46
    setPriority(self(), timeshare, new Int32Array([userInitiated, 0]));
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
