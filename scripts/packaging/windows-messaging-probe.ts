// What `check-windows-messaging.ts` drives: the installed Life on a disposable Windows runner, its processes, its tray, and
// its messaging server and bridges over their own APIs. Made-up data only.
import { Database } from "bun:sqlite";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

import { z } from "zod";

import { sha256Hex } from "../../apps/server/src/core/hash";
import { exec } from "../../apps/server/src/core/proc";
import { NETWORKS } from "../../apps/server/src/sources/shared/networks";

if (!(process.env.GITHUB_ACTIONS === "true" && process.platform === "win32")) {
  throw new Error("This proof requires a disposable Windows runner.");
}
export const SECOND = 1000;
export const MIN = 60 * SECOND;
export const MB = 1024 * 1024;
export const ROOT = join(import.meta.dir, "../..");
/** A variable every Windows runner sets. */
export const env = (name: string) => z.string().min(1).parse(process.env[name]);
export const temp = env("RUNNER_TEMP");

// Setup.exe installs in the user's own folder; Life's data goes in one
// with an accent and a space, as many Windows user names have: every check below runs under it.
export const installRoot = join(env("LOCALAPPDATA"), "LifeApp");
export const app = join(installRoot, "current");
export const exe = join(app, "life.exe");
const local = join(temp, "José Test");
export const machine = join(local, "Life");
export const bridges = join(machine, "bridges");
export const synapse = join(bridges, "synapse");
export const HOMESERVER = "http://127.0.0.1:8008";
export const OWNER = "@owner:life.local";
const windows = env("SystemRoot");
export const system32 = join(windows, "System32");
export const POWERSHELL = join(
  system32,
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe"
);
export const CLOSED =
  "Life isn't running its messaging server. Open Life and try again.";
/** The network whose bridge the faults and the update use. */
export const FIRST = "messenger";
export const names = NETWORKS.map((n) => n.name);
export const packaged = (network: string) =>
  join(app, "bridges", `${network}.exe`);
export const installed = (network: string) =>
  join(bridges, network, "bridge.exe");

/** A person's PC: Windows' own folders on PATH, and nothing of the runner's. */
export const personal: Record<string, string> = {
  LOCALAPPDATA: local,
  PATH: [
    system32,
    windows,
    join(system32, "Wbem"),
    join(system32, "WindowsPowerShell", "v1.0"),
  ].join(";"),
  TEMP: join(local, "Temp"),
  TMP: join(local, "Temp"),
  ...Object.fromEntries(
    [
      "APPDATA",
      "COMPUTERNAME",
      "HOMEDRIVE",
      "HOMEPATH",
      "PATHEXT",
      "ProgramData",
      "ProgramFiles",
      "ProgramFiles(x86)",
      "PUBLIC",
      "SystemDrive",
      "SystemRoot",
      "USERDOMAIN",
      "USERNAME",
      "USERPROFILE",
      "windir",
    ].flatMap((k) => {
      const value = process.env[k];
      return value === undefined ? [] : [[k, value]];
    })
  ),
};
mkdirSync(join(local, "Temp"), { recursive: true });

// Results.

const results: string[] = [];
let failures = 0;
function tell(line: string) {
  results.push(line);
  process.stdout.write(`${line}\n`);
}
export const measure = (what: string, value: string) =>
  tell(`MEASURE ${what}: ${value}`);
export const seconds = (ms: number) => `${(ms / SECOND).toFixed(1)} s`;

/** One check: its line says what held, or why not. Past `limit` it fails and the next one runs. */
export async function check(
  name: string,
  limit: number,
  run: () => Promise<string>
) {
  const began = performance.now();
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    late.reject(new Error(`not done after ${seconds(limit)}`));
  }, limit);
  try {
    const said = await Promise.race([run(), late.promise]);
    tell(`PASS ${name} (${seconds(performance.now() - began)}): ${said}`);
  } catch (error) {
    failures += 1;
    const why = error instanceof Error ? error.message : String(error);
    tell(
      `FAIL ${name} (${seconds(performance.now() - began)}): ${why.replaceAll(/\s+/gu, " ").slice(0, 1500)}`
    );
  } finally {
    clearTimeout(timer);
  }
}
/** The results kept in `folder` and on the run's page; the exit code says whether every check passed. */
export function finish(folder: string): never {
  const summary = `${results.join("\n")}\n${failures === 0 ? "Every check passed" : `${failures} failed`}\n`;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "results.txt"), summary);
  appendFileSync(env("GITHUB_STEP_SUMMARY"), `\`\`\`\n${summary}\`\`\`\n`);
  process.stdout.write(`\n==== Results ====\n${summary}`);
  process.exit(failures === 0 ? 0 : 1);
}
export function must(isTrue: boolean, why: string): asserts isTrue {
  if (!isTrue) {
    throw new Error(why);
  }
}
export async function until<T>(
  what: string,
  ms: number,
  read: () => Promise<T | false | undefined>
): Promise<T> {
  const end = performance.now() + ms;
  let last = "";
  while (performance.now() < end) {
    try {
      const value = await read();
      if (value !== false && value !== undefined) {
        return value;
      }
    } catch (error) {
      last = `: ${error instanceof Error ? error.message : String(error)}`;
    }
    await Bun.sleep(500);
  }
  throw new Error(`${what}: not within ${seconds(ms)}${last}`);
}

