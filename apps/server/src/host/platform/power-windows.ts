// Windows' never sleep: the active power plan's lid action set to "do nothing" and its sleep timeout to never, on power and
// on battery. His values before Life changed them are kept and put back when never sleep is lifted or Life is uninstalled.

import { dlopen, FFIType } from "bun:ffi";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { exec } from "../../core/proc";
import { notDone } from "../../core/refused";
import { powershellCommandOf } from "../../core/windows-powershell";
import type { HostPower, PowerNow } from "./host-platform-contract";

/** The plan values Life changes: `powercfg` subgroup and setting aliases. */
const VALUES = [
  ["SUB_BUTTONS", "LIDACTION"],
  ["SUB_SLEEP", "STANDBYIDLE"],
] as const;
type Kept = Record<string, { ac: number; dc: number }>;

const PRIOR_FILE = () => join(LIFE_STATE_DIR, "never-sleep-windows.json");
const HEX = /0x([0-9a-f]+)/gi;

/**
 * One `powercfg /q` answer's AC and DC values (pure): its last two `0x` numbers, the current AC then DC index, whatever
 * the system's language labels them; null when it holds fewer.
 */
export const indexesOf = (text: string) => {
  const hex = [...text.matchAll(HEX)].map((m) =>
    Number.parseInt(m[1] ?? "", 16)
  );
  const [ac, dc] = hex.slice(-2);
  return hex.length < 2 || ac === undefined || dc === undefined
    ? null
    : { ac, dc };
};

/** Held: every value Life changes reads 0 (lid: do nothing; sleep: never) on both power sources (pure). */
export const isPlanHeldOf = (values: ReturnType<typeof indexesOf>[]) =>
  values.every((v) => v !== null && v.ac === 0 && v.dc === 0);

/** `Win32_Battery` as `"<percent> <status>"` (status 1, 4 low, 5 critical: discharging) (pure); no battery reads null. */
export const batteryOf = (text: string | null) => {
  const [percent, status] = (text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
  return percent === undefined || Number.isNaN(percent)
    ? null
    : { isOnBattery: status === 1 || status === 4 || status === 5, percent };
};

/** 90 °C in Kelvin (and tenths of Kelvin for `HighPrecisionTemperature`). */
const HOT_KELVIN = 363;
const HOT_TENTHS_KELVIN = 3630;

/**
 * Parses `Win32_PerfFormattedData_Counters_ThermalZoneInformation` lines (`"<temp>|<highPrec>|<throttle>|<passive>"`, pure):
 * hot when any zone is >= 90 °C, reports thermal throttle reasons, or has passive limit under 50% (mirroring macOS).
 * Uses `|` so an empty/null WMI field never shifts columns. Returns false cleanly when counters are absent.
 */
export const isThermalHotOf = (text: string | null): boolean => {
  if (text === null || text.trim() === "") {
    return false;
  }
  const parseField = (raw: string | undefined): number => {
    const s = raw?.trim() ?? "";
    return s === "" ? Number.NaN : Number(s);
  };
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    const [temp, highPrec, throttle, passive] = trimmed
      .split("|")
      .map(parseField);
    if (
      (temp !== undefined && !Number.isNaN(temp) && temp >= HOT_KELVIN) ||
      (highPrec !== undefined &&
        !Number.isNaN(highPrec) &&
        highPrec >= HOT_TENTHS_KELVIN) ||
      (throttle !== undefined && !Number.isNaN(throttle) && throttle > 0) ||
      (passive !== undefined &&
        !Number.isNaN(passive) &&
        passive > 0 &&
        passive < 50)
    ) {
      return true;
    }
  }
  return false;
};

/** Parses the combined battery + thermal PowerShell output separated by `---THERMAL---` (pure). */
export const windowsSensorsOf = (text: string | null) => {
  const [batteryPart = "", thermalPart = ""] = (text ?? "").split(
    "---THERMAL---"
  );
  return {
    battery: batteryOf(batteryPart),
    isHot: isThermalHotOf(thermalPart),
  };
};

/** `sizeof(LASTINPUTINFO)`: `UINT cbSize` (4) + `DWORD dwTime` (4). */
const LAST_INPUT_INFO_SIZE = 8;

/** `2^32` ms: wraparound modulus for 32-bit `GetTickCount()` and `LASTINPUTINFO.dwTime`. */
const TICK_COUNT_MOD = 0x1_0000_0000;

/** Seconds since last input from 32-bit `GetTickCount()` and `LASTINPUTINFO.dwTime`, handling 49.7-day wraparound (pure). */
export const idleSecondsOf = (tickCount: number, lastInputTick: number) =>
  ((tickCount - lastInputTick + TICK_COUNT_MOD) % TICK_COUNT_MOD) / 1000;

export interface IdleKernel {
  getLastInputTime: () => number | null;
  getTickCount: () => number;
}

