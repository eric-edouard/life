import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { clock, HOUR, MIN, realTime } from "../../core/clock";
import { isSameStamp, readFileStamp } from "../../core/file-stamp";
import { onFileChange } from "../../core/file-trigger";
import { hold } from "../../core/lock";
import type { LogEvent } from "../../core/log";
import { log, recentEvents } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_CODE_DIR } from "../../core/paths";
import { openReadOnly } from "../../core/sqlite";
import { loadTruth } from "../../memory/identity/read-truth";
import { ownerNamesOf } from "../../memory/intake/arrival-intake";
import { wallClockAt } from "../../memory/time/zone-store";
import type { Archived, CopyingStore } from "../../memory/units/sources";
import { ARCHIVED, keptStores } from "../../memory/units/sources";
import {
  ARCHIVE,
  archiveDb,
  CHATS_CHANGED,
  COPY_NOW_DIR,
  MESSAGES_ARRIVED,
} from "../../sources/archive/archived";
import type { Copied } from "../../sources/shared/contract";
import { supervisedJob } from "../health/job-status";
import { hostPlatform } from "../platform/host-platform";
import { screenWords } from "./remember-screen";
import { readRunning } from "./running-code";

// Keeps every WhatsApp, LINE, Telegram, Instagram, Messenger and LinkedIn message the bridges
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

/** The deleted messages one store kept since `since`, opened read-only: the archive is their only copy. */
export function deletedIn(name: string, since: string, media = "''") {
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
  } catch (error) {
    log("run.error", { ...errorOf(error), step });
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
    if (!failing.has(name)) {
      failing.add(name);
      log("run.error", {
        ...errorOf(error),
        step: `archive.${name}`,
      });
    }
  };
  const running: Promise<unknown>[] = [];
  for (const s of stores.filter((x) => !copying.has(x.name))) {
    const job = supervisedJob({
      every: 5000,
      name: `archive.${s.name}`,
      onFailure: (error) => failed(s.name, error),
      run: (): Promise<void> | undefined => {
        const copied = s.store.copy();
        if (copied instanceof Promise) {
          copying.add(s.name);
          return copied
            .then((n) => ended(s, n))
            .finally(() => copying.delete(s.name));
        }
        ended(s, copied);
        return undefined;
      },
    });
    running.push(job.run());
  }
  return Promise.all(running).then(() => undefined);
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
        if (!store) {
          continue;
        }
        copiedAt.set(file, at);
        due.push(store);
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
  keepOpen = hostPlatform.keepAppsOpen,
  once = false,
  readExports = () => undefined,
  shouldContinue = () => true,
  signal,
  sleep,
  stores = keptStores,
}: ArchiveLoopOptions) {
  const wait = sleep ?? (() => sleepUntil(5000, signal));
  const pending = new Set<Promise<void>>();
  const launch = (some = stores()) => {
    const pass = copyAll(failing, some).then(
      () => undefined,
      (error: unknown) => {
        log("run.error", { ...errorOf(error), step: "archive" });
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

export async function runArchive(
  once: boolean
): Promise<{ state: "stopped" | "restarting" }> {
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
  const stopLinked = once
    ? undefined
    : hostPlatform.listenForWhatsapp(() =>
        touch(MESSAGES_ARRIVED, "archive.messages_arrived")
      );
  // Beside the copies: this process is the archive's one writer, and on a Mac a child of Life.app, whose Screen Recording it needs.
  const readingScreen = once ? undefined : screenWords().run(stop.signal);
  let isStopped = false;
  try {
    await runArchiveLoop({
      failing,
      once,
      readExports: () => readWhatsappExports(ownerNames),
      shouldContinue: () => readRunning(LIFE_CODE_DIR) === running,
      signal: stop.signal,
    });
  } finally {
    isStopped = stop.signal.aborted;
    stop.abort();
    await readingScreen;
    await stopLinked?.();
    process.off("SIGTERM", onStop);
    process.off("SIGINT", onStop);
  }
  return { state: once || isStopped ? "stopped" : "restarting" };
}

/**
 * One pass over the copies of WhatsApp exports he dropped (`importWhatsappExports`): their messages land in the
 * archive as export rows. A copy Life does not know is logged as its shape alone and skipped: no night fails on it.
 */
function readWhatsappExports(ownerNames: string[]) {
  for (const source of ARCHIVED) {
    readSourceExports(source, ownerNames);
  }
}

function readSourceExports(
  source: (typeof ARCHIVED)[number],
  ownerNames: string[]
) {
  const drain = source.exports?.drainPending;
  if (!drain) {
    return;
  }
  try {
    const { added, failed, left } = drain({
      atWallOf: wallClockAt,
      ownerNames,
    });
    if (added > 0 || left > 0) {
      log("run.end", {
        leftToLiveCopy: left,
        messages: added,
        step: `archive.${source.name}-export`,
      });
    }
    for (const report of failed) {
      log("run.error", {
        ...report.fields,
        step: `archive.${source.name}-export`,
      });
    }
  } catch (error) {
    // Not a shape Life can report (a disk, a store): an incident of the archive's own, as any store's.
    log("run.error", {
      ...errorOf(error),
      step: `archive.${source.name}-export`,
    });
  }
}
