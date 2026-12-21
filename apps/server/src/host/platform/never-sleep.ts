// Never sleep (`host.neverSleep`): the host stays awake with its lid closed so the phone always reaches Life. The watcher
// owns it (a KeepAlive job, so a crash restarts the guard): each minute it matches the OS to the setting, and lifts it on a
// low battery or a hot machine. Each platform's `power` does the OS part (`power-mac.ts`, `windows/power-windows.ts`).

import { join } from "node:path";

import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { settings } from "../../core/settings";
import { hostPlatform } from "./host-platform";

/** What the host's power reads now; null where the OS gave no answer. */
export interface PowerNow {
  battery: number | null;
  /** Never sleep can be held: macOS' one-time admin rule is in place (always true on Windows). */
  isGranted: boolean;
  /** Never sleep is held by the OS now (`SleepDisabled 1`, or the lid and standby set to stay on). */
  isHeld: boolean;
  isHot: boolean;
  isOnBattery: boolean | null;
}

/** The host's power operations, one implementation per platform. */
export interface HostPower {
  /** Puts the one-time admin rule in place (macOS asks for his password on the Mac); Windows needs none. */
  grant: () => Promise<boolean>;
  /** Holds (`true`) or lifts (`false`) never sleep; false when the OS refused. */
  hold: (isOn: boolean) => Promise<boolean>;
  read: () => Promise<PowerNow>;
  /** Removes the admin rule after lifting (setting off or uninstall). */
  revoke: () => Promise<void>;
  sleepNow: () => Promise<void>;
}

/** Lifted on battery at or under this, held again only on power or above `RESUME_BATTERY` (no flapping at the edge). */
export const LOW_BATTERY = 10;
export const RESUME_BATTERY = 20;

export type NeverSleepState = "on" | "off" | "battery" | "heat" | "needsGrant";

/** Whether never sleep should be held now, and why (pure). */
export function neverSleepOf(
  isWanted: boolean,
  now: PowerNow
): NeverSleepState {
  if (!isWanted) {
    return "off";
  }
  if (now.isHot) {
    return "heat";
  }
  const battery = now.battery ?? 100;
  if (
    now.isOnBattery === true &&
    battery <= (now.isHeld ? LOW_BATTERY : RESUME_BATTERY)
  ) {
    return "battery";
  }
  return now.isGranted ? "on" : "needsGrant";
}

/** The setting: on unless `false` (an always-on server is the point of a host). */
export const isNeverSleepWanted = () => settings().host?.neverSleep !== false;

/** Whether the hold now in place is Life's: Life lifts only its own (a hold he set by hand stays his). */
const HELD_FILE = () => join(LIFE_STATE_DIR, "never-sleep.json");
const isHeldByLife = () =>
  readJson<{ held: boolean }>(HELD_FILE())?.held === true;
const recordHeld = (held: boolean) => writeJson(HELD_FILE(), { held });

/** One watcher tick: the OS made to match `neverSleepOf`. Returns the state it settled on. */
export async function reconcileNeverSleep(
  power: HostPower = hostPlatform.power
) {
  const now = await power.read();
  const state = neverSleepOf(isNeverSleepWanted(), now);
  if (!now.isGranted) {
    return state;
  }
  if (state === "on") {
    // A hold already in place (his own, an older tool's) becomes Life's, so its failsafes cover it.
    if (now.isHeld || (await power.hold(true))) {
      recordHeld(true);
    }
  } else if (now.isHeld && isHeldByLife() && (await power.hold(false))) {
    recordHeld(false);
  }
  return state;
}

/** The Your host row's live line: what never sleep is doing now and why (Settings, `read_settings`' `hostPower`). */
export async function readHostPower(power: HostPower = hostPlatform.power) {
  const now = await power.read();
  return {
    battery: now.battery,
    isHeld: now.isHeld,
    isOnBattery: now.isOnBattery,
    state: neverSleepOf(isNeverSleepWanted(), now),
  };
}

/** His Sleep now (`sleep_host`): lift never sleep, then sleep; the watcher holds it again after he wakes the host. */
export async function sleepHostNow(power: HostPower = hostPlatform.power) {
  const now = await power.read();
  if (now.isHeld && !(await power.hold(false))) {
    throw new Error(
      "Not done: Life couldn't lift never sleep, so the computer can't sleep now."
    );
  }
  await power.sleepNow();
}
