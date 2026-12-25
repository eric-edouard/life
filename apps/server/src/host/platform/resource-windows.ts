import { dlopen, FFIType } from "bun:ffi";
import { statfsSync } from "node:fs";
import { win32 } from "node:path";

import type {
  ProcessReading,
  ResourceReading,
  SystemReading,
} from "./host-platform-contract";

// Windows' side of a resource sample, read in this process from kernel32 and ntdll: no PowerShell, WMI or other child
// each minute, which would itself be a cost. Only Life's own processes are opened: the tree under its supervisor.

/** A process as the system's list names it. */
interface Listed {
  exe: string;
  pid: number;
  ppid: number;
}

/** What one process answers about itself. */
interface Details {
  /** Its command line, read only when asked. */
  cmd?: string;
  cpuSeconds: number;
  privateKb: number;
  startedAt: number;
  workingSetKb: number;
}

export interface ProcessKernel {
  list: () => Listed[];
  /** `pid`'s details; undefined when it exited or Life may not open it. */
  read: (pid: number, withCommandLine: boolean) => Details | undefined;
}

/** The programs Life runs as its own: the only ones whose command line says which group they are. */
const NAMED = /^(?:life|bun|python|pythonw|node|bridge|llama-server)\.exe$/iu;

/**
 * Life's processes: the supervisor (this process's parent, when it runs the same program; else this process) and all
 * that descends from it. A child that started before its parent is another's: Windows reuses a dead parent's pid.
 */
export function lifeProcessesOf(
  kernel: ProcessKernel,
  self: number
): ProcessReading[] {
  const all = kernel.list();
  const listed = new Map(all.map((p) => [p.pid, p]));
  const children = Map.groupBy(all, (p) => p.ppid);
  const read = (p: Listed) => kernel.read(p.pid, NAMED.test(p.exe));
  const me = listed.get(self);
  const mine = me && read(me);
  if (!(me && mine)) {
    return [];
  }
  const parent = listed.get(me.ppid);
  const above =
    parent && parent.exe.toLowerCase() === me.exe.toLowerCase()
      ? read(parent)
      : undefined;
  const queue: [Listed, Details][] =
    parent && above && above.startedAt <= mine.startedAt
      ? [[parent, above]]
      : [[me, mine]];
  const seen = new Set(queue.map(([p]) => p.pid));
  const found: ProcessReading[] = [];
  for (const [p, d] of queue) {
    found.push({
      cmd: d.cmd ?? p.exe,
      cpu: d.cpuSeconds,
      pid: p.pid,
      ppid: p.ppid,
      privateKb: d.privateKb,
      rssKb: d.workingSetKb,
    });
    for (const child of children.get(p.pid) ?? []) {
      const details = seen.has(child.pid) ? undefined : read(child);
      if (details && details.startedAt >= d.startedAt) {
        seen.add(child.pid);
        queue.push([child, details]);
      }
    }
  }
  return found;
}

/** `PROCESS_QUERY_LIMITED_INFORMATION`: enough for times, memory and the command line. */
const QUERY_LIMITED = 0x10_00;
const SNAPSHOT_PROCESSES = 0x2;
const NO_HANDLE = 0xff_ff_ff_ff_ff_ff_ff_ffn;
/** `sizeof(PROCESSENTRY32W)` on 64-bit Windows, and where its pid, parent pid and file name sit. */
const ENTRY_SIZE = 568;
const ENTRY_PID_AT = 8;
const ENTRY_PPID_AT = 32;
const ENTRY_EXE_AT = 44;
const ENTRY_EXE_BYTES = 520;
/** `sizeof(PROCESS_MEMORY_COUNTERS_EX)`, and where `WorkingSetSize` and `PrivateUsage` sit. */
const MEMORY_SIZE = 80;
const WORKING_SET_AT = 16;
const PRIVATE_AT = 72;
/** `ProcessCommandLineInformation`: a `UNICODE_STRING` (16 bytes on 64-bit), then the text it names. */
const COMMAND_LINE = 60;
const TEXT_AT = 16;
/** A command line is at most 32,767 UTF-16 units. */
const COMMAND_BYTES = 66_000;
/** FILETIME's 100 ns ticks. */
const TICKS_PER_SECOND = 10_000_000;

const wideOf = (bytes: Uint8Array) =>
  new TextDecoder("utf-16le").decode(bytes).split("\0")[0] ?? "";

