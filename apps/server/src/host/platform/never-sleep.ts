// Never sleep (`host.neverSleep`): the host stays awake with its lid closed so the phone always reaches Life. The watcher
// owns it (a KeepAlive job, so a crash restarts the guard): each minute it matches the OS to the setting, and lifts it on a
// low battery or a hot machine. Each platform's `power` does the OS part (`power-mac.ts`, `windows/power-windows.ts`).

import { join } from "node:path";

import { iso, realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import { settings } from "../../core/settings";
import { hostPlatform } from "./host-platform";
import type { HostPower, PowerNow } from "./host-platform-contract";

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
  // On battery with no level read: lift, never hold a machine awake blind.
  if (
    now.isOnBattery === true &&
    (now.battery === null ||
      now.battery <= (now.isHeld ? LOW_BATTERY : RESUME_BATTERY))
  ) {
    return "battery";
  }
  return now.isGranted ? "on" : "needsGrant";
}

/** The setting: on unless `false` (an always-on server is the point of a host). */
export const isNeverSleepWanted = () => settings().host?.neverSleep !== false;

/**
 * Life's own record: whether the hold in place is Life's (Life lifts only its own; a hold he set by hand stays his), and
 * when he last put the host to sleep (`sleptAt`: no hold again until his own input after it, so a dark wake stays asleep).
 */
interface Kept {
  held: boolean;
  sleptAt?: string;
}
const KEPT_FILE = () => join(LIFE_STATE_DIR, "never-sleep.json");
const readKept = (): Kept => readJson<Kept>(KEPT_FILE()) ?? { held: false };
const keep = (kept: Kept) => writeJson(KEPT_FILE(), kept);

/** Whether he put it to sleep and hasn't touched it since (pure): no input known counts as touched. */
export const isLeftAsleepOf = (
  sleptAt: string | undefined,
  idleSeconds: number | null,
  nowMs: number
) =>
  sleptAt !== undefined &&
  idleSeconds !== null &&
  idleSeconds * 1000 > nowMs - Date.parse(sleptAt);

/** One watcher tick: the OS made to match `neverSleepOf`. Returns the state it settled on. */
export async function reconcileNeverSleep(
  power: HostPower = hostPlatform.power
) {
  const now = await power.read();
  const state = neverSleepOf(isNeverSleepWanted(), now);
  if (!now.isGranted) {
    return state;
  }
  const kept = readKept();
  if (isLeftAsleepOf(kept.sleptAt, now.idleSeconds, realTime())) {
    return state;
  }
  if (state === "on") {
    // A hold already in place (his own, an older tool's) becomes Life's, so its failsafes cover it.
    if (now.isHeld || (await power.hold(true))) {
      keep({ held: true });
    }
  } else if (now.isHeld && kept.held && (await power.hold(false))) {
    keep({ held: false });
  }
  return state;
}

/** Life's own hold lifted (his Quit, a refused hold): a hold Life didn't place stays. False when the OS refused. */
export async function liftNeverSleep(power: HostPower = hostPlatform.power) {
  const kept = readKept();
  if (!kept.held) {
    return true;
  }
  const isLifted = await power.hold(false);
  if (isLifted) {
    keep({ ...kept, held: false });
  }
  return isLifted;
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

/** His Sleep now (`sleep_host`): lift never sleep, then sleep; the watcher holds it again only after his own input. */
export async function sleepHostNow(power: HostPower = hostPlatform.power) {
  const now = await power.read();
  if (now.isHeld && !(await power.hold(false))) {
    throw notDone(
      "Life couldn't lift never sleep, so the computer can't sleep now."
    );
  }
  keep({ held: false, sleptAt: iso(realTime()) });
  await power.sleepNow();
}
