// Messaging on Windows, proved on the installed app (plan 2026-12-22-windows-messaging, W2 and W3's "Runner" checks), on a
// disposable runner with made-up data: no account of any network, no developer tool on Life's PATH.
// Each check prints one PASS or FAIL line and never stops the ones after it. What it drives: `windows-messaging-probe.ts`.
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { z } from "zod";

import {
  isPortalJoinGateOpen,
  readPortalJoins,
} from "../../apps/server/src/host/bridges/portal-joins";
import { NETWORKS } from "../../apps/server/src/sources/shared/networks";
import { parseScriptArgs } from "../shared/script-cli";
import { vpkArgs } from "./windows";
import {
  added,
  app,
  bridgeIn,
  bridges,
  call,
  check,
  CLIENT,
  CLOSED,
  configOf,
  configPath,
  describe,
  digest,
  Done,
  env,
  exe,
  finish,
  FIRST,
  HOMESERVER,
  installed,
  installRoot,
  kill,
  killLife,
  life,
  lifeOk,
  listeners,
  logins,
  machine,
  MB,
  measure,
  messagesIn,
  MIN,
  mine,
  must,
  names,
  oneSet,
  only,
  openLife,
  OWNER,
  ownerToken,
  packaged,
  personal,
  portOf,
  POWERSHELL,
  powershell,
  processes,
  quitLife,
  rebuild,
  registrationOf,
  Room,
  ROOT,
  run,
  RUNNER,
  runOk,
  say,
  SECOND,
  seconds,
  serverAnswers,
  setOf,
  soundDatabases,
  synapse,
  system32,
  temp,
  tray,
  until,
  whyOf,
} from "./windows-messaging-probe";

const { values: given } = parseScriptArgs({
  options: { out: { type: "string" }, releases: { type: "string" } },
  usage:
    "Usage: bun scripts/packaging/check-windows-messaging.ts --releases <folder> --out <folder>",
});
const releases = resolve(given.releases ?? ".");

// The made-up chat, kept from the first check to the last.

let chat = { file: "", room: "" };
const MESSAGE_WORDS = "made-up words";
const FILE = "made-up file";
const ARCHIVED = "made-up words from a made-up friend";
async function keptMessageAndFile() {
  const { file, room } = chat;
  must(room !== "" && file !== "", "no message and file were sent");
  const bodies = (await messagesIn(room)).map((e) => e.content.body);
  must(bodies.includes(MESSAGE_WORDS), "the message is gone");
  const response = await fetch(
    `${HOMESERVER}/_matrix/client/v1/media/download/${file.slice("mxc://".length)}`,
    {
      headers: { authorization: `Bearer ${ownerToken()}` },
      signal: AbortSignal.timeout(15 * SECOND),
    }
  );
  must(
    (await response.text()) === FILE,
    `the file is gone (${response.status})`
  );
}
function archivedWords() {
  const db = new Database(join(machine, "archive", `${FIRST}.sqlite`), {
    readonly: true,
  });
  try {
    return (
      db
        .query<{ n: number }, [string]>(
          "select count(*) as n from messages where text = ?"
        )
        .get(ARCHIVED)?.n ?? 0
    );
  } finally {
    db.close();
  }
}

/** N+1: this very install with another build of the first bridge, packed by the release's own tool into a local feed. */
async function packNext() {
  const next = join(temp, "life-next");
  const feed = join(temp, "life-next-feed");
  const copied = await run(
    [
      join(system32, "robocopy.exe"),
      app,
      next,
      "/E",
      "/NFL",
      "/NDL",
      "/NJH",
      "/NJS",
      "/NP",
    ],
    5 * MIN
  );
  must(
    copied.code >= 0 && copied.code < 8,
    `copying the app ended ${copied.code}`
  );
  rmSync(join(next, "sq.version"), { force: true });
  rebuild(join(next, "bridges", `${FIRST}.exe`), "N+1");
  const [major, minor, patch] = (
    await powershell(`(Get-Item -LiteralPath '${exe}').VersionInfo.FileVersion`)
  ).split(".");
  const args = vpkArgs({
    icon: join(ROOT, "apps/server/src/host/windows/tray.ico"),
    outDir: feed,
    packDir: next,
    platform: "win32",
    version: `${major}.${minor}.${Number(patch) + 1}`,
  });
  // `vpk` leaves out the portable zip or Setup.exe, not both.
  await runOk(
    [
      join(env("USERPROFILE"), ".dotnet", "tools", "vpk.exe"),
      ...args,
      "--noPortable",
    ],
    12 * MIN
  );
  return { bridge: digest(join(next, "bridges", `${FIRST}.exe`)), feed };
}

