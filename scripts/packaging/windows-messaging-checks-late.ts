// Helper routines and late-stage lifecycle/resilience/update checks for `check-windows-messaging.ts`.
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { vpkArgs } from "./windows";
import {
  added,
  app,
  bridges,
  check,
  CLOSED,
  digest,
  env,
  exe,
  FIRST,
  HOMESERVER,
  installed,
  killLife,
  life,
  lifeOk,
  machine,
  MB,
  measure,
  messagesIn,
  MIN,
  must,
  oneSet,
  openLife,
  ownerToken,
  packaged,
  POWERSHELL,
  powershell,
  processes,
  quitLife,
  rebuild,
  ROOT,
  run,
  RUNNER,
  runOk,
  SECOND,
  seconds,
  setOf,
  soundDatabases,
  system32,
  temp,
  tray,
  until,
  whyOf,
} from "./windows-messaging-probe";

export interface ChatState {
  file: string;
  room: string;
}

export const MESSAGE_WORDS = "made-up words";
export const FILE = "made-up file";
export const ARCHIVED = "made-up words from a made-up friend";

export async function keptMessageAndFile(chat: ChatState): Promise<void> {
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

export function archivedWords(): number {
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
export async function packNext(): Promise<{ bridge: string; feed: string }> {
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

/** Defender's own scan of `folder`, excluded or not; its answer, true when nothing was found. */
export async function scan(folder: string, ms: number) {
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

export const sizeOf = async (folder: string): Promise<number> =>
  Number(
    await powershell(
      `[double](Get-ChildItem -LiteralPath '${folder}' -Recurse -File -Force | Measure-Object Length -Sum).Sum`,
      3 * MIN
    )
  ) / MB;

/** Late-stage resource, Defender, Quit, recovery, held-file, and N+1 update checks. */
export async function runWindowsMessagingLateChecks(
  getChat: () => ChatState,
  packing: Promise<{ bridge: string; feed: string }>
): Promise<void> {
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
      await keptMessageAndFile(getChat());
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
      await keptMessageAndFile(getChat());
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
}
