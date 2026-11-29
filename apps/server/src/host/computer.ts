import { statfsSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { parse } from "node:path";
import { APP_DATA, HOME, WINDOWS } from "../core/platform";
import { exec } from "../core/proc";

// What this computer is, for setup's first step: its name, chip, memory and free space, and whether it can hear his
// voice itself. The Mac app and a Windows host read it through `life computer`, so neither keeps its own copy.

const GB = 1e9;
const APPLE = /^Apple /;

/** A number of bytes as the Finder writes a free space: in GB, or in TB with one decimal. */
export const freeSpaceOf = (bytes: number) => {
  const gigabytes = bytes / GB;
  return gigabytes >= 1000
    ? `${(gigabytes / 1000).toFixed(1)} TB`
    : `${Math.round(gigabytes)} GB`;
};

/** "MacBook Air · M2 · 16 GB · 212 GB free": the parts the system answered, the chip without "Apple". */
export const computerLineOf = (parts: {
  chip?: string;
  free: string;
  memory?: string;
  name?: string;
}) =>
  `${[parts.name, parts.chip?.replace(APPLE, ""), parts.memory, parts.free]
    .filter(Boolean)
    .join(" · ")} free`;

/** Whether this computer can hear his voice itself: an Apple chip, macOS 14 or later, 16 GB of memory or more. */
export const isCapable = (facts: {
  chip: string;
  gigabytes: number;
  macosMajor: number;
}) =>
  facts.chip.startsWith("Apple") &&
  facts.macosMajor >= 14 &&
  facts.gigabytes >= 16;

/** The Mac's hardware as `system_profiler` answers it, or empty when it didn't. */
async function machineOf() {
  const answered = await exec([
    "/usr/sbin/system_profiler",
    "SPHardwareDataType",
    "-json",
  ]);
  try {
    return JSON.parse(answered.stdout).SPHardwareDataType?.[0] ?? {};
  } catch {
    return {};
  }
}

/** The facts `life computer` prints, read from this computer. */
export async function computerOf() {
  const { bavail, bsize } = statfsSync(WINDOWS ? parse(APP_DATA).root : HOME);
  const free = freeSpaceOf(bavail * bsize);
  if (WINDOWS) {
    return {
      // No local speech on Windows yet.
      capable: false,
      line: computerLineOf({
        // Windows has no machine name of its own here: only its CPU's model.
        chip: cpus()[0]?.model,
        free,
        memory: `${Math.round(totalmem() / 1024 ** 3)} GB`,
      }),
    };
  }
  const [machine, version] = await Promise.all([
    machineOf(),
    exec(["/usr/bin/sw_vers", "-productVersion"]),
  ]);
  const chip: string = machine.chip_type ?? "";
  return {
    capable: isCapable({
      chip,
      gigabytes: Number.parseInt(machine.physical_memory ?? "", 10),
      macosMajor: Number.parseInt(version.stdout.trim(), 10),
    }),
    line: computerLineOf({
      chip,
      free,
      memory: machine.physical_memory,
      name: machine.machine_name,
    }),
  };
}

/** `life computer`: what this computer is, as JSON for setup's first step. */
export async function computerCommand() {
  console.log(JSON.stringify(await computerOf()));
  return 0;
}