// Processes.

export async function run(
  cmd: string[],
  ms: number,
  env?: Record<string, string | undefined>
) {
  const began = performance.now();
  const done = await exec(cmd, { env, timeout: ms });
  return {
    code: done.timedOut ? -1 : done.code,
    ms: performance.now() - began,
    said: `${done.stdout}\n${done.stderr}`.trim(),
  };
}
/** What a failed program said of it: its last error line and what follows, never the code Bun prints above one nor the stack below. */
export function whyOf(said: string) {
  const lines = Bun.stripANSI(said)
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "" && !/^\s+at .+\)?$/u.test(line));
  const error = lines.findLastIndex((line) => /^\s*\w*error: /iu.test(line));
  return (
    lines
      .slice(error === -1 ? -6 : error)
      .join("\n")
      .slice(0, 900) || "it said nothing"
  );
}
export async function runOk(
  cmd: string[],
  ms: number,
  env?: Record<string, string | undefined>
) {
  const done = await run(cmd, ms, env);
  must(
    done.code === 0,
    `${basename(cmd[0] ?? "")} ${cmd.slice(1, 4).join(" ")} ended ${done.code}: ${whyOf(done.said)}`
  );
  return done;
}
export const life = (args: string[], ms: number) =>
  run([exe, ...args], ms, personal);
export const lifeOk = (args: string[], ms: number) =>
  runOk([exe, ...args], ms, personal);
export const powershell = async (script: string, ms = MIN) =>
  (
    await runOk(
      [
        POWERSHELL,
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        // Its answers hold paths: UTF-8, or the accent comes back as another letter. `exit 0`: without it, a last
        // command that found nothing ends PowerShell with 1 and no words. A real error still stops before it.
        `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object Text.UTF8Encoding $false; ${script}; exit 0`,
      ],
      ms
    )
  ).said;

const Process = z.object({
  born: z.string(),
  cmd: z.string(),
  cpu: z.number(),
  memory: z.number(),
  name: z.string(),
  parent: z.number(),
  path: z.string(),
  pid: z.number(),
});
type Process = z.infer<typeof Process>;
const Listener = z.object({ address: z.string(), port: z.number() });
export async function processes(): Promise<Process[]> {
  const said = await powershell(
    "ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter \"Name='life.exe' or Name='python.exe' or Name='bridge.exe' or Name='powershell.exe'\" | ForEach-Object { @{ pid=[int]$_.ProcessId; parent=[int]$_.ParentProcessId; name=$_.Name; path=[string]$_.ExecutablePath; cmd=[string]$_.CommandLine; born=$_.CreationDate.ToString('o'); memory=[double]$_.WorkingSetSize; cpu=[double]($_.KernelModeTime + $_.UserModeTime) } })"
  );
  return z.array(Process).parse(JSON.parse(said));
}
export const RUNNER = /\bbridge"?\s+"?run\b/u;
const SERVER = "synapse.app.homeserver";
/** Short-lived `bridge.exe -c <tmp> -e` / `-g` invocations (`pendingAppKeys` / registration), not a running bridge. */
const ONE_SHOT_BRIDGE = /\s"?-[eg]"?(?:\s|$)/u;
/** What the messaging job runs. A venv's `python.exe` starts the real one: the server is the outer of the two. */
export function setOf(all: Process[]) {
  const servers = all.filter(
    (p) => p.name === "python.exe" && p.cmd.includes(SERVER)
  );
  return {
    bridges: names.flatMap((n) =>
      all
        .filter(
          (p) =>
            p.path.toLowerCase() === installed(n).toLowerCase() &&
            !ONE_SHOT_BRIDGE.test(p.cmd)
        )
        .map((p) => ({ ...p, network: n }))
    ),
    runners: all.filter((p) => p.name === "life.exe" && RUNNER.test(p.cmd)),
    servers: servers.filter((p) => !servers.some((q) => q.pid === p.parent)),
  };
}
export const added = () =>
  names.filter((n) => existsSync(join(bridges, n, "config.yaml")));
