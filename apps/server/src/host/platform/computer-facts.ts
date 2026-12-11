import { SECOND } from "../../core/clock";

const GB = 1e9;

const APPLE = /^Apple /u;

export const LOCAL_LANGUAGES = [
  "English",
  "French",
  "German",
  "Spanish",
  "Italian",
  "Portuguese",
] as const;

export const freeSpaceOf = (bytes: number) => {
  const gigabytes = bytes / GB;
  return gigabytes >= 1000
    ? `${(gigabytes / SECOND).toFixed(1)} TB`
    : `${Math.round(gigabytes)} GB`;
};

export const computerLineOf = (parts: {
  chip?: string;
  free: string;
  memory?: string;
  name?: string;
}) =>
  `${[parts.name, parts.chip?.replace(APPLE, ""), parts.memory, parts.free]
    .filter(Boolean)
    .join(" · ")} free`;

export const isCapable = (facts: {
  chip: string;
  gigabytes: number;
  macosMajor: number;
}) =>
  facts.chip.startsWith("Apple") &&
  facts.macosMajor >= 14 &&
  facts.gigabytes >= 16;

export const macComputerOf = (
  machine: {
    chip_type?: string;
    machine_name?: string;
    physical_memory?: string;
  },
  macosVersion: string,
  free: string
) => {
  const chip = machine.chip_type ?? "";
  const capable = isCapable({
    chip,
    gigabytes: Number.parseInt(machine.physical_memory ?? "", 10),
    macosMajor: Number.parseInt(macosVersion.trim(), 10),
  });
  return {
    capable,
    line: computerLineOf({
      chip,
      free,
      memory: machine.physical_memory,
      name: machine.machine_name,
    }),
    localLanguages: capable ? [...LOCAL_LANGUAGES] : [],
  };
};