// The proof.

/** Defender's own scan of `folder`, excluded or not; its answer, true when nothing was found. */
async function scan(folder: string, ms: number) {
  const platform = join(
    env("ProgramData"),
    "Microsoft/Windows Defender/Platform"
  );
  // One folder a version, beside others such as `Temp`.
  const newest = (existsSync(platform) ? readdirSync(platform) : [])
    .filter(
      (name) =>
        /^\d+\./u.test(name) && existsSync(join(platform, name, "MpCmdRun.exe"))
    )
    .toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  const tool =
    newest === undefined
      ? join(env("ProgramFiles"), "Windows Defender/MpCmdRun.exe")
      : join(platform, newest, "MpCmdRun.exe");
  return await run(
    [tool, "-Scan", "-ScanType", "3", "-File", folder, "-DisableRemediation"],
    ms
  );
}
const sizeOf = async (folder: string) =>
  Number(
    await powershell(
      `[double](Get-ChildItem -LiteralPath '${folder}' -Recurse -File -Force | Measure-Object Length -Sum).Sum`,
      3 * MIN
    )
  ) / MB;

await check(
  "Setup.exe installs Life with every bridge and the server",
  6 * MIN,
  async () => {
    must(!existsSync(installRoot), "expected a PC without Life");
    const setup = readdirSync(releases).filter((f) => f.endsWith("Setup.exe"));
    must(setup.length === 1, `expected one Setup.exe, found ${setup.length}`);
    const setupFile = join(releases, setup.join(""));
    measure(
      "Setup.exe",
      `${(statSync(setupFile).size / MB).toFixed(0)} MB (454 MB before messaging)`
    );
    await runOk([setupFile, "--silent"], 5 * MIN);
    await killLife();
    measure("installed app", `${(await sizeOf(app)).toFixed(0)} MB`);
    for (const tool of [
      "bun",
      "cargo",
      "cl",
      "gcc",
      "git",
      "go",
      "node",
      "python",
      "rustc",
      "uv",
    ]) {
      must(
        Bun.which(tool, { PATH: personal.PATH }) === null,
        `${tool} is on the PATH Life gets`
      );
    }
    const missing = names.filter((n) => !existsSync(packaged(n)));
    must(missing.length === 0, `no packaged bridge for ${missing.join(", ")}`);
    measure(
      "packaged bridges",
      names
        .map((n) => `${n} ${(statSync(packaged(n)).size / MB).toFixed(0)} MB`)
        .join(", ")
    );
    const wheels = readdirSync(join(app, "resources", "synapse")).filter((f) =>
      f.endsWith(".whl")
    );
    must(
      wheels.length === 1 && wheels.join("").includes("win_amd64"),
      `the server's package: ${wheels.join(", ") || "none"}`
    );
    // The licence asks for them beside it: the changed source, its licence and what changed.
    for (const beside of [
      "synapse-source.tar.gz",
      "LICENSE-AGPL-3.0",
      "NOTICE",
    ]) {
      must(
        existsSync(join(app, "resources", "synapse", beside)),
        `no ${beside} beside the server`
      );
    }
    return `${names.length} bridges and ${wheels[0]}, no developer tool on Life's PATH`;
  }
);
const packing = packNext();
packing.catch(() => undefined);

