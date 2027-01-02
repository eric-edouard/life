import { clock, isMeasuredCopy, MIN, SECOND } from "../../core/clock";
import { writeJson } from "../../core/files";
import { checkHostTakeover } from "../../core/host-lease";
import { hold } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_CODE_DIR } from "../../core/paths";
import { convertInstructionsAtStart } from "../../memory/matters/convert-instructions-v2";
import { isLocked } from "../../memory/store/memory-lock";
import { listening } from "../../memory/units/sources";
import { installCodex } from "../../models/runtime-auth";
import type { StoredPress } from "../../voice-server/voice-server-feed";
import { poll, unhandledPresses } from "../../voice-server/voice-server-feed";
import { openStore } from "../../voice-server/voice-store";
import { supervisedJob } from "../health/job-status";
import type { WatcherHealth } from "../health/watcher-health";
import { WATCHER_HEALTH, readWatcherHealth } from "../health/watcher-health";
import { readRunning, untilNewCode } from "../processes/running-code";
import { reportInstallActiveIfDue } from "../settings/install-active";
import type { Pending, Speech } from "./spoken-ask/hearing-queue";
import {
  TRIES,
  fold,
  hearings,
  holdFor,
  resumed,
  retryHearing,
  saveHearings,
} from "./spoken-ask/hearing-queue";
import {
  hearPress,
  recordTranscriptUnavailablePress,
} from "./spoken-ask/press/hear-press";
import { hear, speechIn } from "./spoken-ask/wake/hear-wake-words";
import { endSilentMarkedWakes } from "./spoken-ask/wake/marked-wake-ends";
import { startTodoListRead } from "./todo-list-read";
import { startArrivalTriggers, startPersonPageJobs } from "./watch-arrivals";
import { earliest, syncVoiceIndex, voiceSyncWait } from "./watch-index";
import { WATCH_JOBS } from "./watch-jobs";

// `bun life watch` (kept running by the app): long-polls the voice server's change feed into the store and, when a page changed
// anything, rewrites the voice units from where it touched and their index rows; the whole index when a unit went
// or a code rule dropped or took one back, or what the full rebuild reads changed (not while the nightly holds the lock). Every 5 minutes it
// builds today's units from every other source the same way (`gather`); its model calls describe today's new files
// (`describeFilesOnArrival`), read what arrived (`readArrivals`), name the voices of a conversation under way or just
// closed (`nameVoicesOnArrival`) and pick the icons of open matters with none (`pickIconsOnArrival`), never awaited by the tick. Health is in
// derived/watch/health.json (`bun life watch status`). An outage (the Mac offline, mostly) delays, never loses: the cursor
// is gap-free and speech up to a week old is still heard, so nothing alerts on it (decided 20 Oct).
// It also hears "hey Life": after the wait for complete or open speech (`speechIn`, `SPEECH_WAIT_MS`), `hear` records its asks
// once verified. Unidentified speech waits up to `NAMING_MS`. `todo-list-read.ts` reads his to-do list when its store changes (hourly
// besides; each minute for a backend with no files here): the voice server down never stops it (1 Nov: 20 h without one). Every 30 minutes his calendar follows the appointments. Every 10 minutes, on another, what search ranks by meaning is embedded, and on a third the photos with no description are described.

const RETRY_MS = 30_000;
/** The health after one poll. */
export function afterPoll(
  prev: WatcherHealth | null,
  at: Date,
  result: { cursor: string } | { error: string },
  started = at
): WatcherHealth {
  const ok = "cursor" in result;
  let lastOkAt = prev ? prev.lastOkAt : null;
  if (ok) {
    lastOkAt = at.toISOString();
  }
  const quietMs = at.getTime() - new Date(lastOkAt ?? started).getTime();
  return {
    consecutiveErrors: ok ? 0 : (prev?.consecutiveErrors ?? 0) + 1,
    cursor: ok ? result.cursor : (prev?.cursor ?? "0"),
    lagSec: Math.round(quietMs / SECOND),
    lastError: ok ? null : result.error,
    lastOkAt,
    lastPollAt: at.toISOString(),
  };
}

const writeHealth = (health: WatcherHealth) =>
  writeJson(WATCHER_HEALTH, health);

