import { expect, test } from "bun:test";

import {
  batteryOf,
  idleSecondsOf,
  indexesOf,
  isPlanHeldOf,
  isThermalHotOf,
  readWindowsIdleSeconds,
  windowsSensorsOf,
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

test("never-sleep-windows-thermal: parses non-admin ThermalZoneInformation counters and fails closed when absent", () => {
  expect(isThermalHotOf(null)).toBe(false);
  expect(isThermalHotOf("")).toBe(false);
  // 315 K (~42 °C), no throttling, passive limit 100% -> cool.
  expect(isThermalHotOf("315|3150|0|100\r\n")).toBe(false);
  // Empty/null WMI fields never shift columns into throttle or temp.
  expect(isThermalHotOf("315||0|100")).toBe(false);
  expect(isThermalHotOf("|3150|0|100")).toBe(false);
  // Passive limit 0 means counter not reported -> cool.
  expect(isThermalHotOf("315|3150|0|0")).toBe(false);
  // >= 90 °C (363 K) -> hot.
  expect(isThermalHotOf("363|3630|0|100")).toBe(true);
  // High-precision >= 3630 tenths K -> hot even if coarse temp is empty.
  expect(isThermalHotOf("|3645|0|100")).toBe(true);
  // Non-zero thermal throttle reasons -> hot.
  expect(isThermalHotOf("320|3200|1|100")).toBe(true);
  // Passive limit under 50% (mirroring macOS CPU_Speed_Limit < 50) -> hot.
  expect(isThermalHotOf("320|3200|0|40")).toBe(true);
  // Combined battery + thermal output.
  expect(
    windowsSensorsOf("80 2\r\n---THERMAL---\r\n370|3700|0|100\r\n")
  ).toEqual({
    battery: { isOnBattery: false, percent: 80 },
    isHot: true,
  });
  expect(windowsSensorsOf("55 1\r\n---THERMAL---\r\n")).toEqual({
    battery: { isOnBattery: true, percent: 55 },
    isHot: false,
  });
});