await check(
  "Defender finds nothing in the installed app",
  12 * MIN,
  async () => {
    // First, that this scan sees what it should: the industry's harmless test file, put together here.
    const control = join(temp, "defender-control");
    mkdirSync(control, { recursive: true });
    writeFileSync(
      join(control, "test.com"),
      [
        "X5O!P%@AP[4\\PZX54(P^)7CC)7}",
        "$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
      ].join("")
    );
    const seen = await scan(control, 2 * MIN);
    rmSync(control, { force: true, recursive: true });
    must(
      seen.code === 2 && /threat/iu.test(seen.said),
      `Defender does not scan on this runner: ${seen.code} ${whyOf(seen.said)}`
    );
    const said = await scan(app, 10 * MIN);
    must(said.code === 0, `${said.code}: ${whyOf(said.said)}`);
    return "a full scan of the installed folder is clean, and the same scan catches a test file";
  }
);

await check(
  "Life starts, and nothing of messaging runs before a network is added",
  5 * MIN,
  async () => {
    await lifeOk(
      [
        "init",
        "--name",
        "Sample",
        "--engine",
        "codex",
        "--language",
        "English",
      ],
      2 * MIN
    );
    // The made-up chat's network, on as signing in would leave it, so its archive copies.
    const settings = join(machine, "state", "settings.json");
    const kept = z
      .looseObject({ sources: z.array(z.string()).default([]) })
      .parse(JSON.parse(readFileSync(settings, "utf-8")));
    writeFileSync(
      settings,
      JSON.stringify({ ...kept, sources: [...kept.sources, FIRST] })
    );
    await openLife();
    await Bun.sleep(5 * SECOND);
    const s = setOf(await processes());
    must(
      s.runners.length + s.servers.length + s.bridges.length === 0,
      describe(s)
    );
    return "gateway up, no runner, server or bridge";
  }
);

await check(
  "under a folder with an accent and a space, the first network is added by Life's command: server installed, started, its account made",
  12 * MIN,
  async () => {
    const done = await lifeOk(["bridge", "add", FIRST], 11 * MIN);
    must((await logins(FIRST)) === 0, "a login no one made");
    const me = await mine(
      z.object({ user_id: z.string() }),
      "GET",
      "/account/whoami"
    );
    must(me.user_id === OWNER, `the account is ${me.user_id}`);
    await oneSet();
    return `in ${seconds(done.ms)}, the bridge answers and waits for a real account`;
  }
);

for (const [i, network] of names.filter((n) => n !== FIRST).entries()) {
  await check(
    `${network} is added by Life's command, up to its real account${i === 0 ? ", with one restart" : ""}`,
    6 * MIN,
    async () => {
      const seen = join(temp, `seen-${network}.txt`);
      const stop = join(temp, `stop-${network}`);
      const before = new Set(
        setOf(await processes()).runners.map((p) => p.pid)
      );
      const watching = powershell(
        `while (!(Test-Path '${stop}')) { Get-CimInstance Win32_Process -Filter "Name='life.exe'" | Where-Object { $_.CommandLine -match 'bridge"?\\s+"?run\\b' } | ForEach-Object { Add-Content -LiteralPath '${seen}' -Value $_.ProcessId }; Start-Sleep -Milliseconds 150 }`,
        6 * MIN
      );
      watching.catch(() => undefined);
      const wantsKeys = NETWORKS.some(
        (n) => n.name === network && "appKeys" in n
      );
      try {
        // PowerShell starts slowly on a runner: adding before it has seen the standing runner can miss every one.
        await until("the watcher to see the runner", MIN, () =>
          Promise.resolve(existsSync(seen))
        );
        const done = await lifeOk(["bridge", "add", network], 3 * MIN);
        must(
          !wantsKeys ||
            done.said.includes(
              existsSync(join(app, "resources", "telegram-app.json"))
                ? "Link it in a terminal"
                : "needs your own keys first"
            ),
          `it did not say what is next: ${whyOf(done.said)}`
        );
        await Bun.sleep(5 * SECOND);
      } finally {
        writeFileSync(stop, "");
        await watching;
      }
      const runners = new Set(
        readFileSync(seen, "utf-8").split(/\s+/u).filter(Boolean).map(Number)
      );
      const started = [...runners].filter((pid) => !before.has(pid)).length;
      must(started === 1, `adding it started the runner ${started} times`);
      if (wantsKeys) {
        // Made-up keys in the place a person's go: enough for the bridge to start, never to sign in.
        const config = configOf(network);
        config.network = {
          ...config.network,
          api_hash: "0123456789abcdef0123456789abcdef",
          api_id: 12_345,
        };
        // JSON is YAML the bridge reads; what Bun.YAML writes on one line is not.
        writeFileSync(configPath(network), JSON.stringify(config));
        await lifeOk(["bridge", "restart"], 2 * MIN);
      }
      const found = await until(`${network}'s bridge`, MIN, async () => ({
        logins: await logins(network),
      }));
      must(found.logins === 0, "a login no one made");
      return `${wantsKeys ? "asks for its keys, runs once it has them" : "answers and waits for a real account"}; one restart`;
    }
  );
}