function windowsKernel() {
  const kernel32 = dlopen("kernel32.dll", {
    CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    CreateToolhelp32Snapshot: {
      args: [FFIType.u32, FFIType.u32],
      returns: FFIType.u64,
    },
    GetProcessTimes: {
      args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    GetSystemPowerStatus: { args: [FFIType.ptr], returns: FFIType.i32 },
    GlobalMemoryStatusEx: { args: [FFIType.ptr], returns: FFIType.i32 },
    K32GetProcessMemoryInfo: {
      args: [FFIType.u64, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    OpenProcess: {
      args: [FFIType.u32, FFIType.i32, FFIType.u32],
      returns: FFIType.u64,
    },
    Process32FirstW: {
      args: [FFIType.u64, FFIType.ptr],
      returns: FFIType.i32,
    },
    Process32NextW: {
      args: [FFIType.u64, FFIType.ptr],
      returns: FFIType.i32,
    },
  }).symbols;
  const ntdll = dlopen("ntdll.dll", {
    NtQueryInformationProcess: {
      args: [FFIType.u64, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
  }).symbols;
  const commandLine = new Uint8Array(COMMAND_BYTES);

  const processes: ProcessKernel = {
    list: () => {
      const snapshot = kernel32.CreateToolhelp32Snapshot(SNAPSHOT_PROCESSES, 0);
      if (snapshot === NO_HANDLE) {
        throw new Error("Windows gave no process list.");
      }
      const entry = new Uint8Array(ENTRY_SIZE);
      const view = new DataView(entry.buffer);
      view.setUint32(0, ENTRY_SIZE, true);
      const listed: Listed[] = [];
      try {
        for (
          let more = kernel32.Process32FirstW(snapshot, entry);
          more !== 0;
          more = kernel32.Process32NextW(snapshot, entry)
        ) {
          listed.push({
            exe: wideOf(
              entry.subarray(ENTRY_EXE_AT, ENTRY_EXE_AT + ENTRY_EXE_BYTES)
            ),
            pid: view.getUint32(ENTRY_PID_AT, true),
            ppid: view.getUint32(ENTRY_PPID_AT, true),
          });
        }
      } finally {
        kernel32.CloseHandle(snapshot);
      }
      return listed;
    },
    read: (pid, withCommandLine) => {
      const handle = kernel32.OpenProcess(QUERY_LIMITED, 0, pid);
      if (handle === 0n) {
        return undefined;
      }
      try {
        // Creation, exit, kernel and user time.
        const times = new BigUint64Array(4);
        const memory = new DataView(new ArrayBuffer(MEMORY_SIZE));
        if (
          kernel32.GetProcessTimes(
            handle,
            times.subarray(0, 1),
            times.subarray(1, 2),
            times.subarray(2, 3),
            times.subarray(3, 4)
          ) === 0 ||
          kernel32.K32GetProcessMemoryInfo(
            handle,
            new Uint8Array(memory.buffer),
            MEMORY_SIZE
          ) === 0
        ) {
          return undefined;
        }
        let cmd: string | undefined;
        if (
          withCommandLine &&
          ntdll.NtQueryInformationProcess(
            handle,
            COMMAND_LINE,
            commandLine,
            COMMAND_BYTES,
            null
          ) === 0
        ) {
          const length = new DataView(commandLine.buffer).getUint16(0, true);
          cmd = wideOf(commandLine.subarray(TEXT_AT, TEXT_AT + length));
        }
        const [created = 0n, , inKernel = 0n, inUser = 0n] = times;
        return {
          ...(cmd !== undefined && { cmd }),
          cpuSeconds: Number(inKernel + inUser) / TICKS_PER_SECOND,
          privateKb: Number(memory.getBigUint64(PRIVATE_AT, true)) / 1024,
          startedAt: Number(created),
          workingSetKb:
            Number(memory.getBigUint64(WORKING_SET_AT, true)) / 1024,
        };
      } finally {
        kernel32.CloseHandle(handle);
      }
    },
  };

  /** Free memory and the battery. Windows has no load average or thermal level to read here, and gets none made up. */
  const system = () => {
    // `MEMORYSTATUSEX`: its length, then total and free physical memory at 8 and 16.
    const memory = new DataView(new ArrayBuffer(64));
    memory.setUint32(0, 64, true);
    // `SYSTEM_POWER_STATUS`: AC line (0, 1, or 255 unknown), battery flag (128: none), percent (255 unknown).
    const power = new Uint8Array(12);
    const hasMemory =
      kernel32.GlobalMemoryStatusEx(new Uint8Array(memory.buffer)) !== 0;
    const hasPower = kernel32.GetSystemPowerStatus(power) !== 0;
    return {
      memory: hasMemory ? memory : null,
      power: hasPower ? power : null,
    };
  };

  return { processes, system };
}

/** `GetSystemPowerStatus`'s and `GlobalMemoryStatusEx`'s structs as a sample's system fields (pure). */
export function windowsSystemOf(o: {
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  memory: DataView | null;
  power: Uint8Array | null;
}): SystemReading {
  const [line, flag = 128, percent = 255] = o.power ?? [];
  const total = o.memory ? Number(o.memory.getBigUint64(8, true)) : 0;
  return {
    battery: flag === 128 || percent > 100 ? null : percent,
    diskFreeGb:
      o.diskFreeBytes === null ? null : Math.round(o.diskFreeBytes / 1e9),
    diskTotalGb:
      o.diskTotalBytes === null ? null : Math.round(o.diskTotalBytes / 1e9),
    load: null,
    memFree:
      o.memory && total > 0
        ? Math.round((Number(o.memory.getBigUint64(16, true)) / total) * 100)
        : null,
    memPressure: null,
    power: line === 0 ? "battery" : line === 1 ? "ac" : null,
    swapMb: null,
    thermal: null,
  };
}

/** The drive Life is installed on. */
const diskBytes = () => {
  try {
    const { bavail, blocks, bsize } = statfsSync(
      win32.parse(process.execPath).root || "C:\\"
    );
    return { diskFreeBytes: bavail * bsize, diskTotalBytes: blocks * bsize };
  } catch {
    return { diskFreeBytes: null, diskTotalBytes: null };
  }
};

let kernel: ReturnType<typeof windowsKernel> | undefined;

/** One reading; what couldn't be read is null. */
export function readWindowsResources(): ResourceReading {
  let procs: ProcessReading[] | null = null;
  let system = { memory: null, power: null } as ReturnType<
    ReturnType<typeof windowsKernel>["system"]
  >;
  try {
    kernel ??= windowsKernel();
    system = kernel.system();
    procs = lifeProcessesOf(kernel.processes, process.pid);
  } catch {
    // No DLL to call, or no list: the sample says so with nulls.
  }
  return {
    procs,
    system: windowsSystemOf({ ...diskBytes(), ...system }),
  };
}
