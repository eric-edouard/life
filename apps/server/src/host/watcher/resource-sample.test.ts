import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac } from "../../core/platform";
import { readSystemResourceSamples } from "../../memory/runs/run-log";
import { readProcessFootprint } from "../platform/process-footprint";
import { voiceServerLaunchOf } from "../processes/voice";
import {
  cpuPctBetween,
  cpuSince,
  cpuTimesOf,
  envTargetsOf,
  footprintGroupsOf,
  parseEnvs,
  parsePs,
  resourceGroupsOf,
  systemOf,
} from "./resource-sample";

const CONTENTS = "/Applications/Life.app/Contents";
/** The voice server's own command line, from the code that launches it: its group and its launch never drift apart. */
const voiceServer = voiceServerLaunchOf(
  {
    helpers: `${CONTENTS}/Helpers`,
    resources: `${CONTENTS}/Resources`,
    serverEnv: "",
    support: "",
  },
  false,
  [],
  {}
);
const VOICE_SERVER = [voiceServer.binary, ...voiceServer.args].join(" ");

// As `ps -axww` shows them: each command line.
const PS = `
    1     0   0.0   1000 /sbin/launchd
  100     1   2.0  51200 /Applications/Life.app/Contents/MacOS/Life
  101   100  10.5 102400 /Applications/Life.app/Contents/Helpers/life watch
  102   101   4.5  20480 /usr/bin/git status
  103   100   1.0  10240 /Applications/Life.app/Contents/Helpers/life agent-service
  104   103  30.0 204800 /Applications/Life.app/Contents/Resources/t3/bin/node /Applications/Life.app/Contents/Resources/t3/dist/bin.mjs --mode desktop
  105   104   5.0  10240 /opt/bin/claude --setting-sources=
  106   105   4.0  10240 /bin/zsh -c ls
  107   106   1.0  10240 /Applications/Life.app/Contents/Helpers/life watch
  108   103   2.0  10240 /usr/local/bin/codex app-server
  203     1   6.0  81920 /Users/x/Library/Application Support/Life/voice/identity/venv/bin/python3 /Applications/Life.app/Contents/Resources/identity/app.py
  300     1   0.5  40960 .venv/bin/python -m synapse.app.homeserver -c homeserver.yaml
  301     1   0.2  20480 ./bridge -c config.yaml
  400     1  50.0 999999 /Applications/Safari.app/Contents/MacOS/Safari
  401     1   9.0  10240 /opt/bin/rg life-entry.ts docs /Applications/Life.app/Contents/Helpers/life watch
  402     1   9.0  10240 /usr/bin/grep /Applications/Life.app/Contents/Resources/t3/bin/node ./bridge -c config.yaml
  407     1   9.0  10240 /Users/x/t3/bin/node other.mjs
  403     1   9.0  10240 /usr/bin/grep Life.app/Contents/Helpers/life watch LIFE_BRIDGE=whatsapp
  404     1   9.0  10240 /usr/bin/grep build/Life.app/Contents/Helpers/life example
  405   100   1.0  10240 /Applications/Life.app/Contents/Helpers/life example
  406   100   3.0  30720 /Applications/Life.app/Contents/Helpers/life chat-sync
  500     1   2.0  20480 ${VOICE_SERVER}
  502     1  10.0 102400 /Applications/Life.app/Contents/Helpers/llama/llama-server --embedding --port 47615
`;
const procs = parsePs(PS);

// As `ps -Eww -p` shows the processes `envTargetsOf` names: the command line, then the environment.
const ENVS = parseEnvs(`
  301 ./bridge -c config.yaml HOME=/x LIFE_BRIDGE=whatsapp
`);

test("a process counts under its nearest named program, every agent's runtime and tools under the agents' embedded T3 server; a program that only names one of Life's is left out", () => {
  expect(resourceGroupsOf(procs, ENVS)).toEqual({
    agents: [40, 230],
    "bridge.whatsapp": [0.2, 20],
    embedder: [10, 100],
    homeserver: [0.5, 40],
    "life.app": [2, 50],
    "life.agent-service": [3, 20],
    "life.chat-sync": [3, 30],
    "life.other": [1, 10],
    "life.watch": [15, 120],
    "voice.identity": [6, 80],
    "voice.server": [2, 20],
  });
});

test("resource-sample-footprint: each group's real footprint beside its RSS; a process that can't be read adds nothing, a group with none is absent", () => {
  const MB = 2 ** 20;
  const bytes = new Map([
    [101, 900 * MB],
    [102, 30 * MB],
    [301, 25 * MB],
    [400, 5000 * MB],
  ]);
  expect(footprintGroupsOf(procs, ENVS, (pid) => bytes.get(pid))).toEqual({
    "bridge.whatsapp": 25,
    "life.watch": 930,
  });
});

test("resource-sample-cpu: CPU is the time spent since the last sample, never ps's own moment; a new process or a reused pid counts all of its own", () => {
  const before = parsePs(`
  101 1 461:36.80 1000 life watch
  102 1   9:00.00 1000 git status`);
  const now = parsePs(`
  101 1 461:42.80 1000 life watch
  102 1   0:03.00 1000 git log
  103 1 1:00:30.00 1000 life archive`);
  expect(
    cpuSince(now, before, 60).map((p) => [p.pid, Math.round(p.cpu)])
  ).toEqual([
    [101, 10],
    [102, 5],
    [103, 6050],
  ]);
});

test("a live process's footprint is read on macOS; a pid with no process, or another system, gives undefined", () => {
  expect((readProcessFootprint(process.pid) ?? 0) > 2 ** 20).toBe(isMac);
  expect(readProcessFootprint(2 ** 30)).toBeUndefined();
});