if (added().length === 0) {
  process.stdout.write(
    "No network could be added: the checks after it would all fail for that one reason, so they did not run.\n"
  );
  finish(resolve(given.out ?? "."));
}

await check(
  "the server and every bridge listen on 127.0.0.1 only",
  4 * MIN,
  async () => {
    must(
      added().length === names.length,
      `only ${added().join(", ")} were added`
    );
    await oneSet();
    const open = await listeners();
    const outside = open.filter((l) => l.address !== "127.0.0.1");
    must(
      outside.length === 0,
      outside.map((l) => `${l.address}:${l.port}`).join(", ")
    );
    const ports = new Set(open.map((l) => l.port));
    const wanted = [8008, ...names.map(portOf)];
    must(
      wanted.every((p) => ports.has(p)),
      `expected ${wanted.join(", ")}, found ${[...ports].join(", ")}`
    );
    return `${open.length} listeners, all loopback`;
  }
);

await check(
  "a message and a file outlive a hard stop of the server",
  4 * MIN,
  async () => {
    await call(
      Done,
      ownerToken(),
      "POST",
      `/_synapse/admin/v1/users/${encodeURIComponent(OWNER)}/override_ratelimit`,
      { burst_count: 0, messages_per_second: 0 }
    );
    const made = await mine(Room, "POST", "/createRoom", {
      name: "Made-up room",
    });
    const response = await fetch(
      `${HOMESERVER}/_matrix/media/v3/upload?filename=a.txt`,
      {
        body: FILE,
        headers: {
          authorization: `Bearer ${ownerToken()}`,
          "content-type": "text/plain",
        },
        method: "POST",
      }
    );
    must(response.ok, `the upload answered ${response.status}`);
    const { content_uri: file } = z
      .object({ content_uri: z.string() })
      .parse(await response.json());
    chat = { file, room: made.room_id };
    const server = only(setOf(await processes()).servers, "server");
    await say(chat.room, MESSAGE_WORDS);
    await runOk(
      [join(system32, "taskkill.exe"), "/F", "/T", "/PID", String(server.pid)],
      15 * SECOND
    );
    await until("the server to come back", MIN, async () => {
      const [again] = setOf(await processes()).servers;
      return (
        again !== undefined &&
        again.pid !== server.pid &&
        (await serverAnswers())
      );
    });
    await keptMessageAndFile();
    return "both there once it came back by itself";
  }
);

