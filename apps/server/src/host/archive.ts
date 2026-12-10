import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { clock, DAY, HOUR, MIN, realTime } from "../core/clock";
import { onFileChange } from "../core/file-trigger";
import { isSameStamp, readFileStamp } from "../core/files";
import { hold } from "../core/lock";
import { type LogEvent, log, recentEvents } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_CODE_DIR } from "../core/paths";
import { WINDOWS } from "../core/platform";
import { exec, readRunning } from "../core/proc";
import { openReadOnly } from "../core/sqlite";
import { ownerNamesOf } from "../memory/arrival-intake";
import { loadTruth } from "../memory/read-truth";
import {
  ARCHIVED,
  type Archived,
  type CopyingStore,
  keptStores,
} from "../memory/sources";
import { wallClockAt } from "../memory/zones";
import {
  ARCHIVE,
  archiveDb,
  CHATS_CHANGED,
  COPY_NOW_DIR,
  MESSAGES_ARRIVED,
} from "../sources/archived";
import type { Copied } from "../sources/contract";
import { copyWhatsapp } from "../sources/whatsapp";
import { importWhatsappExports } from "../sources/whatsapp-export";
import { type ExitSlot, runCommander, setExit } from "./cli-output";

// Keeps every message the Mac's WhatsApp app receives, and every LINE, Telegram, Instagram, Messenger and LinkedIn message the bridges
// hold, before a delete for everyone wipes it, and every version of each Apple Note, which Notes overwrites in place.
// The only copy of what an app wiped is one taken while it existed. The apps' stores are opened read-only; only the
// archive is written (one SQLite file per source). Each source copies its own store (`store` in its descriptor); one
// app being closed or locked never stops the others. Query the deleted ones with `archive deleted`.

/** When the archive last copied anything into a store (a new message or note version); null: none yet, or no store. */
export function lastCopied({ name, store }: Archived, dir = ARCHIVE) {
  const path = archiveDb(name, dir);
  if (!existsSync(path)) {
    return null;
  }
  const db = openReadOnly(path);
  try {
    return (
      db
        .query<{ at: string | null }, []>(
          `select max(seenAt) as at from ${store.copies}`
        )
        .get()?.at ?? null
    );
  } finally {
    db.close();
  }
}

// An app opened less than 10 minutes ago is not opened again, so one that fails to start is not relaunched every pass.
const REOPEN_MS = 600_000;
const openedAt = new Map<string, number>();

/** The kept stores' apps to open: not among `running` (process names) and not opened in the last 10 minutes. */
export const appsToOpen = (
  running: string[],
  now: number,
  opened = openedAt,
  stores: Archived[] = keptStores()
) =>
  stores
    .flatMap((s) => (s.store.app ? [s.store.app] : []))
    .filter(
      (app) =>
        !running.includes(app) && now - (opened.get(app) ?? 0) >= REOPEN_MS
    );

/**
 * Opens each store's app that is not running, hidden and in the background (`ps -c` names them as `store.app` does), each
 * `open` given 5 s at most, so a hung LaunchServices never holds up the copies. Windows has no Mac store apps to keep
 * open, whatever a store's list says: there it does nothing.
 */
async function keepAppsOpen() {
  if (WINDOWS) {
    return;
  }
  const now = clock().getTime();
  const running = (await exec(["ps", "-axco", "comm="])).stdout.split("\n");
  await Promise.all(
    appsToOpen(running, now).map(async (app) => {
      openedAt.set(app, now);
      const { code, stderr } = await exec(["open", "-g", "-j", "-a", app], {
        timeout: 5000,
      });
      console.log(
        `${new Date(now).toISOString()} opened ${app}${code ? `: failed, ${stderr.trim()}` : ""}`
      );
    })
  );
}

/** The deleted messages one store kept since `since`, opened read-only: the archive is their only copy. */
function deletedIn(name: string, since: string, media = "''") {
  const path = archiveDb(name);
  if (!existsSync(path)) {
    return [];
  }
  const db = openReadOnly(path);
  try {
    return db
      .query<
        {
          at: string;
          chatName: string | null;
          media: string;
          senderName: string | null;
          text: string;
        },
        [string]
      >(
        `select at, chatName, senderName, text, ${media} as media from deleted where deletedSeenAt > ?`
      )
      .all(since);
  } finally {
    db.close();
  }
}