test("resource-sample-env-targets: the environment is read for the bridges alone, never the agents' tree or the whole Mac", () => {
  expect(envTargetsOf(procs)).toEqual([301]);
  // T3's node outside the agent service is no agent's.
  expect(resourceGroupsOf(procs, ENVS).agents).toEqual([40, 230]);
  // A bridge launched the old way (no network in its arguments) is still named by its environment.
  expect(resourceGroupsOf(procs)["bridge.whatsapp"]).toBeUndefined();
});

test("the system's side of a sample, from its tools' own words; a tool that failed is null, a true 0 stays", () => {
  expect(
    systemOf({
      batt: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t87%; charging; 0:40 remaining",
      df: "Filesystem 1024-blocks Used Available Capacity\n/dev/disk3s1 976562500 500000000 97656250 84% /",
      level: "2\n",
      load: "{ 3.10 2.50 2.00 }",
      pressure: "System-wide memory free percentage: 0%",
      swap: "total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)",
      therm: "Note: No thermal warning level has been recorded",
    })
  ).toEqual({
    battery: 87,
    diskFreeGb: 100,
    diskTotalGb: 1000,
    load: [3.1, 2.5, 2],
    memFree: 0,
    memPressure: 2,
    power: "ac",
    swapMb: 1025,
    thermal: "nominal",
  });
  expect(
    systemOf({
      batt: null,
      df: null,
      level: null,
      load: null,
      pressure: null,
      swap: null,
      therm: null,
    })
  ).toEqual({
    battery: null,
    diskFreeGb: null,
    diskTotalGb: null,
    load: null,
    memFree: null,
    memPressure: null,
    power: null,
    swapMb: null,
    thermal: null,
  });
});

test("the whole computer's processor is its busy share between two readings, never its load average", () => {
  const at = (busy: number, idle: number) =>
    cpuTimesOf([
      {
        model: "made up",
        speed: 1,
        times: { idle, irq: 0, nice: 0, sys: 0, user: busy },
      },
    ]);
  expect(cpuPctBetween(at(100, 100), at(175, 125))).toBe(75);
  // No time between them says nothing.
  expect(cpuPctBetween(at(100, 100), at(100, 100))).toBeNull();
});

test("the last hour of samples is read back from the end of the log, across midnight and blocks, oldest first; never older or later lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-samples-"));
  const now = new Date("2026-11-21T00:20:00.000Z");
  const sample = (time: string, load: number) =>
    JSON.stringify({
      category: ["life", "watch", "sample"],
      kind: "resource.sample",
      level: "info",
      load: [load, 0, 0],
      msg: "resource sample",
      time,
    });
  // A line bigger than a read's block, with letters of two bytes, so a block's edge falls inside a line.
  const wide = JSON.stringify({
    kind: "mcp.call",
    time: "2026-11-20T23:50:00.000Z",
    x: "é".repeat(40_000),
  });
  writeFileSync(
    join(dir, "2026-11-20.jsonl"),
    `${[
      sample("2026-11-20T23:00:00.000Z", 1),
      sample("2026-11-20T23:45:00.000Z", 2),
      wide,
      sample("2026-11-20T23:59:00.000Z", 3),
    ].join("\n")}\n`
  );
  writeFileSync(
    join(dir, "2026-11-21.jsonl"),
    `${[
      sample("2026-11-21T00:10:00.000Z", 4),
      sample("2026-11-21T00:20:00.001Z", 5),
    ].join("\n")}\n${sample("2026-11-21T00:15:00.000Z", 6)}`
  );
  const read = readSystemResourceSamples(now, dir);
  expect(
    read.hour.map((s): unknown =>
      Array.isArray(s.load) ? s.load[0] : undefined
    )
  ).toEqual([2, 3, 4]);
  expect(read.latest).toEqual({
    load: [4, 0, 0],
    time: "2026-11-21T00:10:00.000Z",
  });
});

test("on Windows each process counts under the same groups, by its command line", () => {
  const app = "C:\\Users\\Sam Doe\\AppData\\Local\\LifeApp\\current";
  const life = `"${app}\\life.exe"`;
  const bare = (cmd: string, pid: number, ppid: number) => ({
    cmd,
    cpu: 1,
    pid,
    ppid,
    privateKb: 2048,
    rssKb: 1024,
  });
  const windows = [
    bare(life, 100, 4),
    bare("powershell.exe", 101, 100),
    bare(`${life} watch`, 102, 100),
    bare(`${life} voice run server`, 103, 100),
    bare(`${life} "${app}\\resources\\voice-server\\index.js"`, 104, 103),
    bare(`${life} voice run identity`, 105, 100),
    bare(
      `C:\\Life\\venv-1\\Scripts\\python.exe "${app}\\resources\\identity\\app.py"`,
      106,
      105
    ),
    bare("C:\\py\\python.exe -m synapse.app.homeserver -c h.yaml", 107, 108),
    bare(`${life} bridge run`, 108, 100),
    bare(
      `"C:\\Users\\Sam Doe\\bridges\\whatsapp\\bridge.exe" -c config.yaml`,
      109,
      108
    ),
    bare(`${life} agent-service`, 110, 100),
    bare(`"${app}\\resources\\t3\\bin\\node.exe" bin.mjs`, 111, 110),
    bare(`${life} watch`, 112, 111),
    bare(`${life} nope`, 113, 100),
  ];
  expect(
    Object.fromEntries(
      Object.entries(resourceGroupsOf(windows)).map(([g, [, rss]]) => [g, rss])
    )
  ).toEqual({
    agents: 2,
    "bridge.whatsapp": 1,
    homeserver: 1,
    "life.agent-service": 1,
    "life.app": 2,
    "life.bridge": 1,
    "life.other": 3,
    "life.watch": 1,
    "voice.identity": 1,
    "voice.server": 1,
  });
});
