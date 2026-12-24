import { expect, test } from "bun:test";

import { MIN } from "../../core/clock";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { computerLoadOf } from "./computer-load";

const now = new Date("2026-11-18T10:00:00.000Z");

/** `count` samples a minute apart, the newest now, made-up readings. */
const samples = (count: number, over: Record<string, unknown> = {}) =>
  Array.from({ length: count }, (_, i) => ({
    cpuPct: 20,
    diskFreeGb: 500,
    diskTotalGb: 1000,
    memFree: 60,
    memPressure: 1,
    time: new Date(now.getTime() - (count - 1 - i) * MIN).toISOString(),
    ...over,
  }));

const load = (hour: Record<string, unknown>[]) => computerLoadOf(hour, now);

test("the processor turns orange after 5 whole minutes above 80, red after 15 above 95", () => {
  const level = (count: number, cpuPct: number) =>
    load(samples(count, { cpuPct })).cpu?.level;
  expect(level(4, 99)).toBe("fine");
  expect(level(5, 80)).toBe("fine");
  expect(level(5, 81)).toBe("orange");
  expect(level(14, 96)).toBe("orange");
  expect(level(15, 95)).toBe("orange");
  expect(level(15, 96)).toBe("red");
  // One calm minute among them, or a hole in them, ends it.
  const calm = samples(5, { cpuPct: 90 }).map((s, i) =>
    i === 2 ? { ...s, cpuPct: 10 } : s
  );
  expect(load(calm).cpu?.level).toBe("fine");
  const old = { ...samples(1, { cpuPct: 90 })[0] };
  const holed = [
    ...Array.from({ length: 4 }, (_, i) => ({
      ...old,
      time: new Date(now.getTime() - (30 - i) * MIN).toISOString(),
    })),
    old,
  ];
  expect(load(holed).cpu?.level).toBe("fine");
});

test("memory follows the system's pressure, else 85 and 95 percent used", () => {
  const level = (over: Record<string, unknown>) =>
    load(samples(1, over)).memory?.level;
  expect(level({ memFree: 1, memPressure: 1 })).toBe("fine");
  expect(level({ memPressure: 2 })).toBe("orange");
  expect(level({ memPressure: 4 })).toBe("red");
  // Windows names no level.
  expect(level({ memFree: 15, memPressure: null })).toBe("fine");
  expect(level({ memFree: 14, memPressure: null })).toBe("orange");
  expect(level({ memFree: 5, memPressure: null })).toBe("orange");
  expect(level({ memFree: 4, memPressure: null })).toBe("red");
});

test("the disk turns orange under a tenth free, red under a twentieth", () => {
  const level = (diskFreeGb: number) =>
    load(samples(1, { diskFreeGb })).disk?.level;
  expect(level(100)).toBe("fine");
  expect(level(99)).toBe("orange");
  expect(level(50)).toBe("orange");
  expect(level(49)).toBe("red");
});

test("a reading that is missing or old is none, never 0", () => {
  const none = { cpu: null, disk: null, memory: null };
  expect(load([])).toEqual(none);
  expect(
    load(samples(1, { cpuPct: null, diskTotalGb: null, memFree: null }))
  ).toEqual(none);
  expect(computerLoadOf(samples(1), new Date(now.getTime() + 4 * MIN))).toEqual(
    none
  );
});

test("the phone's decode of the computer's load reads this answer", () => {
  const computer = load(
    samples(5, { cpuPct: 91, diskFreeGb: 28, memFree: 14, memPressure: 2 })
  );
  expect(() =>
    expectWire("read_system_resource_samples", { computer })
  ).not.toThrow();
});
