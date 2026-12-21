// macOS' never sleep: `pmset disablesleep` is the only switch that keeps a Mac awake with its lid closed, and it needs root.
// One admin prompt (`grant`) installs a sudoers rule for exactly two commands; from then on Life runs them with `sudo -n`.

import { userInfo } from "node:os";

import { exec } from "../../core/proc";
import type { HostPower, PowerNow } from "./never-sleep";

const PMSET = "/usr/bin/pmset";
const RULE_FILE = "/etc/sudoers.d/life";
const holdArgs = (isOn: boolean) => [
  PMSET,
  "-a",
  "disablesleep",
  isOn ? "1" : "0",
];

/** The sudoers rule: two literal commands, no wildcard, for one user (pure). */
export const sudoersRuleOf = (user: string) => {
  if (!/^[a-z_][a-z0-9_.-]*$/i.test(user)) {
    throw new Error(`Not done: "${user}" is not a user name sudoers can take.`);
  }
  return (
    [true, false]
      .map((on) => `${user} ALL=(root) NOPASSWD: ${holdArgs(on).join(" ")}`)
      .join("\n") + "\n"
  );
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
const ON_BATTERY = /'Battery Power'/;
const HAS_BATTERY = /InternalBattery/;
const SLEEP_DISABLED = /SleepDisabled\s+(\d)/;
const THERMAL_WARNING = /warning level[^\n]*?(\d+)/i;
const SPEED_LIMIT = /CPU_Speed_Limit\s*=\s*(\d+)/;

/** What `pmset -g`, `-g batt` and `-g therm` say (pure); a tool that failed reads null. */
export function powerNowOf(o: {
  batt: string | null;
  g: string | null;
  therm: string | null;
  isGranted: boolean;
}): PowerNow {
  const hasBattery = o.batt !== null && HAS_BATTERY.test(o.batt);
  const warning = Number(o.therm?.match(THERMAL_WARNING)?.[1] ?? 0);
  const speed = Number(o.therm?.match(SPEED_LIMIT)?.[1] ?? 100);
  return {
    battery: hasBattery ? Number(o.batt?.match(BATTERY)?.[1]) : null,
    isGranted: o.isGranted,
    isHeld: o.g?.match(SLEEP_DISABLED)?.[1] === "1",
    // A thermal warning, or the CPU held under half speed by heat.
    isHot: warning > 0 || speed < 50,
    isOnBattery: o.batt === null ? null : hasBattery && ON_BATTERY.test(o.batt),
  };
}

const read = (cmd: string[]) =>
  exec(cmd, { timeout: 20_000 }).then((r) => (r.code === 0 ? r.stdout : null));
const isOk = (cmd: string[]) =>
  exec(cmd, { timeout: 20_000 }).then((r) => r.code === 0);

export const MAC_POWER: HostPower = {
  grant: async () => {
    const script = grantScriptOf(sudoersRuleOf(userInfo().username));
    const ok = await isOk([
      "osascript",
      "-e",
      `do shell script ${appleScriptStringOf(script)} with administrator privileges with prompt ${appleScriptStringOf("Life needs your password once to keep this Mac awake with its lid closed.")}`,
    ]);
    return ok && (await isOk(["sudo", "-n", "-l", ...holdArgs(true)]));
  },
  hold: (isOn) => isOk(["sudo", "-n", ...holdArgs(isOn)]),
  read: async () => {
    const [g, batt, therm, isGranted] = await Promise.all([
      read([PMSET, "-g"]),
      read([PMSET, "-g", "batt"]),
      read([PMSET, "-g", "therm"]),
      isOk(["sudo", "-n", "-l", ...holdArgs(true)]),
    ]);
    return powerNowOf({ batt, g, isGranted, therm });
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
      throw new Error("Not done: macOS refused to sleep now.");
    }
  },
};