await check(
  "every file name Windows would misread is refused, and ordinary ones kept inside the store",
  3 * MIN,
  async () => {
    const refused = [
      "",
      ".",
      "..",
      "a/b",
      "a\\b",
      "é",
      "a:b",
      "name.",
      "con",
      "PRN",
      "aux.txt",
      "nul",
      "CONIN$",
      "CONOUT$",
      ...Array.from({ length: 10 }, (_, i) => [
        `com${i}`,
        `LPT${i}.png`,
      ]).flat(),
    ];
    const allowed = [
      "abcdefgh",
      "a-b_c",
      "a.b",
      "console",
      "com10",
      "nullable",
    ];
    const script = `
import json, os, sys, tempfile
from synapse.media.filepath import MediaFilePaths
asked = json.loads(sys.argv[1])
base = os.path.realpath(tempfile.mkdtemp())
paths = MediaFilePaths(base)
bad = []
def path_of(call, *args):
    try:
        return call(*args)
    except ValueError:
        return None
for name in asked["refused"]:
    if path_of(paths.local_media_filepath, "aabb" + name) is not None: bad.append("local " + ascii(name))
    if path_of(paths.remote_media_filepath, name, "aabbcc") is not None: bad.append("remote " + ascii(name))
for name in asked["allowed"]:
    for at in (path_of(paths.local_media_filepath, "aabb" + name), path_of(paths.remote_media_filepath, name, "aabbcc")):
        if at is None or not os.path.realpath(at).startswith(base + os.sep): bad.append("lost " + name)
print(json.dumps(bad))
`;
    const python = join(synapse, ".venv", "Scripts", "python.exe");
    const { said } = await runOk(
      [python, "-I", "-c", script, JSON.stringify({ allowed, refused })],
      MIN,
      { ...personal, SYNAPSE_VERSION_STRING: "life" }
    );
    const wrong = z
      .array(z.string())
      .parse(JSON.parse(said.split("\n").at(-1) ?? ""));
    must(wrong.length === 0, wrong.join(", "));
    // The same names asked of the running server, as any page could: refused, and the server still there.
    for (const name of refused) {
      const response = await fetch(
        `${HOMESERVER}/_matrix/media/v3/download/life.local/aabb${encodeURIComponent(name)}`,
        { signal: AbortSignal.timeout(10 * SECOND) }
      );
      must(
        response.status >= 400 && response.status < 500,
        `the server answered ${response.status} for ${JSON.stringify(name)}`
      );
    }
    must(await serverAnswers(), "the server stopped answering");
    return `${refused.length} refused by the server's own check and over HTTP, ${allowed.length} kept`;
  }
);

await check(
  "a message of a made-up friend reaches Life's archive",
  5 * MIN,
  async () => {
    const registration = registrationOf(FIRST);
    const friend = configOf(FIRST).appservice.username_template.replace(
      "{{.}}",
      "1000001"
    );
    const friendId = `@${friend}:life.local`;
    const as = <T>(
      shape: z.ZodType<T>,
      user: string,
      method: string,
      path: string,
      body: unknown
    ) =>
      call(
        shape,
        registration.as_token,
        method,
        `${CLIENT}${path}?user_id=${encodeURIComponent(user)}`,
        body
      );
    const runningStamp = () => {
      const file = join(bridges, "restart.running");
      return existsSync(file) ? readFileSync(file, "utf-8") : "";
    };
    const beforeProofRestart = runningStamp();
    await call(Done, registration.as_token, "POST", `${CLIENT}/register`, {
      type: "m.login.application_service",
      username: friend,
    });
    const { room_id: room } = await as(
      Room,
      `@${registration.sender_localpart}:life.local`,
      "POST",
      "/createRoom",
      // Open to the friend rather than inviting them: the bridge turns down an invite of a contact it doesn't know.
      { invite: [OWNER], name: "Made-up friend", preset: "public_chat" }
    );
    const at = `/rooms/${encodeURIComponent(room)}`;
    await as(Done, friendId, "POST", `${at}/join`, {});
    await as(Done, friendId, "PUT", `${at}/send/m.room.message/friend-1`, {
      body: ARCHIVED,
      msgtype: "m.text",
    });
    await until("the archive's copy", 3 * MIN, () =>
      Promise.resolve(archivedWords() === 1)
    );
    // This first invited portal room triggers chat-sync's automatic one-room join proof and its one-time healBridges()
    // restart; let that restart finish before the next check removes a bridge and asserts a quiet runner.
    const portalJoinsPath = join(machine, "state", "portal-joins.json");
    await until("automatic portal join proof and bridge heal", 3 * MIN, () =>
      Promise.resolve(
        isPortalJoinGateOpen(readPortalJoins(portalJoinsPath)) &&
          runningStamp() !== beforeProofRestart
      )
    );
    await oneSet(2 * MIN);
    return "copied once by the installed app, and automatic portal join proof settled";
  }
);

