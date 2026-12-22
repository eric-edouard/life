import type { Pointer } from "bun:ffi";
import { dlopen, FFIType } from "bun:ffi";

// The supervisor's job object: every child it starts (and everything a child starts) goes in it, and Windows ends them
// all when the job's last handle closes. The supervisor holds that handle and never closes it, so however `life.exe`
// ends (Quit, a crash, Task Manager's End task), its children end with it and the next start never runs a second set
// (the Mac's launchd and Supervisor.swift do this there). The handle is not inheritable (no security attributes), so no
// child keeps the job open after the supervisor is gone.
//
// Each child is added by its pid right after it is spawned, never the supervisor itself: a supervisor in the job would
// put everything it starts there, `Update.exe` (which must outlive it to install the update) and the browser
// `explorer.exe` may start for setup's page included. Leaving the job takes `CREATE_BREAKAWAY_FROM_JOB` at the start of
// a process (with `JOB_OBJECT_LIMIT_BREAKAWAY_OK`), which `Bun.spawn` cannot pass. The cost is a window between the
// spawn and the add, before the child's runtime has started: a process it started in that window would be outside the
// job, and a child the job refuses is ended (`containOrEnd`, `children.ts`).

/** `JOBOBJECT_EXTENDED_LIMIT_INFORMATION`'s class for `SetInformationJobObject`. */
const EXTENDED_LIMIT_INFORMATION = 9;
/** `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`: the job's processes end when its last handle closes. */
export const KILL_ON_JOB_CLOSE = 0x20_00;
/** `sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)` on 64-bit Windows (x64 and ARM64; Bun builds no 32-bit). */
export const EXTENDED_LIMIT_SIZE = 144;
/** Where `BasicLimitInformation.LimitFlags` sits in it: after two `LARGE_INTEGER`s. */
export const LIMIT_FLAGS_AT = 16;
/** What `AssignProcessToJobObject` needs of a process handle: `PROCESS_SET_QUOTA` (0x100) and `PROCESS_TERMINATE` (0x1). */
export const ASSIGN_ACCESS = 0x01_01;

/** The kernel32 calls a job object takes: Windows' own in the supervisor (`windowsKernel`), a test's fake elsewhere. */
export interface JobKernel {
  assign: (job: Pointer, process: Pointer) => boolean;
  close: (handle: Pointer) => void;
  create: () => Pointer | null;
  open: (pid: number) => Pointer | null;
  setLimits: (job: Pointer, info: Uint8Array) => boolean;
}

/** The limits the job is made with: every other field zero, only kill-on-close set. */
export function killOnCloseLimitsOf() {
  const info = new Uint8Array(EXTENDED_LIMIT_SIZE);
  new DataView(info.buffer).setUint32(LIMIT_FLAGS_AT, KILL_ON_JOB_CLOSE, true);
  return info;
}

/**
 * What became of a process put in the job: `contained`, in it; `no job`, none could be made (no kernel32 to call, or it
 * refused the limits), so nothing of Life's is in one and it runs as before the job; `refused`, a job exists but this
 * process is not in it (gone already, or access refused).
 */
export type Containment = "contained" | "no job" | "refused";

/**
 * A kill-on-close job, made at its first `add`: `add(pid)` puts that process in it and says how it went
 * (`Containment`). A child is added as soon as it is spawned, before its runtime has started anything of its own, so
 * its own children are born in the job too.
 */
export function jobOf(kernel: () => JobKernel) {
  let made: { job: Pointer | null; kernel: JobKernel | null } | undefined;

  function opened() {
    if (!made) {
      made = { job: null, kernel: null };
      try {
        const k = kernel();
        const job = k.create();
        if (job && k.setLimits(job, killOnCloseLimitsOf())) {
          made = { job, kernel: k };
        } else if (job) {
          k.close(job);
        }
      } catch {
        // No kernel32 to call (not Windows, or FFI refused): children run as they did before the job.
      }
    }
    return made;
  }

  return {
    close() {
      if (made?.job && made.kernel) {
        made.kernel.close(made.job);
        made.job = null;
      }
    },
    add(pid: number): Containment {
      const { job, kernel: k } = opened();
      if (!(job && k)) {
        return "no job";
      }
      const process = k.open(pid);
      if (!process) {
        return "refused";
      }
      try {
        return k.assign(job, process) ? "contained" : "refused";
      } finally {
        k.close(process);
      }
    },
  };
}

/** kernel32's own calls, through Bun's FFI: Windows only (the DLL is the system's, never bundled). */
function windowsKernel(): JobKernel {
  const { symbols } = dlopen("kernel32.dll", {
    AssignProcessToJobObject: {
      args: [FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    CreateJobObjectW: {
      args: [FFIType.ptr, FFIType.ptr],
      returns: FFIType.ptr,
    },
    OpenProcess: {
      args: [FFIType.u32, FFIType.i32, FFIType.u32],
      returns: FFIType.ptr,
    },
    SetInformationJobObject: {
      args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
  });
  // Bun's types allow a bigint for a returned pointer; a handle is a number to every other call, so it is made one.
  const handleOf = (h: bigint | Pointer | null) =>
    typeof h === "bigint" ? (Number(h) as Pointer) : h;
  return {
    assign: (job, process) =>
      symbols.AssignProcessToJobObject(job, process) !== 0,
    close: (handle) => {
      symbols.CloseHandle(handle);
    },
    create: () => handleOf(symbols.CreateJobObjectW(null, null)),
    open: (pid) => handleOf(symbols.OpenProcess(ASSIGN_ACCESS, 0, pid)),
    setLimits: (job, info) =>
      symbols.SetInformationJobObject(
        job,
        EXTENDED_LIMIT_INFORMATION,
        info,
        info.byteLength
      ) !== 0,
  };
}

/** The supervisor's one job: its children, setup's helper commands and the tray go in it (`children.ts`, `superviseCommand`). */
export const windowsJob = () => jobOf(windowsKernel);
export const supervisorJob = windowsJob();
