import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "../../core/paths";
import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import type { HostPower, PowerNow } from "./host-platform-contract";
import {
  isLeftAsleepOf,
  liftNeverSleep,
  neverSleepOf,
  readHostPower,
  reconcileNeverSleep,
  sleepHostNow,
} from "./never-sleep";

const was = readSettings();
afterEach(() => {
  writeSettings(SETTINGS, was);
  rmSync(join(LIFE_STATE_DIR, "never-sleep.json"), { force: true });
});

const at = (o: Partial<PowerNow> = {}): PowerNow => ({
  battery: 80,
  idleSeconds: 5,
  isGranted: true,
  isHeld: false,
  isHot: false,
  isOnBattery: false,
  ...o,
});

/** A made-up host: what it reads, and every hold and sleep Life asked of it. */
const fakeHost = (now: PowerNow, refuses = false) => {
  const acts: string[] = [];
  const awake: boolean[] = [];
  const power: HostPower = {
    grant: () => Promise.resolve(true),
    hold: (isOn) => {
      acts.push(isOn ? "hold" : "lift");
      if (!refuses) {
        now.isHeld = isOn;
      }
      return Promise.resolve(!refuses);
    },
    read: () => Promise.resolve({ ...now }),
    revoke: () => Promise.resolve(),
    sleepNow: () => {
      acts.push("sleep");
      return Promise.resolve();
    },
    stayAwake: (isOn) => {
      awake.push(isOn);
    },
  };
  return { acts, awake, power };
};

test("never-sleep-decision: on by default, lifted on a low battery or heat, held again only past the margin", () => {
  expect(neverSleepOf(true, at())).toBe("on");
  expect(neverSleepOf(false, at({ isHeld: true }))).toBe("off");
  expect(neverSleepOf(true, at({ isHot: true, isHeld: true }))).toBe("heat");
  expect(neverSleepOf(true, at({ isGranted: false }))).toBe("pluggedIn");
  // Held at 11% on battery stays held; at 10% it lifts.
  expect(
    neverSleepOf(true, at({ battery: 11, isHeld: true, isOnBattery: true }))
  ).toBe("on");
  expect(
    neverSleepOf(true, at({ battery: 10, isHeld: true, isOnBattery: true }))
  ).toBe("battery");
  // Lifted, it waits for more than 20% (or power) so it never flaps at the edge.
  expect(neverSleepOf(true, at({ battery: 15, isOnBattery: true }))).toBe(
    "battery"
  );
  expect(neverSleepOf(true, at({ battery: 21, isOnBattery: true }))).toBe("on");
  expect(neverSleepOf(true, at({ battery: 5, isOnBattery: false }))).toBe("on");
  // On battery with no level read: lifted, never held blind.
  expect(
    neverSleepOf(true, at({ battery: null, isHeld: true, isOnBattery: true }))
  ).toBe("battery");
  // A desktop has no battery: never lifted for one.
  expect(neverSleepOf(true, at({ battery: null, isOnBattery: false }))).toBe(
    "on"
  );
});

test("never-sleep-reconcile: holds when wanted, lifts its own hold on a low battery and when turned off", async () => {
  const host = fakeHost(at());
  expect(await reconcileNeverSleep(host.power)).toBe("on");
  expect(await reconcileNeverSleep(host.power)).toBe("on");
  expect(host.acts).toEqual(["hold"]);

  const low = fakeHost(at({ battery: 9, isHeld: true, isOnBattery: true }));
  await reconcileNeverSleep(low.power);
  expect(low.acts).toEqual(["lift"]);

  const off = fakeHost(at());
  await reconcileNeverSleep(off.power);
  writeSettings(SETTINGS, { ...readSettings(), host: { neverSleep: false } });
  await reconcileNeverSleep(off.power);
  expect(off.acts).toEqual(["hold", "lift"]);
});

