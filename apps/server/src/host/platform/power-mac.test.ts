import { expect, test } from "bun:test";

import { grantScriptOf, powerNowOf, sudoersRuleOf } from "./power-mac";

test("never-sleep-sudoers: exactly two literal pmset commands for one user, and a name sudoers can't take is refused", () => {
  expect(sudoersRuleOf("alex")).toBe(
    "alex ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 1\nalex ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0\n"
  );
  expect(sudoersRuleOf("alex")).not.toContain("*");
  for (const bad of ["alex ALL=(ALL) ALL", "a;b", "", "al'ex", "ALL", "ALEX"]) {
    expect(() => sudoersRuleOf(bad)).toThrow("Not done");
  }
  // visudo checks the file before it is installed root-owned and read-only.
  const script = grantScriptOf(sudoersRuleOf("alex"));
  expect(script.indexOf("visudo -cf")).toBeLessThan(
    script.indexOf("install -m 0440 -o root -g wheel")
  );
  expect(script).toStartWith("set -e");
});

test("never-sleep-reads-pmset: battery, power source, the hold and heat from pmset's own words", () => {
  const g = " SleepDisabled\t\t1\n sleep 1\n";
  const onPower =
    "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4056)\t100%; charged; 0:00 remaining present: true\n";
  const onBattery =
    "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4056)\t9%; discharging; 0:40 remaining present: true\n";
  const cool =
    "Note: No thermal warning level has been recorded\nNote: No performance warning level has been recorded\n";
  expect(
    powerNowOf({
      batt: onPower,
      g,
      hid: '    |   "HIDIdleTime" = 90000000000\n',
      isGranted: true,
      therm: cool,
    })
  ).toEqual({
    battery: 100,
    hasBattery: true,
    idleSeconds: 90,
    isGranted: true,
    isHeld: true,
    isHot: false,
    isOnBattery: false,
  });
  expect(
    powerNowOf({
      batt: onBattery,
      g: " SleepDisabled\t\t0\n",
      hid: null,
      isGranted: false,
      therm: cool,
    })
  ).toMatchObject({
    battery: 9,
    isHeld: false,
    isOnBattery: true,
  });
  // A Mac mini: no battery, never on one.
  expect(
    powerNowOf({
      batt: "Now drawing from 'AC Power'\n",
      g,
      hid: null,
      isGranted: true,
      therm: cool,
    })
  ).toMatchObject({
    battery: null,
    isOnBattery: false,
  });
  expect(
    powerNowOf({
      batt: null,
      g: null,
      hid: null,
      isGranted: true,
      therm: "Thermal warning level set to 2.\n",
    })
  ).toMatchObject({
    isHeld: false,
    isHot: true,
    isOnBattery: null,
  });
  expect(
    powerNowOf({
      batt: null,
      g,
      hid: null,
      isGranted: true,
      therm: "CPU_Speed_Limit \t= 40\n",
    }).isHot
  ).toBe(true);
});

test("never-sleep-reads-unknown-battery: on battery with no percent read, the level is unknown, never NaN", () => {
  expect(
    powerNowOf({
      batt: "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4056)\n",
      g: null,
      hid: null,
      isGranted: true,
      therm: null,
    })
  ).toMatchObject({ battery: null, idleSeconds: null, isOnBattery: true });
});
