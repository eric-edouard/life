import { statfsSync } from "node:fs";
import { release, totalmem } from "node:os";

import { z } from "zod";

import { HOME } from "../../core/platform";
import { exec } from "../../core/proc";
import {
  canRecognize,
  freeSpaceOf,
  hostComputerOf,
  isCapable,
  macComputerOf,
} from "./computer-facts";

const HardwareSchema = z.object({
  SPDisplaysDataType: z
    .array(z.object({ spdisplays_ndrvs: z.array(z.unknown()).optional() }))
    .optional(),
  SPHardwareDataType: z
    .array(
      z.object({
        chip_type: z.string().optional(),
        machine_name: z.string().optional(),
        physical_memory: z.string().optional(),
      })
    )
    .optional(),
});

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
  let facts: {
    chip_type?: string;
    machine_name?: string;
    physical_memory?: string;
  } = {};
  try {
    const parsed = HardwareSchema.safeParse(JSON.parse(machine.stdout));
    if (parsed.success) {
      facts = parsed.data.SPHardwareDataType?.[0] ?? {};
    }
  } catch {
    // An unavailable system profiler leaves the optional machine fields empty.
  }
  return macComputerOf(facts, isCapableHere(), freeSpaceOf(bavail * bsize));
};

let lastKnownHostComputer: ReturnType<typeof hostComputerOf> | undefined;

export const readHostComputerOnMac = async () => {
  const out = await exec([
    "/usr/sbin/system_profiler",
    "SPHardwareDataType",
    "SPDisplaysDataType",
    "-json",
  ]);
  try {
    const parsed = HardwareSchema.safeParse(JSON.parse(out.stdout));
    if (parsed.success && parsed.data.SPHardwareDataType?.[0]) {
      const detected = hostComputerOf(
        parsed.data.SPHardwareDataType[0],
        parsed.data.SPDisplaysDataType
      );
      lastKnownHostComputer = detected;
      return detected;
    }
  } catch {
    // Keep last-known hardware identity on transient probe failure.
  }
  return lastKnownHostComputer ?? { shape: "laptop" as const };
};
