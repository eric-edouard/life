import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { realTime } from "../../apps/server/src/core/clock";
import { sha256Hasher } from "../../apps/server/src/core/hash";
import type { PairedPhone } from "../e2e/pair-fixture";
import { pairPhone, readGateway } from "../e2e/pair-fixture";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";

// A paired phone updates an installed Mac, on a disposable runner only:
//   bun scripts/packaging/rehearse-mac-update.ts <feed|update|before|never|after> <the apps of mac-rehearsal-builds.sh>
// Voice runs from Life.app throughout. A loopback phone pairs, asks for a check, reads the offer and taps Update; then
// Sparkle, launchd and the watcher do everything themselves, over https on this machine.
//   feed:   only that this machine trusts the update feed, before anything is built.
//   update: the new version says it stores data differently, passes the write boundary and stays.
//   before: it fails before its first write, with the watcher killed on the way: the previous version comes back.
//   never:  it stores data the same way and never stays healthy: the previous version comes back.
//   after:  it fails after its first write: never rolled back, and once it starts again the next update is offered.
// Never print the local key, the pairing link or a token.

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  options: {},
  usage: "Usage: bun scripts/packaging/rehearse-mac-update.ts <mode> <builds>",
});
const mode = z
  .enum(["feed", "update", "before", "never", "after"])
  .parse(positionals[0]);
const builds = z.string().min(1).parse(positionals[1]);

const APP = "/Applications/Life.app";
const HELPER = `${APP}/Contents/Helpers/life`;
const SUPPORT = join(homedir(), "Library/Application Support/Life");
const DATA = join(SUPPORT, "data");
const STATE = join(SUPPORT, "state");
const UPDATE = join(STATE, "host-update");
const JOURNAL = join(UPDATE, "transaction.json");
const FLAG = join(STATE, "rehearse-failure");
const AGENTS = join(homedir(), "Library/LaunchAgents");
const PUBLIC = "http://127.0.0.1:46200";
const LOCAL = "http://127.0.0.1:46201";
const VOICE = "http://127.0.0.1:47613";
const OLD = "1.0.0";
const target = mode === "never" ? "1.0.2" : "1.0.1";
const started = realTime();

if (
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  process.platform !== "darwin" ||
  existsSync(APP)
) {
  throw new Error("Only run on a clean, disposable Mac runner.");
}

const say = (what: string) => {
  process.stdout.write(
    `[${Math.round((realTime() - started) / 1000)}s] ${what}\n`
  );
};
const run = (cmd: string[], timeout = 300_000) =>
  execSyncResult(cmd, { timeout });
const must = (cmd: string[], timeout?: number) => {
  const done = run(cmd, timeout);
  if (done.code !== 0) {
    throw new Error(
      `${cmd[0]} ${cmd[1] ?? ""} failed (${done.code}): ${done.stderr}`
    );
  }
  return done.stdout;
};
const assert: (ok: boolean, what: string) => asserts ok = (ok, what) => {
  if (!ok) {
    throw new Error(what);
  }
};
async function until<T>(
  what: string,
  seconds: number,
  look: () =>
    | Promise<T | false | null | undefined>
    | T
    | false
    | null
    | undefined
): Promise<T> {
  const end = realTime() + seconds * 1000;
  for (;;) {
    const found = await look();
    if (found !== false && found !== null && found !== undefined) {
      return found;
    }
    if (realTime() > end) {
      throw new Error(`timed out after ${seconds}s waiting for ${what}`);
    }
    await Bun.sleep(1000);
  }
}

const helperEnv = {
  ...process.env,
  GIT_TEMPLATE_DIR: "",
  LIFE_CODE_DIR: `${APP}/Contents/Resources/life`,
  LIFE_OWNER_DATA_DIR: DATA,
  LIFE_STATE_DIR: STATE,
  PATH: `${APP}/Contents/Helpers/tools/bin:${APP}/Contents/Helpers:${process.env.PATH}`,
};
/** To the run's log, for a failure only. */
const tell = (text: string) => {
  process.stderr.write(`${text}\n`);
};
const life = (args: string[]) =>
  execSyncResult([HELPER, ...args], {
    cwd: SUPPORT,
    env: helperEnv,
    timeout: 120_000,
  });
const answerOf = (args: string[]) => {
  const done = life(args);
  assert(
    done.code === 0,
    `life ${args[0]} failed (${done.code}): ${done.stderr}`
  );
  return done.stdout.trim();
};

