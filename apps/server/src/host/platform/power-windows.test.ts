import { expect, test } from "bun:test";

import {
  batteryOf,
  idleSecondsOf,
  indexesOf,
  isPlanHeldOf,
  readWindowsIdleSeconds,
} from "./power-windows";

const Q = (ac: string, dc: string) =>
  `Power Setting GUID: 5ca83367-6e45-459f-a27b-476b1d01c936  (Lid close action)\n    Current AC Power Setting Index: 0x${ac}\n    Current DC Power Setting Index: 0x${dc}\n`;

test("never-sleep-windows-reads: powercfg's indexes, held only when lid and sleep stay on for both sources", () => {
  expect(indexesOf(Q("00000001", "00000002"))).toEqual({ ac: 1, dc: 2 });
  expect(indexesOf("nothing here")).toBeNull();
  // Any language: the labels are localized, the last two 0x values are AC then DC (a range setting's bounds come first).
  expect(
    indexesOf(
      "Minimale mögliche Einstellung: 0x00000000\nMaximale mögliche Einstellung: 0xffffffff\nAktueller Wechselstrom-Einstellungsindex: 0x00000384\nAktueller Gleichstrom-Einstellungsindex: 0x0000012c\n"
    )
  ).toEqual({ ac: 900, dc: 300 });
  expect(
    isPlanHeldOf([indexesOf(Q("00000000", "00000000")), { ac: 0, dc: 0 }])
  ).toBe(true);
  expect(
    isPlanHeldOf([indexesOf(Q("00000000", "00000001")), { ac: 0, dc: 0 }])
  ).toBe(false);
  expect(isPlanHeldOf([null, { ac: 0, dc: 0 }])).toBe(false);
});

test("never-sleep-windows-battery: Win32_Battery's percent and discharging status; no battery reads null", () => {
  expect(batteryOf("42 1\r\n")).toEqual({ isOnBattery: true, percent: 42 });
  expect(batteryOf("100 2")).toEqual({ isOnBattery: false, percent: 100 });
  expect(batteryOf("8 4")?.isOnBattery).toBe(true);
  expect(batteryOf("3 5")?.isOnBattery).toBe(true);
  expect(batteryOf("")).toBeNull();
  expect(batteryOf(null)).toBeNull();
});

test("never-sleep-windows-idle: 32-bit GetTickCount wraparound math and safe FFI fallbacks", () => {
  expect(idleSecondsOf(5000, 2000)).toBe(3);
  expect(idleSecondsOf(12_345, 12_345)).toBe(0);
  // 32-bit wraparound at 2^32 ms (~49.7 days).
  expect(idleSecondsOf(0x0000_0100, 0xffff_ff00)).toBe(0.512);
  expect(idleSecondsOf(0, 0xffff_ffff)).toBe(0.001);

  expect(
    readWindowsIdleSeconds(() => ({
      getLastInputTime: () => 0xffff_fc18,
      getTickCount: () => 0x0000_03e8,
    }))
  ).toBe(2);
  expect(
    readWindowsIdleSeconds(() => ({
      getLastInputTime: () => null,
      getTickCount: () => 1000,
    }))
  ).toBeNull();
  expect(
    readWindowsIdleSeconds(() => {
      throw new Error("no user32.dll");
    })
  ).toBeNull();
  const live = readWindowsIdleSeconds();
  expect(live === null || (typeof live === "number" && live >= 0)).toBe(true);
});