export async function watch(
  emit: (event: "quiet" | "restarting") => void = () => undefined
): Promise<{ state: "restarting" }> {
  // The code it runs, read before it may wait for another install: new code meanwhile restarts it on taking over.
  const running = readRunning(LIFE_CODE_DIR);
  await hold("watch");
  // One-time (17 Dec 2026): a failure crashes the watcher, shown on the Crashes card, before it reads any message.
  await convertInstructionsAtStart();
  reportInstallActiveIfDue();
  setInterval(
    () => {
      reportInstallActiveIfDue();
    },
    60 * 60 * 1000
  ).unref();
  if (!isMeasuredCopy()) {
    installCodex("startup").catch((error: unknown) =>
      log("run.error", { ...errorOf(error), step: "watch.codex" })
    );
  }
  const started = clock();
  // Before the first minute: a watched list is read by its trigger alone.
  const stopTodoListRead = startTodoListRead();
  for (const job of WATCH_JOBS) {
    job.start();
  }
  const personTimers = startPersonPageJobs();
  const timers = [
    ...WATCH_JOBS.map((job) =>
      setInterval(() => {
        void job.run();
      }, job.every)
    ),
    ...personTimers,
  ];
  // Never sleep is matched at once: an update's restart must not leave a lid-closed Mac a minute to fall asleep.
  void WATCH_JOBS.find((job) => job.name === "watch.never-sleep")?.run();
  const stops = startArrivalTriggers(stopTodoListRead);
  try {
    return await (listening()
      ? listen(running, started, emit)
      : quiet(running, emit));
  } finally {
    for (const t of timers) {
      clearInterval(t);
    }
    for (const stop of stops) {
      stop();
    }
  }
}

interface PendingPress {
  press: StoredPress;
  tries: number;
}

const tryHearPress = async (
  store: Parameters<typeof hearPress>[0],
  entry: PendingPress,
  pending?: Pending
): Promise<{ heard: boolean; marked: boolean }> => {
  try {
    return await hearPress(store, entry.press, clock().getTime(), pending);
  } catch (error: unknown) {
    entry.tries += 1;
    const isLost = entry.tries >= TRIES;
    log("run.error", {
      ...errorOf(error),
      lost: isLost,
      step: "watch.hear_press",
    });
    if (isLost) {
      recordTranscriptUnavailablePress(store, entry.press);
    }
    return { heard: isLost, marked: false };
  }
};

export const drainPendingPresses = async (
  store: Parameters<typeof hearPress>[0],
  pendingPresses: Map<string, PendingPress>,
  incoming: readonly StoredPress[],
  owed: Date | null,
  pending?: Pending
): Promise<Date | null> => {
  let nextOwed = owed;
  for (const press of incoming) {
    if (!pendingPresses.has(press.id)) {
      pendingPresses.set(press.id, { press, tries: 0 });
    }
  }
  // Each press trims speech at the previous handled press. Wait for its
  // durable mark before advancing the same device, even after a failed write.
  const heldSources = new Set<string>();
  const entries = [...pendingPresses.values()].sort(
    (a, b) => Date.parse(a.press.pressedAt) - Date.parse(b.press.pressedAt)
  );
  const hearNext = async (index: number): Promise<void> => {
    const entry = entries[index];
    if (!entry) {
      return;
    }
    const { press } = entry;
    if (!heldSources.has(press.sourceId)) {
      const result = await tryHearPress(store, entry, pending);
      if (result.marked) {
        nextOwed = earliest(nextOwed, new Date(press.pressedAt));
      }
      if (result.heard) {
        pendingPresses.delete(press.id);
      } else {
        heldSources.add(press.sourceId);
      }
    }
    await hearNext(index + 1);
  };
  await hearNext(0);
  return nextOwed;
};

/** Process a poll's presses and due conversations, saving what the next poll still owes. */
export async function hearPage(
  store: ReturnType<typeof openStore>,
  pending: Pending,
  pendingPresses: Map<string, PendingPress>,
  page: Pick<Awaited<ReturnType<typeof poll>>, "owner" | "presses">,
  owed: Date | null
): Promise<Date | null> {
  const speech: Speech = (conversation, from) =>
    speechIn(store, conversation, from);
  // A press and its wake can arrive on the same page. Expose both before settling either.
  fold(
    pending,
    page.owner.map((t) => ({
      ...t,
      unnamed: t.ref === undefined || t.ref === "",
    })),
    clock().getTime(),
    clock().getTime()
  );
  if (page.owner.length) {
    saveHearings(store, pending);
  }
  let nextOwed = await drainPendingPresses(
    store,
    pendingPresses,
    page.presses,
    owed,
    pending
  );

  const due = hearings(pending, [], clock().getTime(), speech);
  for (const h of due) {
    try {
      const { heard, marked, retryAt } = await hear(
        store,
        h.conversation,
        h.from,
        clock().getTime(),
        h.queuedAt
      );
      if (marked) {
        nextOwed = earliest(nextOwed, new Date(h.from));
      }
      if (!heard) {
        pending.set(h.conversation, {
          ...(retryAt !== undefined && { retryAt }),
          ...(h.queuedAt !== undefined && { queuedAt: h.queuedAt }),
          at: clock().getTime(),
          from: h.from,
          tries: 0,
        });
      }
    } catch (error) {
      retryHearing(pending, h, clock().getTime());
      log("run.error", {
        ...errorOf(error),
        tries: h.tries + 1,
        step: "watch.hear",
      });
    }
  }
  if (due.length) {
    saveHearings(store, pending);
  }
  endSilentMarkedWakes(store, pending, clock().getTime());
  return nextOwed;
}