function printDeleted(days: number) {
  const since = new Date(clock().getTime() - days * DAY).toISOString();
  const rows = ARCHIVED.flatMap(({ name, store }) =>
    store.deleted ? deletedIn(name, since, store.deleted.media) : []
  ).sort((a, b) => a.at.localeCompare(b.at));
  for (const r of rows) {
    const media = r.media ? ` [${join(ARCHIVE, "media", r.media)}]` : "";
    console.log(
      `${r.at}  ${r.chatName ?? "?"}${r.senderName ? ` · ${r.senderName}` : ""}: ${r.text.replaceAll("\n", " ")}${media}`
    );
  }
}

// A store failing since its first failed pass until its next good one is an incident, logged at both ends
// (`archive.<store>`: run.error, run.end). The log is its only record: read back on a restart (each commit), by the
// night's line, and by the nightly tick that emails him an hour in (18 Oct: a chat app's store would not open for 5 hours,
// unseen, and what is deleted meanwhile is lost).

// ponytail: an incident open over 7 days drops out of the window until the archive restarts and logs it again.
export const ARCHIVE_LOOKBACK = 7;

/** The incidents open at the end of `lines` (run events, oldest first): each store's first failed pass. */
export function openIncidents(lines: LogEvent[]) {
  const started = new Map<string, LogEvent>();
  for (const e of lines.filter((l) => l.step.startsWith("archive."))) {
    const name = e.step.slice("archive.".length);
    if (e.kind === "run.error") {
      started.set(name, e);
    } else {
      started.delete(name);
    }
  }
  return started;
}

/** An incident counts as failing once open this long: one failed 5 s pass (a store briefly busy) is not an outage. */
export const ARCHIVE_FAILING_AFTER = HOUR;

/** The stores failing now (an incident open for `ARCHIVE_FAILING_AFTER`), by store, from the last 7 days of derived/log. */
export async function archiveFailing(now = clock().getTime()) {
  const kept = new Set(keptStores().map((s) => s.name as string));
  // A store he turned off since has no incident: it is no longer copied, so nothing would ever close it.
  return [...openIncidents(await recentEvents(ARCHIVE_LOOKBACK))].filter(
    ([name, e]) =>
      kept.has(name) && now - new Date(e.at).getTime() >= ARCHIVE_FAILING_AFTER
  );
}

/** Touches one of the archive's stamps (`MESSAGES_ARRIVED`, `CHATS_CHANGED`). A failed stamp fails no copy: the readers' own timers still come. */
function touch(stamp: string, step: string) {
  try {
    writeFileSync(stamp, "");
  } catch (e) {
    log("run.error", { ...errorOf(e), step });
  }
}

/** The stores whose copy is still running (an async one, over the network): a pass skips them. */
const copying = new Set<string>();

/**
 * One pass: each kept store copied, its failures opened and closed as incidents. A sync copy runs now, in order; an
 * async one runs on without holding the others, and the next pass skips it until it ends. The promise ends with all.
 */
export function copyAll(failing: Set<string>, stores = keptStores()) {
  const ended = ({ kind, name }: Archived, copied: Copied) => {
    if (failing.delete(name)) {
      log("run.end", { step: `archive.${name}` });
    }
    if (copied.messages > 0 && (kind === "chat" || kind === "mail")) {
      touch(MESSAGES_ARRIVED, "archive.messages_arrived");
    }
    if (copied.chatRows > 0) {
      touch(CHATS_CHANGED, "archive.chats_changed");
    }
  };
  const failed = (name: string, error: unknown) => {
    console.error(clock().toISOString(), name, error);
    if (!failing.has(name)) {
      failing.add(name);
      log("run.error", {
        ...errorOf(error),
        step: `archive.${name}`,
      });
    }
  };
  const running: Promise<void>[] = [];
  for (const s of stores.filter((x) => !copying.has(x.name))) {
    const { name, store } = s;
    try {
      const copied = store.copy();
      if (copied instanceof Promise) {
        copying.add(name);
        running.push(
          copied
            .then(
              (n) => ended(s, n),
              (e) => failed(name, e)
            )
            .finally(() => copying.delete(name))
        );
      } else {
        ended(s, copied);
      }
    } catch (error) {
      failed(name, error);
    }
  }
  return Promise.all(running);
}