const Journal = z.looseObject({
  id: z.string(),
  phase: z.string(),
  shape: z.string(),
  targetShape: z.string(),
  writeBoundaryAt: z.number().optional(),
});
const readJournal = () => {
  try {
    return Journal.parse(JSON.parse(readFileSync(JOURNAL, "utf8")));
  } catch {
    return undefined;
  }
};
const SETTLED = ["failed", "updated", "rolledBack", "manual", "repairNeeded"];
/** Waits for one of `phases`; settling anywhere else is the failure, said at once. */
const phaseOf = (seconds: number, ...phases: string[]) =>
  until(`the update to be ${phases.join(" or ")}`, seconds, () => {
    const journal = readJournal();
    if (journal && phases.includes(journal.phase)) {
      return journal;
    }
    assert(
      !journal || !SETTLED.includes(journal.phase),
      `the update ended as ${journal?.phase}`
    );
    return undefined;
  });

const installed = () =>
  must([
    "/usr/libexec/PlistBuddy",
    "-c",
    "Print :CFBundleShortVersionString",
    `${APP}/Contents/Info.plist`,
  ]).trim();
const statusOf = async (url: string, init?: RequestInit) => {
  try {
    const answer = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(5000),
    });
    return { status: answer.status, text: await answer.text() };
  } catch {
    return undefined;
  }
};
/** What an unpaired caller of the phone's own route is told: the gateway answers, not just listens. */
const isServing = async () =>
  (await statusOf(`${PUBLIC}/host-update`))?.status === 401;
const pidsOf = (pattern: string) =>
  run(["pgrep", "-f", pattern]).stdout.split("\n").filter(Boolean).map(Number);
const voicePid = async () =>
  (await statusOf(VOICE))
    ? pidsOf(`^${HELPER} .*/voice-server/index\\.js`)[0]
    : undefined;
const watcherOf = (id: string) => {
  try {
    const pid = Number(readFileSync(join(UPDATE, id, "watcher"), "utf8"));
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
};
const recoveryJobs = () =>
  readdirSync(AGENTS).filter((name) =>
    name.startsWith("app.life.mac.recovery.")
  );

/** Everything an older version would have to read again, by file; SQLite's write-ahead logs hold data too. */
const digestOfData = () => {
  const files = ["memory", "truth", "archive"].flatMap((folder) =>
    existsSync(join(DATA, folder))
      ? readdirSync(join(DATA, folder), { recursive: true }).map((file) =>
          join(DATA, folder, String(file))
        )
      : []
  );
  const stores = [
    join(STATE, "settings.json"),
    join(STATE, "agent-service/agent-service.sqlite"),
    join(SUPPORT, "voice/archive.sqlite"),
  ];
  return new Map(
    [...files, ...stores, ...stores.map((file) => `${file}-wal`)]
      .filter((file) => {
        const found = statSync(file, { throwIfNoEntry: false });
        return found?.isFile() === true && found.size > 0;
      })
      .map((file) => [
        file,
        sha256Hasher().update(readFileSync(file)).digest("hex"),
      ])
  );
};
const isLifeRunning = () =>
  pidsOf(`^${APP}/Contents/(MacOS|Helpers|Resources)/`).length > 0;
/** The data as the previous version left it: after the hand-over, while nothing runs from Life.app. */
const digestBetweenVersions = async (id: string) => {
  const end = realTime() + 600_000;
  while (!existsSync(join(UPDATE, id, "install")) || isLifeRunning()) {
    assert(realTime() < end, "Life never stopped for the installer");
    assert(
      readJournal()?.phase === "installing",
      "the new version started before the data was read"
    );
    await Bun.sleep(100);
  }
  const digest = digestOfData();
  assert(
    !isLifeRunning(),
    "the new version started while the data was being read"
  );
  assert(digest.size > 2, "there is no data to compare");
  return digest;
};

// The update feed, over https this machine trusts for the length of the run: Life's own rule for a feed.
let feed = target;
function serveFeed() {
  const dir = join(process.env.RUNNER_TEMP ?? "/tmp", "feed-certificate");
  mkdirSync(dir, { recursive: true });
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  must(
    `/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=localhost -addext subjectAltName=DNS:localhost -addext extendedKeyUsage=serverAuth -keyout ${key} -out ${cert}`.split(
      " "
    )
  );
  // Without this, macOS asks a person to allow the next line.
  must([
    ..."sudo security authorizationdb write".split(" "),
    "com.apple.trust-settings.admin",
    "allow",
  ]);
  must([
    "sudo",
    "security",
    "add-trusted-cert",
    "-d",
    "-r",
    "trustRoot",
    "-k",
    "/Library/Keychains/System.keychain",
    cert,
  ]);
  must(["security", "verify-cert", "-c", cert, "-p", "ssl", "-s", "localhost"]);
  return Bun.serve({
    fetch(request) {
      const name = new URL(request.url).pathname.slice(1);
      const file = Bun.file(join(builds, feed, name));
      return /^[\w.-]+$/u.test(name)
        ? new Response(file)
        : new Response(null, { status: 404 });
    },
    hostname: "127.0.0.1",
    port: 8443,
    tls: { cert: Bun.file(cert), key: Bun.file(key) },
  });
}

const Status = z.looseObject({
  current: z.string(),
  offerId: z.string().optional(),
  phase: z.string(),
  target: z.string().optional(),
});
const phoneAsks = async (phone: PairedPhone, body?: object) =>
  await statusOf(`${PUBLIC}/host-update`, {
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), method: "POST" }),
    headers: {
      authorization: `Bearer ${phone.accessToken}`,
      "content-type": "application/json",
    },
  });
