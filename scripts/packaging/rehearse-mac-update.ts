import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { realTime } from "../../apps/server/src/core/clock";
import { sha256Hasher } from "../../apps/server/src/core/hash";
import type { PairedPhone } from "../e2e/pair-fixture";
import { pairPhone, readGateway } from "../e2e/pair-fixture";
import { parseScriptArgs } from "../shared/script-cli";
import {
  AGENTS,
  answerOf,
  APP,
  assert,
  cleanUp,
  DATA,
  HELPER,
  installed,
  life,
  must,
  pidsOf,
  PUBLIC,
  reportMac,
  run,
  say,
  setUp,
  show,
  STATE,
  statusOf,
  SUPPORT,
  tell,
  until,
  voicePid,
} from "./installed-mac";

// A paired phone updates an installed Mac, on a disposable runner only:
//   bun scripts/packaging/rehearse-mac-update.ts <feed|ahead|plain|busy|stuck|update|before|never|after> <the apps of mac-rehearsal-builds.sh>
// Voice runs from Life.app throughout. A loopback phone pairs, asks for a check, reads the offer and taps Update; then
// Sparkle, launchd and the watcher do everything themselves, over https on this machine.
//   feed:   only that this machine trusts the update feed, before anything is built.
//   ahead:  plain, with the new version downloaded before the tap: the feed then refuses it, so only that copy can install.
//   plain:  it stores data the same way and stays: the time he waits, with nothing else going on.
//   busy:   the same while agents wait on Life's events and a command of Life's outlasts its 20 seconds.
//   stuck:  a command ignores being asked to end: the update fails saying so, Life goes on, and Try again works.
//   update: the new version says it stores data differently, passes the write boundary and stays.
//   before: it fails before its first write, with the watcher killed on the way: the previous version comes back.
//   never:  it stores data the same way and never stays healthy: the previous version comes back. Then ahead, plain, busy and stuck.
//   after:  it fails after its first write: never rolled back, and once it starts again the next update is offered.
// Never print the local key, the pairing link or a token.

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  options: {},
  usage: "Usage: bun scripts/packaging/rehearse-mac-update.ts <mode> <builds>",
});
const mode = z
  .enum([
    "feed",
    "ahead",
    "plain",
    "busy",
    "stuck",
    "update",
    "before",
    "never",
    "after",
  ])
  .parse(positionals[0]);
const builds = z.string().min(1).parse(positionals[1]);

const UPDATE = join(STATE, "host-update");
const JOURNAL = join(UPDATE, "transaction.json");
const FLAG = join(STATE, "rehearse-failure");
const LOCAL = "http://127.0.0.1:46201";
const OLD = "1.0.0";
const isSameShape = ["ahead", "plain", "busy", "stuck", "never"].includes(mode);
const target = isSameShape ? "1.0.2" : "1.0.1";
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

/** What an unpaired caller of the phone's own route is told: the gateway answers, not just listens. */
const isServing = async () =>
  (await statusOf(`${PUBLIC}/host-update`))?.status === 401;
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
const readStatus = () => {
  try {
    const status = readFileSync(join(UPDATE, "status.json"), "utf8");
    return Status.parse(JSON.parse(status));
  } catch {
    return undefined;
  }
};
/** Downloaded, and about to stop everything, or a second into it: an idle Life can be done waiting within a single look.
 * Life also says "waiting" right after the tap, with a stage. */
const isAboutToInstall = () => {
  const status = readStatus();
  return (
    status?.phase === "installing" ||
    (status?.phase === "waiting" && status.stage === undefined)
  );
};
/** The data as the previous version left it. Life writes `install` once everything but the app itself has stopped, and
 * can be gone 10 ms later. It quits only when Sparkle's installer asks, and the new version starts only after that: the
 * installer is held still from before the hand-over until the data is read. */
const digestBetweenVersions = async (id: string) => {
  const end = realTime() + 600_000;
  const handOver = async (isReached: () => boolean) => {
    while (!isReached()) {
      assert(realTime() < end, "Life never handed over to the installer");
      assert(
        readJournal()?.phase === "installing" &&
          readStatus()?.phase !== "failed",
        "the update ended without a hand-over"
      );
      await Bun.sleep(20);
    }
  };
  await handOver(isAboutToInstall);
  const [installer, ...others] = pidsOf("/Autoupdate app\\.life\\.mac ");
  assert(
    installer !== undefined && others.length === 0,
    "not exactly one installer to hold still"
  );
  process.kill(installer, "SIGSTOP");
  try {
    assert(
      !existsSync(join(UPDATE, id, "install")),
      "the installer was held still too late"
    );
    await handOver(() => existsSync(join(UPDATE, id, "install")));
    const running = pidsOf(`^${APP}/Contents/(Helpers|Resources)/`);
    assert(
      running.length === 0,
      `something beside the app still ran at the hand-over: ${run(["ps", "-o", "pid=,command=", "-p", running.join(",")]).stdout}`
    );
    const digest = digestOfData();
    assert(digest.size > 2, "there is no data to compare");
    return digest;
  } finally {
    process.kill(installer, "SIGCONT");
  }
};

