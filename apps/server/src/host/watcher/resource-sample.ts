import { SECOND } from "../../core/clock";
import { lifeProcessNamed } from "../../core/life-processes";
import { log } from "../../core/log";
import { TEST } from "../../core/paths";
import { exec } from "../../core/proc";
import { NETWORKS } from "../../sources/shared/networks";
import { hostPlatform } from "../platform/host-platform";
import { readProcessFootprint } from "../platform/process-footprint";

// What loads the Mac, once a minute: one `resource.sample` line (the watcher's minute, his own Life only). Per group
// of Life's processes, CPU %, RSS and physical footprint; the system's load, memory, swap, disk, battery and heat. Metadata only.

interface Proc {
  cmd: string;
  /** Processor seconds since it started; after `cpuSince`, % of one core. */
  cpu: number;
  pid: number;
  ppid: number;
  rssKb: number;
}

const PS_LINE = /^\s*(\d+)\s+(\d+)\s+([\d.:]+)\s+(\d+)\s+(.*)$/;
/** `ps`'s processor time (`461:36.80`, `7:41:36`) in seconds. */
const cpuSecondsOf = (time: string) =>
  time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
/** `ps -axww -o pid=,ppid=,time=,rss=,command=`'s lines: each process's command line. */
export const parsePs = (out: string): Proc[] =>
  out.split("\n").flatMap((line) => {
    const m = PS_LINE.exec(line);
    return m
      ? [
          {
            cmd: m[5] ?? "",
            cpu: cpuSecondsOf(m[3] ?? ""),
            pid: Number(m[1]),
            ppid: Number(m[2]),
            rssKb: Number(m[4]),
          },
        ]
      : [];
  });

/**
 * Each process's CPU as % of one core over the `seconds` since `before`. `ps`'s own `pcpu` weighs the last moments most,
 * and this runs beside the watcher's other minute jobs, so it showed their burst as the whole minute's. A process not
 * there before (or whose pid is another's now) used all its time since.
 */
export const cpuSince = (procs: Proc[], before: Proc[], seconds: number) => {
  const was = new Map(before.map((p) => [p.pid, p]));
  return procs.map((p) => {
    const old = was.get(p.pid);
    const spent = old && old.cpu <= p.cpu ? p.cpu - old.cpu : p.cpu;
    return { ...p, cpu: (spent / seconds) * 100 };
  });
};

// A process is known by the program it runs, at the start of its command line: an absolute path of whole folders,
// where only the folders Life's programs live in hold a space ("Application Support"), so a program that only names
// one of Life's in its arguments (`grep build/Life.app/…`) is never taken for it.
const AT = "^(?:/(?:Application Support|[^/ ]+))*";
/** The helper commands Life.app keeps running (`Supervisor.swift`), and the CLI's from a checkout; any other is `life.other`. */
const commandOf = (m: RegExpMatchArray) =>
  lifeProcessNamed(m[1])?.resourceGroup ?? "life.other";
/** Which of Life's groups a process is, first rule first; each names a fixed group. */
const RULES: [RegExp, (m: RegExpMatchArray) => string | undefined][] = [
  [new RegExp(`${AT}/llama-server .*--embedding`), () => "embedder"],
  [new RegExp(`${AT}/llama-server `), () => "describer"],
  // Bundled voice server launched as a separate OS process via the shared `life` binary (`BUN_BE_BUN=1`).
  [
    new RegExp(
      `${AT}/Life\\.app/Contents/Helpers/life .*Contents/Resources/voice-server/index\\.js\\b`
    ),
    () => "voice.server",
  ],
  [new RegExp(`${AT}/Life\\.app/Contents/Helpers/life (\\S+)`), commandOf],
  [new RegExp(`${AT}/Life\\.app/Contents/`), () => "life.app"],
  [/^\S*bun \S*\/life-entry\.ts (\S+)/u, commandOf],
  [new RegExp(`${AT}/identity/venv/bin/python3? `), () => "voice.identity"],
  [/^\.venv\/bin\/python -m synapse\.app\.homeserver /u, () => "homeserver"],
];
/** A bridge, run as `./bridge` in its folder, named at launch in its environment (`LIFE_BRIDGE`, `RUN_BRIDGES`). */
const BRIDGE_COMMAND = "./bridge -c config.yaml";
const BRIDGE = /\bLIFE_BRIDGE=([a-z]+)\b/;
const BRIDGES = new Set<string>(
  NETWORKS.map(
    (
      n
    ):
      | "whatsapp"
      | "telegram"
      | "line"
      | "instagram"
      | "messenger"
      | "linkedin" => n.name
  )
);
/**
 * The embedded T3 server (`runtimes/t3/t3-server.ts`: its bundled `bin/node`, the agent service's child), so every
 * registered agent's runtime and every tool it runs, all on that one server: taken only under the agent service.
 */