async function listen(
  running: string,
  started: Date,
  emit: (event: "quiet" | "restarting") => void
): Promise<{ state: "restarting" }> {
  const store = openStore();
  const pending = resumed(store, clock().getTime());
  const pendingPresses = new Map<string, PendingPress>(
    unhandledPresses(store).map((press) => [press.id, { press, tries: 0 }])
  );
  const speech: Speech = (conversation, from) =>
    speechIn(store, conversation, from);
  let health = readWatcherHealth();
  // At start, every unit follows the store (and the index is owed whole: `isIndexOwed`).
  let owed: Date | null = new Date(0);
  // The first poll answers at once, so health and units are fresh at start; later ones hold for news.
  let more = true;
  let syncedAt = 0;
  const pollJob = supervisedJob({
    every: MIN,
    name: "watch.poll",
    persistRuns: false,
    onFailure: () => undefined,
    run: async () => {
      let waitS = 0;
      if (!more) {
        const held = holdFor(pending, clock().getTime(), speech);
        waitS = pendingPresses.size > 0 ? Math.min(2, held) : held;
        // Units owed are written on time though nothing more is said; a night holding the lock is waited for as ever.
        if (owed && !isLocked()) {
          const wait = voiceSyncWait(syncedAt, clock().getTime());
          waitS = Math.min(waitS, Math.max(1, Math.ceil(wait / SECOND)));
        }
      }
      const page = await poll(store, waitS);
      const nextMore = page.more;
      more = nextMore;
      owed = earliest(owed, page.touched);
      owed = await hearPage(store, pending, pendingPresses, page, owed);
      // The nightly rewrites the same unit files and index: while it holds the lock (`isLocked` spares the log a line
      // each poll), `owed` keeps the sync due.
      const isSyncDue = voiceSyncWait(syncedAt, clock().getTime()) === 0;
      if (isSyncDue && !(more || isLocked())) {
        const afterSync = await syncVoiceIndex(store, owed);
        owed = afterSync;
        syncedAt = clock().getTime();
      }
      return { cursor: page.cursor };
    },
  });
  // A commit changed apps/server/src/ or prompts/, or his sources changed, or another computer took over: exit so the supervisor stops this host.
  while (readRunning(LIFE_CODE_DIR) === running) {
    if (checkHostTakeover().stopped) {
      break;
    }
    let result: { cursor: string } | { error: string };
    let failure: ReturnType<typeof errorOf> | undefined;
    const outcome = await pollJob.run();
    if (outcome?.ok === true) {
      result = outcome.value;
    } else {
      failure = errorOf(outcome?.error ?? new Error("poll already running"));
      result = { error: failure.error };
    }

    health = afterPoll(health, clock(), result, started);
    if ("error" in result && health.consecutiveErrors === 1) {
      log("run.error", { ...failure, step: "watch" });
    }
    writeHealth(health);
    if ("error" in result) {
      await Bun.sleep(RETRY_MS);
    }
  }
  emit("restarting");
  return { state: "restarting" };
}

/** With no voice to poll, the health record still says the watcher runs: a stopped one is noticed all the same (`look-for-broken-setup.ts`). */
export const beatQuiet = () => {
  const health = readWatcherHealth();
  const cursor = health?.cursor ?? "0";
  writeHealth(afterPoll(health, clock(), { cursor }));
};

/** No voice source: nothing to hear or fold; the to-do minute runs on its timer until new code. */
async function quiet(
  running: string,
  emit: (event: "quiet" | "restarting") => void
): Promise<{ state: "restarting" }> {
  emit("quiet");
  beatQuiet();
  const beat = setInterval(beatQuiet, MIN);
  try {
    await untilNewCode(running, LIFE_CODE_DIR);
  } finally {
    clearInterval(beat);
  }
  return { state: "restarting" };
}