test("never-sleep-not-ours: a hold he or another tool set is never lifted by Life, on, off, on a low battery or hot", async () => {
  writeSettings(SETTINGS, { ...readSettings(), host: { neverSleep: false } });
  const his = fakeHost(at({ isHeld: true }));
  await reconcileNeverSleep(his.power);

  // Turned on, the hold already there stays his: no second hold, and no failsafe lifts it.
  writeSettings(SETTINGS, { ...readSettings(), host: { neverSleep: true } });
  await reconcileNeverSleep(his.power);
  his.power.read = () =>
    Promise.resolve(at({ battery: 8, isHeld: true, isOnBattery: true }));
  await reconcileNeverSleep(his.power);
  his.power.read = () => Promise.resolve(at({ isHeld: true, isHot: true }));
  await reconcileNeverSleep(his.power);
  writeSettings(SETTINGS, { ...readSettings(), host: { neverSleep: false } });
  await reconcileNeverSleep(his.power);
  expect(his.acts).toEqual([]);
});

test("never-sleep-cleared-elsewhere: Life's hold cleared by another tool is no longer Life's, so its next hold isn't lifted", async () => {
  const host = fakeHost(at({ battery: 15, isOnBattery: true }));
  writeSettings(SETTINGS, { ...readSettings(), host: { neverSleep: true } });
  host.power.read = () => Promise.resolve(at());
  await reconcileNeverSleep(host.power);
  // Another tool clears the flag while Life lets it sleep on a low battery, then sets it again.
  host.power.read = () =>
    Promise.resolve(at({ battery: 15, isOnBattery: true }));
  await reconcileNeverSleep(host.power);
  host.power.read = () =>
    Promise.resolve(at({ battery: 9, isHeld: true, isOnBattery: true }));
  await reconcileNeverSleep(host.power);
  expect(await liftNeverSleep(host.power)).toBe(true);
  expect(host.acts).toEqual(["hold"]);
});

test("never-sleep-no-grant: without macOS' admin rule Life holds and lifts nothing", async () => {
  const host = fakeHost(at({ isGranted: false }));
  expect(await reconcileNeverSleep(host.power)).toBe("pluggedIn");
  expect(host.acts).toEqual([]);
});

test("never-sleep-no-grant-awake: without the admin rule an open Mac stays awake on power only, and an explicit off, battery, heat or Sleep now lets it sleep", async () => {
  const awakeAt = async (o: Partial<PowerNow>) => {
    const host = fakeHost(at({ isGranted: false, ...o }));
    await reconcileNeverSleep(host.power);
    return host.awake;
  };
  expect(await awakeAt({})).toEqual([true]);
  expect(await awakeAt({ isGranted: true })).toEqual([false]);
  expect(await awakeAt({ battery: 100, isOnBattery: true })).toEqual([false]);
  expect(await awakeAt({ isOnBattery: null })).toEqual([false]);
  expect(await awakeAt({ isHot: true })).toEqual([false]);
  // Sleep now at 120 s idle: a dark wake lets it sleep again; his own input holds it, for good.
  await sleepHostNow(
    fakeHost(at({ idleSeconds: 120, isGranted: false })).power
  );
  expect(await awakeAt({ idleSeconds: 130 })).toEqual([false]);
  expect(await awakeAt({ idleSeconds: 5 })).toEqual([true]);
  expect(await awakeAt({ idleSeconds: 500 })).toEqual([true]);
  writeSettings(SETTINGS, { ...readSettings(), host: { neverSleep: false } });
  expect(await awakeAt({})).toEqual([false]);
});

test("sleep-now: never sleep is lifted first; a refused lift sleeps nothing and says so", async () => {
  const host = fakeHost(at());
  await reconcileNeverSleep(host.power);
  host.acts.length = 0;
  await sleepHostNow(host.power);
  expect(host.acts).toEqual(["lift", "sleep"]);

  await reconcileNeverSleep(fakeHost(at({ idleSeconds: 0 })).power);
  const stuck = fakeHost(at({ isHeld: true }), true);
  await expect(sleepHostNow(stuck.power)).rejects.toThrow("Not done");
  expect(stuck.acts).toEqual(["lift"]);
});