const EMBEDDED_T3 = new RegExp(`${AT}/bin/node `);

/** Each read process's command line then its environment (`ps -E`), by pid: only those `envTargetsOf` names. */
type Envs = ReadonlyMap<number, string>;

/** Process `p`'s environment as read, none when its pid now runs another command (it exited, the pid reused). */
const envOf = (p: Proc, envs: Envs) => {
  const env = envs.get(p.pid);
  return env?.startsWith(p.cmd) ? env.slice(p.cmd.length) : undefined;
};

const ruleOf = (p: Proc, envs: Envs): string | undefined => {
  const bridge = p.cmd.startsWith(BRIDGE_COMMAND)
    ? envOf(p, envs)?.match(BRIDGE)?.[1]
    : undefined;
  if (bridge && BRIDGES.has(bridge)) {
    return `bridge.${bridge}`;
  }
  const { cmd } = p;
  for (const [re, name] of RULES) {
    const m = cmd.match(re);
    if (m) {
      return name(m);
    }
  }
  return undefined;
};

/**
 * Each process's group: the nearest of itself and its ancestors that a rule names, so a helper's children add to it;
 * the agent service's embedded T3 server, and all under it, are `agents`.
 */
function groupsOf(procs: Proc[], envs: Envs) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const named = new Map<number, string | undefined>();
  const groupOf = (pid: number, depth = 0): string | undefined => {
    if (named.has(pid)) {
      return named.get(pid);
    }
    const p = byPid.get(pid);
    const above =
      p && p.ppid > 1 && depth < 64 ? groupOf(p.ppid, depth + 1) : undefined;
    // The agents' server is the agent service's child running T3's node; everything under it is the agents', whatever it says.
    const isAgents =
      above === "life.agent-service" && p && EMBEDDED_T3.test(p.cmd);
    const group =
      above === "agents" || isAgents
        ? "agents"
        : ((p && ruleOf(p, envs)) ?? above);
    named.set(pid, group);
    return group;
  };
  for (const p of procs) {
    groupOf(p.pid);
  }
  return named;
}

/** The processes whose environment a sample reads (`readEnvs`), so it never reads the whole Mac's: the bridges alone. */
export const envTargetsOf = (procs: Proc[]) =>
  procs.filter((p) => p.cmd.startsWith(BRIDGE_COMMAND)).map((p) => p.pid);

/** CPU % and RSS (MB) summed per group (`groupsOf`). */
export function resourceGroupsOf(procs: Proc[], envs: Envs = new Map()) {
  const groups = groupsOf(procs, envs);
  const sums: Record<string, [number, number]> = {};
  for (const p of procs) {
    const g = groups.get(p.pid);
    if (g) {
      const [cpu, rss] = sums[g] ?? [0, 0];
      sums[g] = [cpu + p.cpu, rss + p.rssKb / 1024];
    }
  }
  return Object.fromEntries(
    Object.entries(sums).map(([g, [cpu, rss]]) => [
      g,
      [Math.round(cpu * 10) / 10, Math.round(rss)],
    ])
  );
}

/**
 * Physical footprint (MB) summed per group (`groupsOf`), compressed and swapped pages included, which RSS leaves out. A
 * process `footprintOf` can't read (it exited since) adds nothing; a group with none read is absent.
 */
export function footprintGroupsOf(
  procs: Proc[],
  envs: Envs = new Map(),
  footprintOf = readProcessFootprint
) {
  const groups = groupsOf(procs, envs);
  const sums: Record<string, number> = {};
  for (const { pid } of procs) {
    const g = groups.get(pid);
    const bytes = g === undefined ? undefined : footprintOf(pid);
    if (g !== undefined && bytes !== undefined) {
      sums[g] = (sums[g] ?? 0) + bytes;
    }
  }
  return Object.fromEntries(
    Object.entries(sums).map(([g, bytes]) => [g, Math.round(bytes / 2 ** 20)])
  );
}

