import { expect, test } from "bun:test";

import { batteryOf, indexesOf, isHeldOf } from "./power-windows";

const Q = (ac: string, dc: string) =>
  `Power Setting GUID: 5ca83367-6e45-459f-a27b-476b1d01c936  (Lid close action)\n    Current AC Power Setting Index: 0x${ac}\n    Current DC Power Setting Index: 0x${dc}\n`;

test("never-sleep-windows-reads: powercfg's indexes, held only when lid and sleep stay on for both sources", () => {
  expect(indexesOf(Q("00000001", "00000002"))).toEqual({ ac: 1, dc: 2 });
  expect(indexesOf("nothing here")).toBeNull();
  expect(
    isHeldOf([indexesOf(Q("00000000", "00000000")), { ac: 0, dc: 0 }])
  ).toBe(true);
  expect(
    isHeldOf([indexesOf(Q("00000000", "00000001")), { ac: 0, dc: 0 }])
  ).toBe(false);
  expect(isHeldOf([null, { ac: 0, dc: 0 }])).toBe(false);
});

test("never-sleep-windows-battery: Win32_Battery's percent and discharging status; no battery reads null", () => {
  expect(batteryOf("42 1\r\n")).toEqual({ isOnBattery: true, percent: 42 });
  expect(batteryOf("100 2")).toEqual({ isOnBattery: false, percent: 100 });
  expect(batteryOf("")).toBeNull();
  expect(batteryOf(null)).toBeNull();
});