const sleepUntil = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** A store copied on a copy ask is copied on another at most this often: asks inside it coalesce into one copy after it. */
const COPY_ASK_EVERY_MS = 1000;

const stampsIn = (dir: string) => {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".stamp"))
      .map((n) => [n, readFileStamp(join(dir, n))] as const);
  } catch {
    return [];
  }
};

/**
 * Hears the copy asks (`COPY_NOW_DIR`, glossary "copy ask") and copies only the stores whose stamp moved since it last
 * looked, each at most once per `COPY_ASK_EVERY_MS` (asks inside it coalesce into one copy after it). Returns its stop.
 * A test passes its own `trigger` and `now`, and runs the job itself.
 */
export function onCopyAsks(
  copy: (stores: CopyingStore[]) => Promise<void>,
  stores: () => CopyingStore[],
  { dir = COPY_NOW_DIR, now = realTime, trigger = onFileChange } = {}
) {
  mkdirSync(dir, { recursive: true });
  const looked = new Map(stampsIn(dir));
  const copiedAt = new Map<string, number>();
  return trigger({
    debounceMs: 20,
    dir,
    fallbackMs: MIN,
    job: "archive.copy-asks",
    named: (n) => n.endsWith(".stamp"),
    run: async () => {
      const at = now();
      const due: CopyingStore[] = [];
      const waits: number[] = [];
      for (const [file, stamp] of stampsIn(dir)) {
        if (isSameStamp(looked.get(file), stamp)) {
          continue;
        }
        const store = stores().find((s) => `${s.name}.stamp` === file);
        const wait = COPY_ASK_EVERY_MS - (at - (copiedAt.get(file) ?? 0));
        if (store && wait > 0) {
          waits.push(wait);
          continue;
        }
        looked.set(file, stamp);
        if (store) {
          copiedAt.set(file, at);
          due.push(store);
        }
      }
      if (due.length > 0) {
        await copy(due);
      }
      return waits.length > 0 ? { againInMs: Math.min(...waits) } : undefined;
    },
  });
}

export interface ArchiveLoopOptions {
  failing: Set<string>;
  keepOpen?: () => Promise<void>;
  once?: boolean;
  readExports?: () => void;
  shouldContinue?: () => boolean;
  signal?: AbortSignal;
  sleep?: () => Promise<void>;
  stores?: () => ReturnType<typeof keptStores>;
}

/**
 * Runs the archive pass loop: `--once` awaits every store (including async remote ones) and returns; daemon mode
 * starts the 5 s local poll loop immediately without waiting on slow remote startup copies, skips in-flight async
 * stores on subsequent ticks, and drains in-flight background copies cleanly on stop or code change.
 */
export async function runArchiveLoop({
  failing,
  keepOpen = keepAppsOpen,
  once = false,
  readExports = () => undefined,
  shouldContinue = () => true,
  signal,
  sleep,
  stores = keptStores,
}: ArchiveLoopOptions): Promise<void> {
  const wait = sleep ?? (() => sleepUntil(5000, signal));
  const pending = new Set<Promise<void>>();
  const launch = (some = stores()) => {
    const pass = copyAll(failing, some).then(
      () => undefined,
      (error) => {
        console.error(clock().toISOString(), "archive", error);
      }
    );
    pending.add(pass);
    pass.finally(() => {
      pending.delete(pass);
    });
    return pass;
  };
  if (once) {
    await launch();
    readExports();
    return;
  }
  const stopAsks = onCopyAsks(launch, stores);
  try {
    launch();
    readExports();
    while (!signal?.aborted && shouldContinue()) {
      // ponytail: 5 s poll; a message sent and deleted within one tick is missed. Watch the WAL file if that matters.
      // biome-ignore lint/performance/noAwaitInLoops: sequential poll loop
      await Promise.all([keepOpen(), wait()]);
      if (signal?.aborted || !shouldContinue()) {
        break;
      }
      launch();
      readExports();
    }
  } finally {
    stopAsks();
    await Promise.allSettled(pending);
  }
}

