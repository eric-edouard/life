// Keep awake while plugged in, or with the lid closed after explicit Mac authorization. The watcher
// owns it (Life's supervised child, restarted on a crash; it stops with Life, so his Quit lifts Life's own hold first):
// each minute it matches the OS to the setting, and lifts it on a low battery or a hot machine. Each platform's `power` does the OS part (`power-mac.ts`, `platform/power-windows.ts`).

import { join } from "node:path";

import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import { settings } from "../../core/settings";
import { hostPlatform } from "./host-platform";
import type { HostPower, PowerNow } from "./host-platform-contract";

/** Lifted on battery at or under this, held again only on power or above `RESUME_BATTERY` (no flapping at the edge). */
export const LOW_BATTERY = 10;
export const RESUME_BATTERY = 20;

export type NeverSleepState =
  | "on"
  | "off"
  | "battery"
  | "heat"
  | "pluggedIn"
  | "unplugged";

/** Fresh Macs explicitly opt out at init. Existing machines without an answer keep their policy. */
export const isNeverSleepWanted = (host = settings().host) =>
  host?.neverSleep !== false;

/** Windows manages its own power plan. A Mac can use idle prevention without installing or removing a rule. */
export const isPluggedInOnly = (now: PowerNow, preference?: boolean) =>
  !now.isGranted || (now.hasBattery !== undefined && preference === true);

/** Whether never sleep should be held now, and why (pure). */
export function neverSleepOf(
  isWanted: boolean,
  now: PowerNow,
  pluggedInOnly?: boolean
): NeverSleepState {
  if (!isWanted) {
    return "off";
  }
  if (now.isHot) {
    return "heat";
  }
  if (isPluggedInOnly(now, pluggedInOnly)) {
    return now.isOnBattery === false ? "pluggedIn" : "unplugged";
  }
  // On battery with no level read: lift, never hold a machine awake blind.
  if (
    now.isOnBattery === true &&
    (now.battery === null ||
      now.battery <= (now.isHeld ? LOW_BATTERY : RESUME_BATTERY))
  ) {
    return "battery";
  }
  return "on";
}

/** A saved choice isn't proof that macOS has released a lid hold yet. */
export function liveSleepOf(
  isWanted: boolean,
  now: PowerNow,
  pluggedInOnly?: boolean
) {
  const state = neverSleepOf(isWanted, now, pluggedInOnly);
  return now.hasBattery !== undefined && now.isHeld && state !== "on"
    ? "stillHeld"
    : state;
}

/**
 * Life's own record: whether the hold in place is Life's (Life lifts only its own; a hold he set by hand stays his), and
 * how long he had been idle when he put the host to sleep, then at each tick since (`idleAtSleep`): no hold again until
 * his own input after it, so a dark wake stays asleep.
 */
interface Kept {
  held: boolean;
  idleAtSleep?: number;
}
const KEPT_FILE = () => join(LIFE_STATE_DIR, "never-sleep.json");
const readKept = (): Kept => readJson<Kept>(KEPT_FILE()) ?? { held: false };
/** Whether the hold in place, if any, is Life's own. */
export const isHeldByLife = () => readKept().held;
const keep = (kept: Kept) => writeJson(KEPT_FILE(), kept);

/**
 * Whether he put it to sleep and hasn't touched it since (pure). Idle time only grows until his input resets it, on the
 * same clock asleep or awake, so it is compared with itself, never with the wall clock; no reading counts as touched.
 */
export const isLeftAsleepOf = (
  idleAtSleep: number | undefined,
  idleSeconds: number | null
) =>
  idleAtSleep !== undefined &&
  idleSeconds !== null &&
  idleSeconds >= idleAtSleep;

/** One watcher tick: the OS made to match `neverSleepOf`. Returns the state it settled on. */
export async function reconcileNeverSleep(
  power: HostPower = hostPlatform.power
) {
  const now = await power.read();
  const host = settings().host;
  const state = neverSleepOf(
    isNeverSleepWanted(host),
    now,
    host?.pluggedInOnly
  );
  const kept = readKept();
  const observed = liveSleepOf(
    isNeverSleepWanted(host),
    now,
    host?.pluggedInOnly
  );
  const isLeftAsleep = isLeftAsleepOf(kept.idleAtSleep, now.idleSeconds);
  power.stayAwake(state === "pluggedIn" && !isLeftAsleep);
  if (isLeftAsleep) {
    // Each untouched tick keeps its own reading: his input anywhere after it reads lower at the next tick.
    keep({ ...kept, idleAtSleep: now.idleSeconds ?? undefined });
    return observed;
  }
  if (!now.isGranted) {
    if (kept.idleAtSleep !== undefined) {
      keep({ held: kept.held });
    }
    return observed;
  }
  if (state === "on") {
    // A hold already in place (his own, another tool's) stays theirs: Life never lifts it, so either keeps the host awake.
    if (!now.isHeld) {
      if (!(await power.hold(true))) {
        keep({ held: false });
        if (now.hasBattery === undefined) return state;
        power.stayAwake(now.isOnBattery === false);
        return now.isOnBattery === false ? "pluggedIn" : "unplugged";
      }
      keep({ held: true });
    }
  } else if (kept.held) {
    if (now.isHeld && !(await power.hold(false))) return "stillHeld";
    // Cleared by someone else counts as lifted: a later hold is theirs, never Life's to lift.
    keep({ held: false });
  } else {
    return observed;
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
  const host = settings().host;
  return {
    battery: now.battery,
    hasBattery: now.hasBattery,
    isGranted: now.isGranted,
    isWanted: isNeverSleepWanted(host),
    isPluggedInOnly: isPluggedInOnly(now, host?.pluggedInOnly),
    isHeld: now.isHeld,
    isOnBattery: now.isOnBattery,
    state: liveSleepOf(isNeverSleepWanted(host), now, host?.pluggedInOnly),
  };
}

/** His Sleep now (`sleep_host`): lift never sleep, then sleep; the watcher holds it again only after his own input. */
export async function sleepHostNow(power: HostPower = hostPlatform.power) {
  const now = await power.read();
  if (now.isHeld && isHeldByLife() && !(await power.hold(false))) {
    throw notDone(
      "Life couldn't lift never sleep, so the computer can't sleep now."
    );
  }
  keep({
    held: false,
    ...(now.idleSeconds === null ? {} : { idleAtSleep: now.idleSeconds }),
  });
  await power.sleepNow();
}
