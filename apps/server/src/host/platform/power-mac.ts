// macOS' never sleep: `pmset disablesleep` is the only switch that keeps a Mac awake with its lid closed, and it needs root.
// One admin prompt (`grant`) installs a sudoers rule for exactly two commands; from then on Life runs them with `sudo -n`.

import { existsSync } from "node:fs";
import { userInfo } from "node:os";

import { exec } from "../../core/proc";
import { notDone } from "../../core/refused";
import type { HostPower, PowerNow } from "./host-platform-contract";

const PMSET = "/usr/bin/pmset";
const RULE_FILE = "/etc/sudoers.d/life";
const holdArgs = (isOn: boolean) => [
  PMSET,
  "-a",
  "disablesleep",
  isOn ? "1" : "0",
];

/** The sudoers rule: two literal commands, no wildcard, for one user (pure). A lower-case first letter: never `ALL` or another alias. */
export const sudoersRuleOf = (user: string) => {
  if (!/^[a-z_][A-Za-z0-9_.-]*$/.test(user)) {
    throw notDone(`"${user}" is not a user name sudoers can take.`);
  }
  const lines = [true, false].map(
    (on) => `${user} ALL=(root) NOPASSWD: ${holdArgs(on).join(" ")}`
  );
  return `${lines.join("\n")}\n`;
};

/** The root script `grant` runs: check the rule with `visudo` before it goes in, so a bad file never breaks sudo (pure). */
export const grantScriptOf = (rule: string) =>
  [
    "set -e",
    'tmp="$(mktemp /tmp/life-sudoers.XXXXXX)"',
    `printf '%s' '${rule.replaceAll("'", "")}' > "$tmp"`,
    '/usr/sbin/visudo -cf "$tmp"',
    `/usr/bin/install -m 0440 -o root -g wheel "$tmp" ${RULE_FILE}`,
    'rm -f "$tmp"',
  ].join("; ");

/** An AppleScript string literal (pure). */
const appleScriptStringOf = (text: string) =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

const BATTERY = /(\d+)%/;
const ON_BATTERY = "'Battery Power'";
const HAS_BATTERY = "InternalBattery";
const SLEEP_DISABLED = /SleepDisabled\s+(\d)/;
const THERMAL_WARNING = /warning level[^\n]*?(\d+)/i;
const SPEED_LIMIT = /CPU_Speed_Limit\s*=\s*(\d+)/;
const HID_IDLE = /"HIDIdleTime"\s*=\s*(\d+)/;

/** What `pmset -g`, `-g batt` and `-g therm` say (pure); a tool that failed reads null. */
export function powerNowOf(o: {
  batt: string | null;
  g: string | null;
  hid: string | null;
  therm: string | null;
  isGranted: boolean;
}): PowerNow {
  const hasBattery = o.batt !== null && o.batt.includes(HAS_BATTERY);
  const warning = Number(o.therm?.match(THERMAL_WARNING)?.[1] ?? 0);
  const speed = Number(o.therm?.match(SPEED_LIMIT)?.[1] ?? 100);
  const percent = o.batt?.match(BATTERY)?.[1];
  const idle = o.hid?.match(HID_IDLE)?.[1];
  return {
    battery: hasBattery && percent !== undefined ? Number(percent) : null,
    hasBattery: o.batt === null ? null : hasBattery,
    // HIDIdleTime is in nanoseconds.
    idleSeconds: idle === undefined ? null : Number(idle) / 1e9,
    isGranted: o.isGranted,
    isHeld: o.g?.match(SLEEP_DISABLED)?.[1] === "1",
    // A thermal warning, or the CPU held under half speed by heat.
    isHot: warning > 0 || speed < 50,
    isOnBattery:
      o.batt?.includes(ON_BATTERY) === true
        ? true
        : o.batt?.includes("'AC Power'") === true
          ? false
          : null,
  };
}

const read = (cmd: string[]) =>
  exec(cmd, { timeout: 20_000 }).then((r) => (r.code === 0 ? r.stdout : null));
const isOk = (cmd: string[]) =>
  exec(cmd, { timeout: 20_000 }).then((r) => r.code === 0);

let awake: Bun.Subprocess | undefined;
/** `caffeinate -i` against idle sleep, tied to this process (`-w`), so it never outlives the watcher; started again if it died. */
function stayAwake(isOn: boolean) {
  const isRunning = awake !== undefined && awake.exitCode === null;
  if (isOn && !isRunning) {
    awake = Bun.spawn(
      ["/usr/bin/caffeinate", "-i", "-w", String(process.pid)],
      { stdio: ["ignore", "ignore", "ignore"], windowsHide: true }
    );
    awake.unref();
  } else if (!isOn) {
    awake?.kill();
    awake = undefined;
  }
}

export const MAC_POWER: HostPower = {
  grant: async () => {
    const script = grantScriptOf(sudoersRuleOf(userInfo().username));
    const ok = await isOk([
      "osascript",
      "-e",
      `do shell script ${appleScriptStringOf(script)} with administrator privileges with prompt ${appleScriptStringOf("Allow Life to keep this Mac awake with the lid closed.")}`,
    ]);
    return ok && existsSync(RULE_FILE);
  },
  hold: (isOn) => isOk(["sudo", "-n", ...holdArgs(isOn)]),
  read: async () => {
    const [g, batt, therm, hid] = await Promise.all([
      read([PMSET, "-g"]),
      read([PMSET, "-g", "batt"]),
      read([PMSET, "-g", "therm"]),
      read([
        "/usr/sbin/ioreg",
        "-c",
        "IOHIDSystem",
        "-d",
        "4",
        "-r",
        "-k",
        "HIDIdleTime",
      ]),
    ]);
    // Life's own rule (any NOPASSWD line of an admin would pass `sudo -n -l`).
    return powerNowOf({
      batt,
      g,
      hid,
      isGranted: existsSync(RULE_FILE),
      therm,
    });
  },
  revoke: async () => {
    await isOk(["sudo", "-n", ...holdArgs(false)]);
    await isOk([
      "osascript",
      "-e",
      `do shell script ${appleScriptStringOf(`rm -f ${RULE_FILE}`)} with administrator privileges`,
    ]);
  },
  sleepNow: async () => {
    if (!(await isOk([PMSET, "sleepnow"]))) {
      throw notDone("macOS refused to sleep now.");
    }
  },
  stayAwake,
};
