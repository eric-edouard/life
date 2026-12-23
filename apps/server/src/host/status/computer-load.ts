import { clock, MIN } from "../../core/clock";
import type { ComputerLoad, LoadLevel } from "../../wire/computer-load-wire";

// The computer's load as its page on the phone shows it (`read_system_resource_samples`, `computer`), from the minute
// samples (`sampleResources`). A level is worked out here alone.

type Sample = Record<string, unknown>;

/** A sample older than this says nothing of now. */
const CURRENT = 3 * MIN;

const numberIn = (sample: Sample | undefined, key: string) => {
  const value = sample?.[key];
  return typeof value === "number" ? value : null;
};

const timeOf = (sample: Sample | undefined) => Date.parse(String(sample?.time));

const levelOf = (isOrange: boolean, isRed: boolean): LoadLevel => {
  if (isRed) {
    return "red";
  }
  return isOrange ? "orange" : "fine";
};

/** Whether the processor stayed above `limit` for `minutes`: a sample for each one, all above it. */
function isHeldAbove(hour: Sample[], minutes: number, limit: number) {
  const last = hour.slice(-minutes);
  return (
    last.length === minutes &&
    timeOf(last.at(-1)) - timeOf(last[0]) <= minutes * MIN &&
    last.every((s) => (numberIn(s, "cpuPct") ?? 0) > limit)
  );
}

function cpuOf(hour: Sample[], latest: Sample | undefined) {
  const percent = numberIn(latest, "cpuPct");
  return percent === null
    ? null
    : {
        level: levelOf(isHeldAbove(hour, 5, 80), isHeldAbove(hour, 15, 95)),
        percent,
      };
}

/** The system's own pressure level where it says one (macOS: 2 tight, 4 critical), else how full it is. */
function memoryOf(latest: Sample | undefined) {
  const free = numberIn(latest, "memFree");
  if (free === null) {
    return null;
  }
  const percent = 100 - free;
  const pressure = numberIn(latest, "memPressure");
  return {
    level:
      pressure === null
        ? levelOf(percent > 85, percent > 95)
        : levelOf(pressure >= 2, pressure >= 4),
    percent,
  };
}

function diskOf(latest: Sample | undefined) {
  const free = numberIn(latest, "diskFreeGb");
  const total = numberIn(latest, "diskTotalGb");
  if (free === null || total === null || total <= 0) {
    return null;
  }
  const share = free / total;
  return {
    freeGb: free,
    level: levelOf(share < 0.1, share < 0.05),
    percent: Math.round((1 - share) * 100),
  };
}

/** `hour`: the last hour's samples, oldest first. */
export function computerLoadOf(hour: Sample[], now = clock()): ComputerLoad {
  const newest = hour.at(-1);
  const latest = now.getTime() - timeOf(newest) <= CURRENT ? newest : undefined;
  return {
    cpu: cpuOf(hour, latest),
    disk: diskOf(latest),
    memory: memoryOf(latest),
  };
}
