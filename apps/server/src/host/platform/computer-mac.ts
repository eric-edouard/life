import { statfsSync } from "node:fs";
import { release, totalmem } from "node:os";

import { HOME } from "../../core/platform";
import { exec } from "../../core/proc";
import {
  canRecognize,
  freeSpaceOf,
  isCapable,
  macComputerOf,
} from "./computer-facts";

const factsHere = () => ({
  chip: process.arch === "arm64" ? "Apple" : "",
  gigabytes: Math.round(totalmem() / 1024 ** 3),
  macosMajor: Number.parseInt(release(), 10) - 9,
});
export const isCapableHere = () => isCapable(factsHere());
export const canRecognizeHere = () => canRecognize(factsHere());
export const readComputerOnMac = async () => {
  const { bavail, bsize } = statfsSync(HOME);
  const machine = await exec([
    "/usr/sbin/system_profiler",
    "SPHardwareDataType",
    "-json",
  ]);
  let facts = {};
  try {
    facts = JSON.parse(machine.stdout).SPHardwareDataType?.[0] ?? {};
  } catch {
    // An unavailable system profiler leaves the optional machine fields empty.
  }
  return macComputerOf(facts, isCapableHere(), freeSpaceOf(bavail * bsize));
};
