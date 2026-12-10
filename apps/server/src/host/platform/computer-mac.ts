import { statfsSync } from "node:fs";
import { release, totalmem } from "node:os";
import { HOME } from "../../core/platform";
import { exec } from "../../core/proc";
import { freeSpaceOf, isCapable, macComputerOf } from "./computer-facts";

export const isCapableHere = () =>
  isCapable({
    chip:
      process.platform === "darwin" && process.arch === "arm64" ? "Apple" : "",
    gigabytes: Math.round(totalmem() / 1024 ** 3),
    macosMajor:
      process.platform === "darwin" ? Number.parseInt(release(), 10) - 9 : 0,
  });
export async function readComputerOnMac() {
  const { bavail, bsize } = statfsSync(HOME);
  const [machine, version] = await Promise.all([
    exec(["/usr/sbin/system_profiler", "SPHardwareDataType", "-json"]),
    exec(["/usr/bin/sw_vers", "-productVersion"]),
  ]);
  let facts = {};
  try {
    facts = JSON.parse(machine.stdout).SPHardwareDataType?.[0] ?? {};
  } catch {
    // An unavailable system profiler leaves the optional machine fields empty.
  }
  return macComputerOf(facts, version.stdout, freeSpaceOf(bavail * bsize));
}