test("sleep-now-stays-asleep: after Sleep now no tick holds again until his own input", async () => {
  await reconcileNeverSleep(fakeHost(at()).power);
  // Idle 120 s when he taps Sleep now.
  const host = fakeHost(at({ idleSeconds: 120, isHeld: true }));
  await sleepHostNow(host.power);
  // Dark wakes: idle time counts on, however long the Mac slept by the wall clock.
  for (const idle of [120, 136, 149]) {
    host.power.read = () => Promise.resolve(at({ idleSeconds: idle }));
    await reconcileNeverSleep(host.power);
  }
  expect(host.acts).toEqual(["lift", "sleep"]);
  // He opens it, clicks once and leaves it: the next tick reads more than at the tap, less than at the last tick.
  host.power.read = () => Promise.resolve(at({ idleSeconds: 140 }));
  await reconcileNeverSleep(host.power);
  expect(host.acts).toEqual(["lift", "sleep", "hold"]);
  expect(isLeftAsleepOf(undefined, 3600)).toBe(false);
  expect(isLeftAsleepOf(120, null)).toBe(false);
});

test("never-sleep-quit: his Quit lifts Life's own hold and leaves his own", async () => {
  const host = fakeHost(at());
  await reconcileNeverSleep(host.power);
  expect(await liftNeverSleep(host.power)).toBe(true);
  expect(host.acts).toEqual(["hold", "lift"]);

  const his = fakeHost(at({ isHeld: true }));
  expect(await liftNeverSleep(his.power)).toBe(true);
  expect(his.acts).toEqual([]);
});

test("never-sleep-absent-means-on-vs-explicit-false: existing installs keep always-on while explicit false never holds", async () => {
  const absent = readSettings();
  writeSettings(SETTINGS, { ...absent, host: undefined });
  const existingHost = fakeHost(at());
  expect(await reconcileNeverSleep(existingHost.power)).toBe("on");
  expect(existingHost.acts).toEqual(["hold"]);

  writeSettings(SETTINGS, { ...absent, host: { neverSleep: false } });
  const declinedHost = fakeHost(at());
  expect(await reconcileNeverSleep(declinedHost.power)).toBe("off");
  expect(declinedHost.acts).toEqual([]);
});

test("plugged-in choice lifts Life's prior lid hold, never requests it again and leaves Windows alone", async () => {
  const laptop = fakeHost(at({ hasBattery: true }));
  await reconcileNeverSleep(laptop.power);
  writeSettings(SETTINGS, {
    ...readSettings(),
    host: { neverSleep: true, pluggedInOnly: true },
  });
  expect(await reconcileNeverSleep(laptop.power)).toBe("pluggedIn");
  expect(laptop.acts).toEqual(["hold", "lift"]);
  expect(laptop.awake.at(-1)).toBe(true);
  expect(
    neverSleepOf(true, at({ hasBattery: true, isOnBattery: true }), true)
  ).toBe("unplugged");
  expect(
    neverSleepOf(true, at({ hasBattery: null, isOnBattery: null }), true)
  ).toBe("unplugged");
  expect(neverSleepOf(true, at({ hasBattery: false, isHot: true }), true)).toBe(
    "heat"
  );
  expect(neverSleepOf(true, at(), true)).toBe("on");
});

test("a failed lid hold never counts as success", async () => {
  const refused = fakeHost(at({ hasBattery: true }), true);
  expect(await reconcileNeverSleep(refused.power)).toBe("pluggedIn");
  expect(refused.awake.at(-1)).toBe(true);
});

test("Sleep now does not remove another tool's hold", async () => {
  const other = fakeHost(at({ isHeld: true }));
  await sleepHostNow(other.power);
  expect(other.acts).toEqual(["sleep"]);
});

test("downgrading from closed lid reports the real hold until macOS releases it", async () => {
  const now = at({ hasBattery: true });
  const laptop = fakeHost(now);
  await reconcileNeverSleep(laptop.power);
  writeSettings(SETTINGS, {
    ...readSettings(),
    host: { neverSleep: true, pluggedInOnly: true },
  });
  expect((await readHostPower(laptop.power)).state).toBe("stillHeld");
  const stuck = fakeHost(now, true);
  expect(await reconcileNeverSleep(stuck.power)).toBe("stillHeld");
  expect(stuck.acts).toEqual(["lift"]);
  now.isOnBattery = true;
  expect((await readHostPower(stuck.power)).state).toBe("stillHeld");
  expect(await reconcileNeverSleep(laptop.power)).toBe("unplugged");
  expect((await readHostPower(laptop.power)).state).toBe("unplugged");
  const other = fakeHost(at({ hasBattery: true, isHeld: true }));
  expect(await reconcileNeverSleep(other.power)).toBe("stillHeld");
  expect(other.acts).toEqual([]);
});