const phoneReads = async (phone: PairedPhone) => {
  const answer = await phoneAsks(phone);
  return answer?.status === 200
    ? Status.parse(JSON.parse(answer.text))
    : undefined;
};
const phoneSees = (
  phone: PairedPhone,
  seconds: number,
  phase: string,
  version: string
) =>
  until(`the phone to read "${phase}" of ${version}`, seconds, async () => {
    const status = await phoneReads(phone);
    return status?.phase === phase && status.target === version
      ? status
      : undefined;
  });
/** The offer of `version`, asked for from the phone until Life has it. */
const offerOf = async (phone: PairedPhone, version: string) => {
  let askedAt = 0;
  return await until(`the phone to be offered ${version}`, 240, async () => {
    const status = await phoneReads(phone);
    if (status?.phase === "available" && status.target === version) {
      return status.offerId;
    }
    assert(
      status?.phase !== "desktop",
      `${version} is only offered at the computer`
    );
    if (
      realTime() - askedAt > 30_000 &&
      (await phoneAsks(phone, { action: "check" }))?.status === 202
    ) {
      askedAt = realTime();
    }
    return undefined;
  });
};

function report(error: unknown) {
  tell(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  const show = (file: string) => {
    if (existsSync(file)) {
      tell(
        `--- ${file}\n${readFileSync(file, "utf8").split("\n").slice(-40).join("\n")}`
      );
    }
  };
  show(JOURNAL);
  show(join(UPDATE, "status.json"));
  const id = readJournal()?.id;
  if (id !== undefined) {
    for (const name of ["migration.json", "health", "watcher"]) {
      show(join(UPDATE, id, name));
    }
  }
  show(join(UPDATE, "serving.json"));
  tell(
    run(["pgrep", "-fl", "Life.app|LifeRecovery|Autoupdate|Updater"]).stdout
  );
  tell(run(["df", "-h", "/"]).stdout);
  tell(
    run(["launchctl", "list"])
      .stdout.split("\n")
      .filter((line) => /life/iu.test(line))
      .join("\n")
  );
  tell(
    run(
      [
        "log",
        "show",
        "--last",
        "10m",
        "--style",
        "compact",
        "--predicate",
        'subsystem BEGINSWITH "app.life" OR process == "LifeRecovery" OR process == "Autoupdate" OR (process == "Life" AND eventMessage CONTAINS[c] "sparkle") OR (process IN {"tccd", "syspolicyd", "launchd"} AND eventMessage CONTAINS[c] "life")',
      ],
      60_000
    )
      .stdout.split("\n")
      .slice(-400)
      .join("\n")
  );
  const logs = join(homedir(), "Library/Logs");
  for (const name of readdirSync(logs).filter((file) =>
    /^life.*\.log$/u.test(file)
  )) {
    show(join(logs, name));
  }
}

async function rehearse() {
  // 1. The previous version, set up, with voice running. A runner is too small for local speech, and the voice server
  // then runs only for recordings that exist already.
  must([
    "ditto",
    "-x",
    "-k",
    join(builds, OLD, `Life-${OLD}.zip`),
    "/Applications",
  ]);
  mkdirSync(join(SUPPORT, "voice"), { recursive: true });
  answerOf([
    "init",
    "--name",
    "Avery Sample",
    "--engine",
    "codex",
    "--language",
    "English",
  ]);
  writeFileSync(join(SUPPORT, "voice/archive.sqlite"), "");
  answerOf(["voice", "start"]);
  must(["open", APP]);
  await until(`${OLD} to serve`, 240, isServing);
  say(`${OLD} serves`);
  let oldVoice = await until("voice to answer", 180, voicePid);
  say("voice answers from Life.app");

  const link = answerOf(["pair", "--link"]);
  assert(link.startsWith("life://pair?"), "no pairing link");
  const gateway = await until("the gateway's phone link", 60, () =>
    readGateway(link)
  );
  const phone = await pairPhone(link, gateway.addresses);
  say("a phone paired");
  const settings = readFileSync(join(STATE, "settings.json"), "utf8");
  const people = readFileSync(join(DATA, "truth/people.yaml"), "utf8");

  // 2. The tap.
  if (mode === "before" || mode === "after") {
    writeFileSync(FLAG, mode);
  }
  // An offer changes each minute, so a tap can come just too late: a person would tap again.
  for (let taps = 0; readJournal() === undefined; taps += 1) {
    assert(taps < 5, "five taps started nothing");
    const offerId = await offerOf(phone, target);
    // Read again: a voice server Life itself restarted since would make "the previous one is gone" prove nothing.
    oldVoice = await until("voice to answer", 180, voicePid);
    say(`the phone is offered ${target}, and taps`);
    assert(
      (await phoneAsks(phone, { action: "update", offerId }))?.status === 202,
      "the tap was refused"
    );
    // Longer than the two minutes Life waits to be idle.
    const end = realTime() + 200_000;
    while (
      readJournal() === undefined &&
      realTime() < end &&
      !(
        realTime() > end - 170_000 &&
        (await phoneReads(phone))?.offerId !== undefined
      )
    ) {
      await Bun.sleep(1000);
    }
  }
  const armed = await phaseOf(300, "installing", "preflight");
  assert(
    (armed.shape === armed.targetShape) === (mode === "never"),
    "the two versions' store shapes aren't what this mode needs"
  );
  say("armed, and Life is idle enough to download");
  const left =
    mode === "before"
      ? await digestBetweenVersions(armed.id)
      : new Map<string, string>();
  await phaseOf(900, "preflight", "migrating", "validating", "updated");
  assert(installed() === target, `${target} isn't installed`);
  assert(
    !pidsOf(`^${HELPER} .*/voice-server/index\\.js`).includes(oldVoice),
    "the previous voice server outlived its app"
  );
  say(`${target} is installed`);

  const keepsData = async (version: string) => {
    await until(`${version} to serve`, 180, isServing);
    assert(
      readFileSync(join(STATE, "settings.json"), "utf8") === settings,
      "the settings changed"
    );
    assert(
      readFileSync(join(DATA, "truth/people.yaml"), "utf8") === people,
      "the owner's data changed"
    );
    await until("the phone to still be paired", 60, () => phoneReads(phone));
    const pid = await until("voice to answer", 180, voicePid);
    assert(pid !== oldVoice, "the previous voice server is still running");
    await until(
      "the recovery job to retire",
      60,
      () => recoveryJobs().length === 0
    );
  };
  const copiesOf = (id: string) =>
    ["Previous", "Restore"].filter((name) =>
      existsSync(join(UPDATE, id, name))
    );

  if (mode === "update") {
    const { id } = await phaseOf(900, "updated");
    say("updated");
    assert(
      existsSync(join(UPDATE, id, "write-boundary.ack")),
      "it never waited for the write boundary"
    );
    assert(installed() === target, `${target} didn't stay`);
    await keepsData(target);
    await phoneSees(phone, 60, "updated", target);
    assert(
      copiesOf(id).length === 0,
      `an app copy is left: ${copiesOf(id).join(", ")}`
    );
  } else if (mode === "before") {
    const { id } = await phaseOf(60, "preflight");
    const first = await until("the watcher", 30, () => watcherOf(id));
    const { key } = z
      .object({ status: z.object({ key: z.string() }) })
      .parse(JSON.parse(answerOf(["app"]))).status;
    const refused = await until("the local port to answer", 40, () =>
      statusOf(`${LOCAL}/web-address`, {
        body: "{}",
        headers: { authorization: `Bearer ${key}` },
        method: "POST",
      })
    );
    assert(
      refused.status === 503,
      `a local write was answered ${refused.status} before the boundary`
    );
    const command = life(["voice", "start"]);
    assert(
      command.code !== 0 && command.stderr.includes("an update is starting"),
      "a command ran before the boundary"
    );
    process.kill(first, "SIGKILL");
    await until("launchd to start the watcher again", 60, () => {
      const next = watcherOf(id);
      return next !== undefined && next !== first;
    });
    say("writes refused, and launchd started the killed watcher again");
    const changed = new Set<string>();
    let reads = 0;
    await until("the previous version to come back", 720, () => {
      const isBeforeBoundary = () =>
        ["preflight", "restoring"].includes(readJournal()?.phase ?? "");
      if (isBeforeBoundary()) {
        const now = digestOfData();
        if (isBeforeBoundary()) {
          reads += 1;
          for (const file of new Set([...now.keys(), ...left.keys()])) {
            if (now.get(file) !== left.get(file)) {
              changed.add(file);
            }
          }
        }
      }
      return ["restored", "rolledBack"].includes(readJournal()?.phase ?? "");
    });
    assert(
      reads > 0 && changed.size === 0,
      `the data changed before the boundary: ${[...changed].join(", ")}`
    );
    assert(
      !existsSync(join(UPDATE, id, "write-boundary.ack")),
      "the write boundary was crossed"
    );
    say(
      `${OLD} is back, over the same ${left.size} files, read ${reads} times`
    );
    await phaseOf(660, "rolledBack");
    assert(installed() === OLD, `${OLD} isn't back`);
    await keepsData(OLD);
    await phoneSees(phone, 60, "rolledBack", target);
  } else if (mode === "never") {
    const newVoice = await until(
      "the new version's voice to answer",
      300,
      voicePid
    );
    await until("the previous version to come back", 960, async () => {
      if (["restored", "rolledBack"].includes(readJournal()?.phase ?? "")) {
        return true;
      }
      if (["preflight", "validating"].includes(readJournal()?.phase ?? "")) {
        for (const pid of pidsOf(`^${HELPER} gateway`)) {
          process.kill(pid, "SIGKILL");
        }
      }
      await Bun.sleep(20_000);
      return false;
    });
    await phaseOf(660, "rolledBack");
    assert(installed() === OLD, `${OLD} isn't back`);
    await keepsData(OLD);
    assert(
      (await voicePid()) !== newVoice,
      "the new version's voice server outlived it"
    );
    await phoneSees(phone, 60, "rolledBack", target);
  } else {
    const { id } = await phaseOf(300, "repairNeeded");
    say("parked for repair");
    assert(
      existsSync(join(UPDATE, id, "write-boundary.ack")),
      "no write boundary acknowledged"
    );
    assert(
      copiesOf(id).length === 0,
      "the previous app is still there to open over converted data"
    );
    await Bun.sleep(30_000);
    assert(
      installed() === target && readJournal()?.phase === "repairNeeded",
      "an older app came back over converted data"
    );
    assert(await isServing(), `${target} stopped answering the phone`);
    rmSync(FLAG);
    await until(
      "the parked record to clear without a restart",
      240,
      () => !existsSync(JOURNAL)
    );
    assert(
      existsSync(join(UPDATE, id, "transaction.json")),
      "the record isn't with its attempt"
    );
    await keepsData(target);
    feed = "1.0.2";
    await offerOf(phone, feed);
    say("it works again, and the next update is offered");
  }
  await phone.close();
}

/** The runner as it was, so the signed rehearsal can run a second mode where its builds must stay. */
async function cleanUp() {
  run(["osascript", "-e", 'quit app id "app.life.mac"']);
  for (const name of readdirSync(AGENTS).filter((file) =>
    /^(?:com\.ericedouard\.life|app\.life\.mac)\./u.test(file)
  )) {
    run([
      "launchctl",
      "bootout",
      `gui/${process.getuid?.()}/${name.replace(/\.plist$/u, "")}`,
    ]);
    rmSync(join(AGENTS, name));
  }
  run(["pkill", "-f", `^${APP}/`]);
  await until(
    "Life to stop",
    90,
    () => pidsOf(`^${APP}/Contents/`).length === 0
  );
  for (const left of [
    APP,
    SUPPORT,
    join(homedir(), "Library/Caches/app.life.mac"),
  ]) {
    rmSync(left, { force: true, recursive: true });
  }
  run(["defaults", "delete", "app.life.mac"]);
}

let server: Bun.Server<undefined> | undefined;
try {
  server = serveFeed();
  if (mode !== "feed") {
    await rehearse();
    await cleanUp();
  }
  say(`PASSED: ${mode}`);
} catch (error) {
  report(error);
  process.exitCode = 1;
} finally {
  await server?.stop(true);
}
// The phone's endpoint can keep the process alive.
process.exit();