const LOAD = /([\d.]+)\s+([\d.]+)\s+([\d.]+)/;
const FREE = /free percentage:\s*(\d+)%/;
const SWAP_USED = /used = ([\d.]+)M/;
const SPACES = /\s+/u;
const BATTERY = /(\d+)%/;
const POWER: Record<string, string> = { false: "battery", true: "ac" };
const THERMAL_WARNING = /warning level[^\n]*?(\d+)/i;

/** Free disk in GB from `df -k /`'s output, or null when it failed. */
export const diskFreeGbOf = (df: string | null) => {
  const kb = Number(df?.trim().split("\n").at(-1)?.split(SPACES)[3]);
  return Number.isNaN(kb) ? null : Math.round((kb * 1024) / 1e9);
};

const numberOf = (text: string | null, re: RegExp) => {
  const m = text?.match(re)?.[1];
  return m === undefined ? null : Number(m);
};

/** The system's side of a sample, from its tools' outputs (pure); a tool that failed (null) gives null, never a 0. */
export function systemOf(o: {
  batt: string | null;
  df: string | null;
  load: string | null;
  pressure: string | null;
  swap: string | null;
  therm: string | null;
}) {
  const swap = numberOf(o.swap, SWAP_USED);
  const warning = numberOf(o.therm, THERMAL_WARNING);
  return {
    battery: numberOf(o.batt, BATTERY),
    diskFreeGb: diskFreeGbOf(o.df),
    load: o.load?.match(LOAD)?.slice(1, 4).map(Number) ?? null,
    memFree: numberOf(o.pressure, FREE),
    power: o.batt === null ? null : POWER[String(o.batt.includes("AC Power"))],
    swapMb: swap === null ? null : Math.round(swap),
    thermal:
      o.therm === null ? null : warning ? `warning ${warning}` : "nominal",
  };
}

const ENV_LINE = /^\s*(\d+)\s+(.*)$/;
/** `ps -Eww -o pid=,command=`'s lines for `pids`: each one's command line then its environment, by pid. */
export const parseEnvs = (out: string): Envs =>
  new Map(
    out.split("\n").flatMap((line) => {
      const m = ENV_LINE.exec(line);
      return m ? [[Number(m[1]), m[2] ?? ""] as const] : [];
    })
  );

/** The environments of `pids`, read live; one that exited has none. */
async function readEnvs(pids: number[]) {
  if (pids.length === 0) {
    return new Map();
  }
  const r = await exec(
    ["ps", "-Eww", "-o", "pid=,command=", "-p", pids.join(",")],
    {
      timeout: 20_000,
    }
  );
  return parseEnvs(r.stdout);
}

/** A tool's output, or null when it failed. */
const read = (cmd: string[]) =>
  exec(cmd, { timeout: 20_000 }).then((r) => (r.code === 0 ? r.stdout : null));

let isSampling = false;
let last: { at: number; procs: Proc[] } | undefined;
/**
 * One `resource.sample` line (a Mac's tools); a sample still running skips this one. The first after a start only reads
 * the processes, for the next to measure from. A test run reads none.
 */
export async function sampleResources() {
  if (TEST || !hostPlatform.sampleResources || isSampling) {
    return;
  }
  isSampling = true;
  const at = performance.now();
  try {
    const [ps, load, pressure, swap, df, batt, therm] = await Promise.all([
      read(["ps", "-axww", "-o", "pid=,ppid=,time=,rss=,command="]),
      read(["sysctl", "-n", "vm.loadavg"]),
      read(["memory_pressure", "-Q"]),
      read(["sysctl", "-n", "vm.swapusage"]),
      read(["df", "-k", "/"]),
      read(["pmset", "-g", "batt"]),
      read(["pmset", "-g", "therm"]),
    ]);
    const now = ps === null ? undefined : { at, procs: parsePs(ps) };
    const before = last;
    last = now ?? last;
    if (now && !before) {
      return;
    }
    const procs =
      now && before
        ? cpuSince(now.procs, before.procs, (now.at - before.at) / SECOND)
        : null;
    const envs = procs ? await readEnvs(envTargetsOf(procs)) : undefined;
    log("resource.sample", {
      footprintMb: procs && footprintGroupsOf(procs, envs),
      procs: procs && resourceGroupsOf(procs, envs),
      ...systemOf({ batt, df, load, pressure, swap, therm }),
    });
  } finally {
    isSampling = false;
  }
}