function windowsIdleKernel(): IdleKernel {
  const user32 = dlopen("user32.dll", {
    GetLastInputInfo: { args: [FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
  const kernel32 = dlopen("kernel32.dll", {
    GetTickCount: { args: [], returns: FFIType.u32 },
  }).symbols;
  return {
    getLastInputTime: () => {
      const info = new Uint8Array(LAST_INPUT_INFO_SIZE);
      const view = new DataView(info.buffer);
      view.setUint32(0, LAST_INPUT_INFO_SIZE, true);
      return user32.GetLastInputInfo(info) !== 0
        ? view.getUint32(4, true)
        : null;
    },
    getTickCount: () => kernel32.GetTickCount(),
  };
}

let cachedIdleKernel: IdleKernel | null | undefined;

/** Seconds since last Windows keyboard/mouse input via `GetLastInputInfo`; null if unavailable or FFI fails. */
export function readWindowsIdleSeconds(
  loadKernel?: () => IdleKernel
): number | null {
  try {
    let kernel: IdleKernel | null;
    if (loadKernel !== undefined) {
      kernel = loadKernel();
    } else {
      if (cachedIdleKernel === undefined) {
        cachedIdleKernel = windowsIdleKernel();
      }
      kernel = cachedIdleKernel;
    }
    if (!kernel) {
      return null;
    }
    const lastInput = kernel.getLastInputTime();
    return lastInput === null
      ? null
      : idleSecondsOf(kernel.getTickCount(), lastInput);
  } catch {
    if (loadKernel === undefined) {
      cachedIdleKernel = null;
    }
    return null;
  }
}

const run = (args: string[]) => exec(args, { timeout: 20_000 });
const powercfg = (...args: string[]) => run(["powercfg", ...args]);
const readValues = () =>
  Promise.all(
    VALUES.map(([sub, name]) =>
      powercfg("/q", "SCHEME_CURRENT", sub, name).then((r) =>
        r.code === 0 ? indexesOf(r.stdout) : null
      )
    )
  );

const setAll = async (
  kept: Kept | ((key: string) => { ac: number; dc: number })
) => {
  for (const [sub, name] of VALUES) {
    const v = typeof kept === "function" ? kept(name) : kept[name];
    if (v === undefined) {
      continue;
    }
    const ac = await powercfg(
      "/setacvalueindex",
      "SCHEME_CURRENT",
      sub,
      name,
      String(v.ac)
    );
    const dc = await powercfg(
      "/setdcvalueindex",
      "SCHEME_CURRENT",
      sub,
      name,
      String(v.dc)
    );
    if (ac.code !== 0 || dc.code !== 0) {
      return false;
    }
  }
  return (await powercfg("/setactive", "SCHEME_CURRENT")).code === 0;
};

export const WINDOWS_POWER: HostPower = {
  stayAwake: () => undefined,
  grant: () => Promise.resolve(true),
  hold: async (isOn) => {
    if (isOn) {
      const values = await readValues();
      // His values are kept before anything changes; one Life can't read is never made up, so nothing is held.
      if (values.some((v) => v === null)) {
        return false;
      }
      if (readJson<Kept>(PRIOR_FILE()) === undefined && !isPlanHeldOf(values)) {
        writeJson(
          PRIOR_FILE(),
          Object.fromEntries(VALUES.map(([, name], i) => [name, values[i]]))
        );
      }
      return await setAll(() => ({ ac: 0, dc: 0 }));
    }
    const prior = readJson<Kept>(PRIOR_FILE());
    if (prior === undefined) {
      return true;
    }
    const ok = await setAll(prior);
    if (ok) {
      rmSync(PRIOR_FILE(), { force: true });
    }
    return ok;
  },
  read: async (): Promise<PowerNow> => {
    const [values, sensors] = await Promise.all([
      readValues(),
      run(
        powershellCommandOf(
          '$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { "$($b.EstimatedChargeRemaining) $($b.BatteryStatus)" }; Write-Output "---THERMAL---"; try { Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction Stop | ForEach-Object { "$($_.Temperature)|$($_.HighPrecisionTemperature)|$($_.ThrottleReasons)|$($_.PercentPassiveLimit)" } } catch {}'
        )
      ).then((r) =>
        r.code === 0
          ? windowsSensorsOf(r.stdout)
          : { battery: null, isHot: false }
      ),
    ]);
    return {
      battery: sensors.battery?.percent ?? null,
      isGranted: true,
      idleSeconds: readWindowsIdleSeconds(),
      isHeld: isPlanHeldOf(values),
      isHot: sensors.isHot,
      isOnBattery: sensors.battery?.isOnBattery ?? false,
    };
  },
  revoke: async () => {
    await WINDOWS_POWER.hold(false);
  },
  sleepNow: async () => {
    // rundll32's SetSuspendState ignores its arguments and hibernates when hibernation is on: suspend through .NET instead.
    const r = await run(
      powershellCommandOf(
        "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"
      )
    );
    if (r.code !== 0) {
      throw notDone("Windows refused to sleep now.");
    }
  },
};