export const only = <T>(all: T[], what: string): T => {
  const [first] = all;
  must(first !== undefined, `no ${what} runs`);
  return first;
};
export const bridgeIn = (s: ReturnType<typeof setOf>, network: string) =>
  only(
    s.bridges.filter((b) => b.network === network),
    `${network} bridge`
  );
export const describe = (s: ReturnType<typeof setOf>) =>
  `${s.runners.length} runner, ${s.servers.length} server, bridges ${
    s.bridges
      .map((b) => b.network)
      .toSorted()
      .join(" ") || "none"
  }`;
/** One runner, one server and one of each added bridge, all answering, and still so 12 s later (a restart waits 10 s). */
export async function oneSet(ms = 90 * SECOND) {
  const isWhole = async () => {
    const s = setOf(await processes());
    const wanted = added();
    const isOne =
      s.runners.length === 1 &&
      s.servers.length === 1 &&
      s.bridges.length === wanted.length &&
      wanted.every((n) => s.bridges.some((b) => b.network === n));
    if (!isOne) {
      throw new Error(describe(s));
    }
    must(await serverAnswers(), "the server does not answer");
    await Promise.all(wanted.map(logins));
    return s;
  };
  await until("one server and one of each bridge", ms, isWhole);
  await Bun.sleep(12 * SECOND);
  return await isWhole();
}
export const kill = (pid: number) =>
  runOk(
    [join(system32, "taskkill.exe"), "/F", "/PID", String(pid)],
    15 * SECOND
  );
const isListening = async (port: number) =>
  (await powershell(
    `@(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue).Count`
  )) !== "0";
/** Every address the messaging programs listen on. */
export async function listeners() {
  const s = setOf(await processes());
  const pythons = (await processes()).filter(
    (p) => p.name === "python.exe" && p.cmd.includes(SERVER)
  );
  const pids = [...s.bridges, ...pythons].map((p) => p.pid);
  must(pids.length > 0, "nothing of messaging runs");
  const said = await powershell(
    `ConvertTo-Json -Compress @(Get-NetTCPConnection -State Listen | Where-Object { @(${pids.join(",")}) -contains $_.OwningProcess } | ForEach-Object { @{ address=[string]$_.LocalAddress; port=[int]$_.LocalPort } })`
  );
  return z.array(Listener).parse(JSON.parse(said));
}

// Life itself.

const isUp = () => isListening(46_200);
export async function openLife(env: Record<string, string> = {}) {
  Bun.spawn([exe], {
    env: { ...personal, ...env },
    stderr: "ignore",
    stdin: "ignore",
    stdout: "ignore",
  }).unref();
  await until("Life's gateway", 2 * MIN, isUp);
}
const left = async () =>
  (await processes()).filter(
    (p) => p.name !== "powershell.exe" || p.cmd.includes("tray.ps1")
  );
export async function killLife() {
  await powershell(
    `Get-Process life,bridge,python -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'python' -or $_.Path -like '${local}\\*' } | Stop-Process -Force -ErrorAction SilentlyContinue`
  );
  await until("Life to be gone", MIN, async () => (await left()).length === 0);
}
/** The tray and its update window, driven by the helper the update proof already carries (one copy of it, there). */
export async function tray(action: string, target: string) {
  const file = join(temp, "life-messaging-uia.ps1");
  const source = readFileSync(
    join(import.meta.dir, "check-windows-update.ps1"),
    "utf-8"
  ).replaceAll("\r\n", "\n");
  const helper = /\n\$uiaScript = @'\n(?<script>[\s\S]*?)\n'@\n/u.exec(source)
    ?.groups?.script;
  must(
    helper !== undefined,
    "check-windows-update.ps1 no longer carries its tray helper"
  );
  writeFileSync(file, helper);
  const pid = await until(
    "the tray",
    MIN,
    async () => (await processes()).find((p) => p.cmd.includes("tray.ps1"))?.pid
  );
  await runOk(
    [
      POWERSHELL,
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      file,
      "-Action",
      action,
      "-TrayPid",
      String(pid),
      "-Target",
      target,
      "-TimeoutSeconds",
      "150",
    ],
    4 * MIN
  );
}
/** Quit from the tray, as a person does; whatever outlives it is named, then ended so the next checks start clean. */
export async function quitLife() {
  try {
    // The tray ends while it answers this click, which can fail the call: what counts is what still runs after it.
    const clicked = await tray("open-tray-item", "Quit Life").then(
      () => undefined,
      (error: unknown) => error
    );
    await until("every process of Life to end", MIN, async () => {
      const still = await left();
      if (still.length > 0) {
        const why = clicked instanceof Error ? `; ${clicked.message}` : "";
        throw new Error(
          `${still.map((p) => `${p.name} ${p.pid}`).join(", ")}${why}`
        );
      }
      return true;
    });
  } finally {
    await killLife();
  }
}