// The update feed, over https this machine trusts for the length of the run: Life's own rule for a feed.
let feed = target;
let isPackageServed = true;
/** The package files Life downloaded, in order. */
const downloaded: string[] = [];
function serveFeed() {
  const dir = join(process.env.RUNNER_TEMP ?? "/tmp", "feed-certificate");
  mkdirSync(dir, { recursive: true });
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  // One certificate a runner: macOS lets root trust a new one unasked, and asks a person about any change after that.
  if (!existsSync(cert)) {
    must(
      `/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=localhost -addext subjectAltName=DNS:localhost -addext extendedKeyUsage=serverAuth -keyout ${key} -out ${cert}`.split(
        " "
      )
    );
    must(
      [
        ..."sudo security add-trusted-cert -d -r trustRoot -k".split(" "),
        "/Library/Keychains/System.keychain",
        cert,
      ],
      60_000
    );
  }
  must(["security", "verify-cert", "-c", cert, "-p", "ssl", "-s", "localhost"]);
  return Bun.serve({
    fetch(request) {
      const name = new URL(request.url).pathname.slice(1);
      const file = Bun.file(join(builds, feed, name));
      const isFeed = name === "appcast.xml";
      if (!isFeed) {
        downloaded.push(name);
      }
      // `busy` finds the small download gone, and must go on with the whole package.
      const isGone = mode === "busy" && name.endsWith(".delta");
      return /^[\w.-]+$/u.test(name) && (isFeed || (isPackageServed && !isGone))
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
  downloaded: z.boolean().optional(),
  offerId: z.string().optional(),
  phase: z.string(),
  reason: z.string().optional(),
  recoveryOfferId: z.string().optional(),
  stage: z.string().optional(),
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

/** What he waits for after his tap, seen from outside: how long Life is silent, and when his phone says it is done. */
function timeFrom(phone: PairedPhone) {
  const tappedAt = realTime();
  const after = (at: number) => Math.round((at - tappedAt) / 100) / 10;
  let silentAt: number | undefined;
  let silent = 0;
  let backAt = 0;
  const over = new AbortController();
  const looked = (async () => {
    while (!over.signal.aborted) {
      const now = realTime();
      if (await isServing()) {
        if (silentAt !== undefined) {
          silent += realTime() - silentAt;
          backAt = realTime();
          silentAt = undefined;
        }
      } else {
        silentAt ??= now;
      }
      await Bun.sleep(200);
    }
  })();
  const shown = (async () => {
    while (!over.signal.aborted) {
      const status = await phoneReads(phone);
      if (status?.phase === "updated" && status.current === target) {
        return realTime();
      }
      await Bun.sleep(500);
    }
    return undefined;
  })();
  return async (isCounted = true) => {
    if (!isCounted) {
      over.abort();
      return;
    }
    const shownAt = await Promise.race([shown, Bun.sleep(30_000)]);
    over.abort();
    await looked;
    say(
      `TIMES ${JSON.stringify({
        mode,
        tapToBack: after(backAt),
        tapToShown: shownAt === undefined ? undefined : after(shownAt),
        silent: Math.round(silent / 100) / 10,
      })}`
    );
    // The health watch alone is 90 s: a phone told only then would have waited for it.
    assert(
      shownAt !== undefined && shownAt - backAt < 60_000,
      "the phone wasn't told Life is back until the health watch ended"
    );
  };
}

/** What agents leave running from Life.app: waits on events, and a command that ends when asked, or never does. */
function startAgentsWork() {
  const waits = [1, 2, 3].map(() =>
    Bun.spawn([HELPER, "events", "wait", "chat.changed"], {
      stderr: "ignore",
      stdout: "ignore",
    })
  );
  const command = Bun.spawn(
    [
      `${APP}/Contents/Helpers/bun`,
      "-e",
      `${mode === "stuck" ? 'process.on("SIGTERM", () => undefined);' : ""} setInterval(() => undefined, 1000);`,
    ],
    { stderr: "ignore", stdout: "ignore" }
  );
  return { command, waits };
}

function report(error: unknown) {
  tell(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  show(JOURNAL);
  show(join(UPDATE, "status.json"));
  const id = readJournal()?.id;
  if (id !== undefined) {
    for (const name of ["migration.json", "health", "watcher"]) {
      show(join(UPDATE, id, name));
    }
  }
  show(join(UPDATE, "serving.json"));
  reportMac();
}

async function rehearse() {
  // 1. The previous version, set up, with voice running.
  setUp(join(builds, OLD, `Life-${OLD}.zip`));
  if (mode === "ahead") {
    // His switch, turned on before Life opens: by hand, Life's helper changes no setting.
    const file = join(STATE, "settings.json");
    const chosen = z
      .looseObject({})
      .parse(JSON.parse(readFileSync(file, "utf8")));
    writeFileSync(file, JSON.stringify({ ...chosen, updateDownloads: true }));
  }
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
  if (mode === "ahead") {
    await offerOf(phone, target);
    await until("the phone to read it is downloaded", 300, async () => {
      const status = await phoneReads(phone);
      return status?.phase === "available" && status.downloaded === true;
    });
    assert(installed() === OLD, "it was installed before the tap");
    isPackageServed = false;
    say(`${target} is downloaded ahead, and the feed stops serving it`);
  }
  const settings = readFileSync(join(STATE, "settings.json"), "utf8");
  const people = readFileSync(join(DATA, "truth/people.yaml"), "utf8");

  const work =
    mode === "busy" || mode === "stuck" ? startAgentsWork() : undefined;
  if (work) {
    await Bun.sleep(3000);
    assert(work.command.exitCode === null, "the command ended by itself");
    assert(
      work.waits.every(({ exitCode }) => exitCode === null),
      "an event wait ended by itself"
    );
  }

  // 2. The tap.
  let settleTimes: ReturnType<typeof timeFrom> | undefined;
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
    settleTimes = timeFrom(phone);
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
    (armed.shape === armed.targetShape) === isSameShape,
    "the two versions' store shapes aren't what this mode needs"
  );
  say("armed, and Life is idle enough to download");
  if (mode === "stuck") {
    const failed = await until("the update to fail", 400, async () => {
      const status = await phoneReads(phone);
      return status?.phase === "failed" && status.recoveryOfferId !== undefined
        ? status
        : undefined;
    });
    assert(
      failed.reason === "still_running",
      `the phone was told "${failed.reason}"`
    );
    assert(installed() === OLD, `${OLD} didn't stay`);
    await until(`${OLD} to go on`, 60, isServing);
    await until("voice to go on", 180, voicePid);
    say("the phone is told why, and the previous version goes on");
    work?.command.kill("SIGKILL");
    await settleTimes?.(false);
    assert(
      (
        await phoneAsks(phone, {
          action: "retry",
          recoveryOfferId: failed.recoveryOfferId,
        })
      )?.status === 202,
      "Try again was refused"
    );
    settleTimes = timeFrom(phone);
    await until("the second try", 300, () => readJournal()?.id !== armed.id);
  }
  const left =
    mode === "before"
      ? await digestBetweenVersions(armed.id)
      : new Map<string, string>();
  await phaseOf(900, "preflight", "migrating", "validating", "updated");
  if (isSameShape && mode !== "never") {
    await phoneSees(phone, 300, "updated", target);
  }
  assert(installed() === target, `${target} isn't installed`);
  assert(
    !pidsOf(`^${HELPER} .*/voice-server/index\\.js`).includes(oldVoice),
    "the previous voice server outlived its app"
  );
  say(`${target} is installed, from ${downloaded.join(", then ")}`);
  const small = `Life${target}-${OLD}.delta`;
  assert(
    downloaded.includes(small) &&
      downloaded.includes(`Life-${target}.zip`) === (mode === "busy"),
    "the small download wasn't used, or didn't give way to the whole package"
  );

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

  if (["ahead", "plain", "busy", "stuck"].includes(mode)) {
    await settleTimes?.();
    const { id } = await phaseOf(900, "updated");
    say("updated");
    await keepsData(target);
    await phoneSees(phone, 60, "updated", target);
    assert(copiesOf(id).length === 0, "an app copy is left");
  } else if (mode === "update") {
    const { id } = await phaseOf(900, "updated");
    say("updated");
    await settleTimes?.();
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
  await cleanUp().catch(() => tell("Life couldn't be removed"));
} finally {
  await server?.stop(true);
}
// The same runner then times the four plain updates, each on a Life installed afresh.
if (mode === "never") {
  for (const next of ["ahead", "plain", "busy", "stuck"]) {
    const run = Bun.spawn([process.execPath, import.meta.path, next, builds], {
      stderr: "inherit",
      stdout: "inherit",
    });
    if ((await run.exited) !== 0) {
      process.exitCode = 1;
    }
  }
}
// The phone's endpoint can keep the process alive.
process.exit();