await check(
  "a network removed by Life's command is gone, and comes back when added again",
  8 * MIN,
  async () => {
    const network = "line";
    const folder = join(bridges, network);
    const oldKey = registrationOf(network).as_token;
    const listed = () =>
      /\bline\\+registration\.yaml/u.test(
        readFileSync(join(synapse, "homeserver.yaml"), "utf-8")
      );
    must(listed(), "the server never listed it");
    await lifeOk(["bridge", "remove", network], 3 * MIN);
    must(!existsSync(folder), "its folder is still there");
    must(!listed(), "the server still lists it");
    const without = await oneSet(2 * MIN);
    must(
      without.bridges.length === names.length - 1,
      `after removing it: ${describe(without)}`
    );
    await keptMessageAndFile();
    must(archivedWords() === 1, "the archive changed");
    await lifeOk(["bridge", "add", network], 3 * MIN);
    const again = await oneSet(2 * MIN);
    must(
      again.bridges.length === names.length,
      `after adding it again: ${describe(again)}`
    );
    must((await logins(network)) === 0, "a login no one made");
    must(
      registrationOf(network).as_token !== oldKey,
      "it came back with its old key"
    );
    return "folder, listing and process gone, the others kept; added again, it answers with a new key";
  }
);

await check(
  "killing only the runner leaves one server and one of each bridge",
  5 * MIN,
  async () => {
    const before = await oneSet();
    await kill(only(before.runners, "runner").pid);
    const after = await oneSet(2 * MIN);
    const kept = [...before.servers, ...before.bridges].filter((p) =>
      [...after.servers, ...after.bridges].some(
        (q) => q.pid === p.pid && q.born === p.born
      )
    );
    must(
      after.runners[0]?.pid !== before.runners[0]?.pid,
      "the runner was not killed"
    );
    must(
      kept.length === 0,
      `${kept.length} programs of the killed runner still run`
    );
    return `${describe(after)}, all new`;
  }
);

await check(
  "a killed bridge comes back by itself, alone",
  4 * MIN,
  async () => {
    const before = await oneSet();
    await kill(bridgeIn(before, FIRST).pid);
    const after = await oneSet(MIN);
    must(
      after.runners[0]?.pid === before.runners[0]?.pid &&
        after.servers[0]?.pid === before.servers[0]?.pid,
      "the others restarted with it"
    );
    return "the rest untouched";
  }
);

await check(
  "kills during writes leave the databases sound, and every message arrives once",
  8 * MIN,
  async () => {
    const total = 400;
    const sent = new AbortController();
    let kills = 0;
    // As a client does: the same send again until the server says it has it.
    const send = (n: number) =>
      until(`message ${n}`, 2 * MIN, () =>
        say(chat.room, `made-up ${n}`, `burst-${n}`)
      );
    const writer = async (first: number) => {
      for (let n = first; n < total; n += 8) {
        await send(n);
      }
    };
    const writers = Promise.all(
      Array.from({ length: 8 }, (_, i) => writer(i))
    ).finally(() => {
      sent.abort();
    });
    writers.catch(() => undefined);
    for (let i = 0; i < 4; i += 1) {
      await Bun.sleep(700 + i * 450);
      const [server] = setOf(await processes()).servers;
      if (server !== undefined && !sent.signal.aborted) {
        await run(
          [
            join(system32, "taskkill.exe"),
            "/F",
            "/T",
            "/PID",
            String(server.pid),
          ],
          15 * SECOND
        );
        kills += 1;
        await until("the server to come back", MIN, serverAnswers);
      }
    }
    await writers;
    must(kills > 0, "every message was sent before a kill landed");
    const bodies = (await messagesIn(chat.room)).flatMap((e) =>
      /^made-up \d+$/u.test(e.content.body ?? "") ? [e.content.body] : []
    );
    must(
      new Set(bodies).size === total && bodies.length === total,
      `${bodies.length} messages of ${total}, ${new Set(bodies).size} distinct`
    );
    await oneSet();
    return `${total} messages through ${kills} kills; ${soundDatabases()}`;
  }
);