// The server and the bridges, as Life's own readers reach them.

const Config = z.looseObject({
  appservice: z.looseObject({
    bot: z.looseObject({ username: z.string() }),
    port: z.number(),
    username_template: z.string(),
  }),
  // LINE's has no settings of its own.
  network: z.looseObject({}).nullish(),
  provisioning: z.looseObject({ shared_secret: z.string() }),
});
const Registration = z.object({
  as_token: z.string(),
  sender_localpart: z.string(),
});
export const configPath = (network: string) =>
  join(bridges, network, "config.yaml");
const yaml = (path: string): unknown =>
  Bun.YAML.parse(readFileSync(path, "utf-8"));
export const configOf = (network: string) =>
  Config.parse(yaml(configPath(network)));
export const registrationOf = (network: string) =>
  Registration.parse(yaml(join(bridges, network, "registration.yaml")));
export const portOf = (network: string) => configOf(network).appservice.port;
export async function call<T>(
  shape: z.ZodType<T>,
  token: string,
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const response = await fetch(`${HOMESERVER}${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { authorization: `Bearer ${token}` },
    method,
    signal: AbortSignal.timeout(15 * SECOND),
  });
  const said = await response.text();
  must(
    response.ok,
    `${method} ${path.split("?")[0]}: ${response.status} ${said.slice(0, 200)}`
  );
  return shape.parse(JSON.parse(said));
}
export const CLIENT = "/_matrix/client/v3";
export const Done = z.looseObject({});
export const Room = z.object({ room_id: z.string() });
export const ownerToken = () =>
  z
    .object({ token: z.string() })
    .parse(JSON.parse(readFileSync(join(bridges, "owner.json"), "utf-8")))
    .token;
export const mine = <T>(
  shape: z.ZodType<T>,
  method: string,
  path: string,
  body?: unknown
) => call(shape, ownerToken(), method, `${CLIENT}${path}`, body);
export async function serverAnswers() {
  const response = await fetch(`${HOMESERVER}/_matrix/client/versions`, {
    signal: AbortSignal.timeout(5 * SECOND),
  });
  return response.ok;
}
export async function logins(network: string) {
  const secret = configOf(network).provisioning.shared_secret;
  const response = await fetch(
    `http://127.0.0.1:${portOf(network)}/_matrix/provision/v3/whoami?user_id=${encodeURIComponent(OWNER)}`,
    {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(10 * SECOND),
    }
  );
  must(response.ok, `${network}'s bridge answered ${response.status}`);
  return z
    .object({ logins: z.array(z.unknown()).nullish() })
    .transform(({ logins: all }) => all?.length ?? 0)
    .parse(await response.json());
}
let sends = 0;
export const say = (
  room: string,
  body: string,
  txn = `proof-${(sends += 1)}`
) =>
  mine(
    Done,
    "PUT",
    `/rooms/${encodeURIComponent(room)}/send/m.room.message/${txn}`,
    { body, msgtype: "m.text" }
  );
const RoomEvent = z.object({
  content: z.looseObject({ body: z.string().optional() }),
  sender: z.string(),
  type: z.string(),
});
const Page = z.object({
  chunk: z.array(RoomEvent),
  end: z.string().optional(),
});
export async function messagesIn(room: string) {
  const all: z.infer<typeof RoomEvent>[] = [];
  let from = "";
  do {
    const page = await mine(
      Page,
      "GET",
      `/rooms/${encodeURIComponent(room)}/messages?dir=b&limit=500${from}`
    );
    all.push(...page.chunk);
    from =
      page.end === undefined ? "" : `&from=${encodeURIComponent(page.end)}`;
  } while (from !== "");
  return all.filter((e) => e.type === "m.room.message");
}
/** SQLite's own full check of the server's database and every bridge's. */
export function soundDatabases() {
  const files = [
    join(synapse, "homeserver.db"),
    ...added().map((n) => join(bridges, n, `${n}.db`)),
  ];
  for (const file of files) {
    const db = new Database(file, { readonly: true });
    try {
      const said = db
        .query<{ integrity_check: string }, []>("pragma integrity_check")
        .all();
      must(
        said.length === 1 && said[0]?.integrity_check === "ok",
        `${file.slice(bridges.length + 1)}: ${JSON.stringify(said).slice(0, 300)}`
      );
    } finally {
      db.close();
    }
  }
  return `${files.length} databases sound`;
}
export const digest = (file: string) => sha256Hex(readFileSync(file));
/** Bytes after a program's end change the file and not what it does: another build of the same bridge. */
export const rebuild = (file: string, words: string) =>
  appendFileSync(file, `\n${words}\n`);
