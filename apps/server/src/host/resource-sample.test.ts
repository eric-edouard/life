import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readResourceSamples } from "../memory/run-log";
import { groupsOf, parsePs, readAgentPids, systemOf } from "./resource-sample";

// As `ps -axww` shows them: the command line alone.
const PS = `
    1     0   0.0   1000 /sbin/launchd
  100     1   2.0  51200 /Applications/Life.app/Contents/MacOS/Life
  101   100  10.5 102400 /Applications/Life.app/Contents/Helpers/life watch
  102   101   4.5  20480 /usr/bin/git status
  103   100   1.0  10240 /Applications/Life.app/Contents/Helpers/life desk
  104   103  30.0 204800 node claude-agent-acp
  105   104   5.0  10240 /bin/zsh -c ls
  108   103   5.0  10240 /bin/zsh -c pwd
  107   104   1.0  10240 /usr/bin/grep agt_0c0c0c0c0c0c x
  106   100   1.0  10240 /Applications/Life.app/Contents/Helpers/life-foundation-model
  203     1   6.0  81920 /Users/x/Library/Application Support/lifelog/identity/venv/bin/python3 /Applications/Life.app/Contents/Resources/identity/app.py
  300     1   0.5  40960 .venv/bin/python -m synapse.app.homeserver -c homeserver.yaml
  301     1   0.2  20480 ./bridge -c /Users/x/Library/Application Support/lifelog/bridges/whatsapp/config.yaml
  400     1  50.0 999999 /Applications/Safari.app/Contents/MacOS/Safari
  401     1   9.0  10240 /opt/bin/rg life-entry.ts docs /Applications/Life.app/Contents/Helpers/life watch
  402     1   9.0  10240 /usr/bin/grep agt_0b0b0b0b0b0b ./bridge -c /x/whatsapp/config.yaml
  403     1   9.0  10240 /usr/bin/grep Life.app/Contents/Helpers/life watch LIFE_BRIDGE=whatsapp
  404     1   9.0  10240 /usr/bin/grep build/Life.app/Contents/Helpers/life example
  405   100   1.0  10240 /Applications/Life.app/Contents/Helpers/life example
  500     1   2.0  20480 /Applications/Life.app/Contents/Helpers/lifelog-server
  501     1   1.0  10240 /Applications/Life.app/Contents/Helpers/lifelog-quiet
  502     1  10.0 102400 /Applications/Life.app/Contents/Helpers/llama/llama-server --embedding --port 47615
`;

test("a process counts under its nearest named program, an agent's tools under the agent; a program that only names one of Life's is left out", () => {
  expect(groupsOf(parsePs(PS), new Map([[104, "agt_0a0a0a0a0a0a"]]))).toEqual({
    "agent.agt_0a0a0a0a0a0a": [36, 220],
    "bridge.whatsapp": [0.2, 20],
    embedder: [10, 100],
    foundation: [1, 10],
    homeserver: [0.5, 40],
    "life.app": [2, 50],
    "life.desk": [6, 20],
    "life.other": [1, 10],
    "life.watch": [15, 120],
    "voice.identity": [6, 80],
    "voice.lifelog-quiet": [1, 10],
    "voice.lifelog-server": [2, 20],
  });
});

test("the agent pids are the desk's records at spawn, one file a runtime; none without a record", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-agent-pids-"));
  writeFileSync(join(dir, "104"), "agt_0a0a0a0a0a0a");
  writeFileSync(join(dir, "105"), "agt_0b0b0b0b0b0b\n");
  expect(readAgentPids(dir)).toEqual(
    new Map([
      [104, "agt_0a0a0a0a0a0a"],
      [105, "agt_0b0b0b0b0b0b"],
    ])
  );
  expect(readAgentPids(join(dir, "gone"))).toEqual(new Map());
});

test("the system's side of a sample, from its tools' own words; a tool that failed is null, a true 0 stays", () => {
  expect(
    systemOf({
      batt: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t87%; charging; 0:40 remaining",
      df: "Filesystem 1024-blocks Used Available Capacity\n/dev/disk3s1 976000000 500000000 97656250 84% /",
      load: "{ 3.10 2.50 2.00 }",
      pressure: "System-wide memory free percentage: 0%",
      swap: "total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)",
      therm: "Note: No thermal warning level has been recorded",
    })
  ).toEqual({
    battery: 87,
    diskFreeGb: 100,
    load: [3.1, 2.5, 2],
    memFree: 0,
    power: "ac",
    swapMb: 1025,
    thermal: "nominal",
  });
  expect(
    systemOf({
      batt: null,
      df: null,
      load: null,
      pressure: null,
      swap: null,
      therm: null,
    })
  ).toEqual({
    battery: null,
    diskFreeGb: null,
    load: null,
    memFree: null,
    power: null,
    swapMb: null,
    thermal: null,
  });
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
  const read = readResourceSamples(now, dir);
  expect(read.hour.map((s) => (s.load as number[])[0])).toEqual([2, 3, 4]);
  expect(read.latest).toEqual({
    load: [4, 0, 0],
    time: "2026-11-21T00:10:00.000Z",
  });
});