await check(
  "what is sent while a bridge is killed mid-write reaches it once it is back",
  6 * MIN,
  async () => {
    // The bot a person writes to, never the registration's own sender, which no one ever sees.
    const botId = `@${configOf(FIRST).appservice.bot.username}:life.local`;
    // Each room with the bridge's bot is a write in its database; its hello there shows the invite arrived.
    const ask = async () => {
      const made = await mine(Room, "POST", "/createRoom", {
        invite: [botId],
        is_direct: true,
      });
      return made.room_id;
    };
    const flying = [ask(), ask(), ask(), ask()];
    await Promise.any(flying);
    await kill(bridgeIn(setOf(await processes()), FIRST).pid);
    const during = await Promise.all(flying);
    const after = await Promise.all([ask(), ask(), ask()]);
    const isAnswered = async (id: string) =>
      (await messagesIn(id)).some(
        (e) => e.sender === botId && /bridge bot/iu.test(e.content.body ?? "")
      );
    for (const id of after) {
      await until(
        "the bridge's hello in a chat made while it was down",
        2 * MIN,
        () => isAnswered(id)
      );
    }
    const answered = (await Promise.all(during.map(isAnswered))).filter(
      Boolean
    ).length;
    measure(
      "invites in flight when the bridge was killed",
      `${answered} of ${during.length} answered`
    );
    await oneSet();
    return `${after.length} of ${after.length} answered; ${soundDatabases()}`;
  }
);

await check("the daily restart leaves one set", 4 * MIN, async () => {
  const before = await oneSet();
  await lifeOk(["bridge", "restart"], 2 * MIN);
  const after = await oneSet();
  must(before.runners[0]?.pid !== after.runners[0]?.pid, "nothing restarted");
  await keptMessageAndFile();
  return describe(after);
});

await check("memory and processor at rest", 15 * MIN, async () => {
  // Packing N+1 shares this machine's processors: measured once it is done.
  await packing.catch(() => undefined);
  await Bun.sleep(30 * SECOND);
  const read = async () =>
    (await processes()).filter(
      (p) =>
        ["bridge.exe", "python.exe"].includes(p.name) ||
        RUNNER.test(p.cmd) ||
        p.cmd.includes("chat-sync")
    );
  const [first, began] = [await read(), performance.now()];
  await Bun.sleep(MIN);
  const [second, took] = [await read(), performance.now() - began];
  // Processor times come in 100 ns.
  const used =
    second.reduce(
      (sum, p) =>
        sum +
        p.cpu -
        (first.find((q) => q.pid === p.pid && q.born === p.born)?.cpu ?? 0),
      0
    ) / 10_000;
  const memory = second.reduce((sum, p) => sum + p.memory, 0) / MB;
  measure(
    `memory, ${added().length} networks and no account`,
    `${memory.toFixed(0)} MB in ${second.length} processes (under 600 MB expected, 1 GB at most)`
  );
  measure(
    "processor at rest over a minute",
    `${((used / took / navigator.hardwareConcurrency) * 100).toFixed(2)}% of the machine (under 1% expected)`
  );
  must(memory < 1024, `${memory.toFixed(0)} MB`);
  return "recorded";
});

await check(
  "Defender finds nothing in the installed server and bridges",
  8 * MIN,
  async () => {
    const said = await scan(bridges, 7 * MIN);
    must(said.code === 0, `${said.code}: ${whyOf(said.said)}`);
    return `clean, ${(await sizeOf(bridges)).toFixed(0)} MB`;
  }
);

await check("Quit leaves no process", 6 * MIN, async () => {
  must(
    setOf(await processes()).bridges.length > 0,
    "no bridge ran before Quit"
  );
  await quitLife();
  return "life.exe, the server, every bridge and the tray are gone";
});