async function runArchive(once: boolean): Promise<number> {
  const running = readRunning(LIFE_CODE_DIR);
  // A hand `--once` too: while the service runs, it would be a second archiver.
  await hold("archive");
  const failing = new Set(
    openIncidents(await recentEvents(ARCHIVE_LOOKBACK)).keys()
  );
  const ownerNames = ownerNamesOf(await loadTruth());
  const stop = new AbortController();
  const onStop = () => stop.abort();
  process.on("SIGTERM", onStop);
  process.on("SIGINT", onStop);
  try {
    await runArchiveLoop({
      failing,
      once,
      readExports: () => readWhatsappExports(ownerNames),
      shouldContinue: () => readRunning(LIFE_CODE_DIR) === running,
      signal: stop.signal,
    });
  } finally {
    process.off("SIGTERM", onStop);
    process.off("SIGINT", onStop);
  }
  if (!(once || stop.signal.aborted)) {
    console.log(`${clock().toISOString()} new code or sources: restarting`);
  }
  return 0;
}

/** Builds `bun life archive` (`[--once] | deleted [days] | whatsapp <folder>`). Zero options on `archive` itself. */
export function buildArchiveCommand(slot: ExitSlot): Command {
  const cmd = new Command("archive").description(
    "Archive live messages, list deleted messages, or import a WhatsApp store"
  );
  cmd
    .command("run", { hidden: true, isDefault: true })
    .description("Run the archive loop")
    .option("--once", "run one archive pass and exit")
    .action(
      setExit(slot, (opts: { once?: boolean }) =>
        runArchive(Boolean(opts.once))
      )
    );
  cmd
    .command("deleted")
    .description("Print deleted messages")
    .argument("[days]", "days to look back", "7")
    .action(
      setExit(slot, (days: string) => {
        printDeleted(Number(days));
        return 0;
      })
    );
  cmd
    .command("whatsapp")
    .description("Copy a full older WhatsApp ChatStorage.sqlite store once")
    .argument("<folder>", "folder containing ChatStorage.sqlite")
    .action(
      setExit(slot, async (folder: string) => {
        if (!existsSync(join(folder, "ChatStorage.sqlite"))) {
          console.error(
            "usage: bun life archive whatsapp <folder containing ChatStorage.sqlite>"
          );
          return 2;
        }
        await hold("archive");
        console.log(
          `${copyWhatsapp(folder, ARCHIVE, clock().getTime(), true).messages} new WhatsApp message versions`
        );
        return 0;
      })
    );
  return cmd;
}

export const archiveCommand = (args: string[]) =>
  runCommander(buildArchiveCommand, args);

/** The WhatsApp export copies read since this process started: one that failed is retried only by a new one (an update). */
const triedExports = new Set<string>();

/**
 * One pass over the copies of WhatsApp exports he dropped (`importWhatsappExports`): their messages land in the
 * archive as export rows. A copy Life does not know is logged as its shape alone and skipped: no night fails on it.
 */
function readWhatsappExports(ownerNames: string[]) {
  try {
    const { added, failed } = importWhatsappExports(triedExports, {
      atWallOf: wallClockAt,
      ownerNames,
    });
    if (added > 0) {
      console.log(
        `${clock().toISOString()} ${added} WhatsApp messages from an export`
      );
    }
    for (const report of failed) {
      log("run.error", { ...report.fields, step: "archive.whatsapp-export" });
    }
  } catch (error) {
    // Not a shape Life can report (a disk, a store): an incident of the archive's own, as any store's.
    console.error(clock().toISOString(), "whatsapp export", error);
    log("run.error", {
      ...errorOf(error),
      step: "archive.whatsapp-export",
    });
  }
}