await check(
  "with Life closed, adding a network fails within a minute and says to open Life",
  3 * MIN,
  async () => {
    await killLife();
    const done = await life(["bridge", "add", FIRST], 2 * MIN);
    must(done.code !== 0, `it said it worked: ${whyOf(done.said)}`);
    must(done.said.replaceAll("’", "'").includes(CLOSED), whyOf(done.said));
    must(done.ms < 75 * SECOND, `it took ${seconds(done.ms)}`);
    return `after ${seconds(done.ms)}`;
  }
);

await check(
  "port 8008 already taken is said plainly, and Life recovers once it is free",
  8 * MIN,
  async () => {
    await killLife();
    const other = Bun.serve({
      fetch: () => new Response("another program", { status: 404 }),
      hostname: "127.0.0.1",
      port: 8008,
    });
    try {
      await openLife();
      const done = await life(["bridge", "add", FIRST], 4 * MIN);
      must(done.code !== 0, `it said it worked: ${whyOf(done.said)}`);
      must(
        /8008/u.test(done.said),
        `it never names the port: ${whyOf(done.said)}`
      );
    } finally {
      await other.stop(true);
    }
    await lifeOk(["bridge", "restart"], 2 * MIN);
    await oneSet(2 * MIN);
    await keptMessageAndFile();
    return "named, then one set again";
  }
);

await check(
  "a held file keeps the old bridge running, and the next restart replaces it",
  8 * MIN,
  async () => {
    await packing.catch(() => undefined); // it reads the packaged bridge changed below
    await killLife();
    const old = digest(installed(FIRST));
    rebuild(packaged(FIRST), "another build");
    const wanted = digest(packaged(FIRST));
    must(old !== wanted, "the packaged bridge did not change");
    // As a virus scan does: open for reading, closed to every change.
    const holder = Bun.spawn(
      [
        POWERSHELL,
        "-NoProfile",
        "-Command",
        `$f = [IO.File]::Open('${installed(FIRST)}', 'Open', 'Read', 'Read'); 'held'; Start-Sleep 600; $f.Close()`,
      ],
      { stderr: "ignore", stdout: "pipe", windowsHide: true }
    );
    try {
      const { value } = await holder.stdout.getReader().read();
      must(
        new TextDecoder().decode(value).includes("held"),
        "the file could not be held"
      );
      await openLife();
      await oneSet(2 * MIN);
      must(digest(installed(FIRST)) === old, "the held bridge changed");
      await lifeOk(["bridge", "restart"], 2 * MIN);
      await oneSet();
      must(
        digest(installed(FIRST)) === old,
        "the held bridge changed at the daily restart"
      );
    } finally {
      holder.kill();
      await holder.exited;
    }
    await lifeOk(["bridge", "restart"], 2 * MIN);
    await oneSet();
    must(
      digest(installed(FIRST)) === wanted,
      "the new bridge was not put in place once the file was free"
    );
    return "old bridge kept through a start and a daily restart, new one after";
  }
);

await check(
  "an update from N to N+1 replaces a bridge and keeps the message, the file and the archive",
  14 * MIN,
  async () => {
    const next = await packing;
    await killLife();
    const before = digest(installed(FIRST));
    must(before !== next.bridge, "N+1 carries the same bridge");
    await openLife({ LIFE_UPDATE_FEED: next.feed });
    await oneSet(2 * MIN);
    await tray("click-prompt", "UpdateNowButton");
    await until("N+1 to be installed", 8 * MIN, () =>
      Promise.resolve(
        existsSync(packaged(FIRST)) && digest(packaged(FIRST)) === next.bridge
      )
    );
    await until("N+1's bridge in its place", 3 * MIN, () =>
      Promise.resolve(digest(installed(FIRST)) === next.bridge)
    );
    await oneSet(2 * MIN);
    await keptMessageAndFile();
    must(
      archivedWords() === 1,
      `the archive holds the message ${archivedWords()} times`
    );
    return `one set of N+1; ${soundDatabases()}`;
  }
);

await check("Quit after the update leaves no process", 6 * MIN, async () => {
  must(
    setOf(await processes()).bridges.length > 0,
    "no bridge ran before Quit"
  );
  await quitLife();
  return "nothing left";
});

await killLife().catch(() => undefined);
finish(resolve(given.out ?? "."));
