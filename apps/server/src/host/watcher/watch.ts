import { clock, MIN, SECOND } from "../../core/clock";
import { fileAt, onFileChange } from "../../core/file-trigger";
import { hold } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { LIFE_CODE_DIR } from "../../core/paths";
import { settings } from "../../core/settings";
import type { Truth } from "../../memory/identity/read-truth";
import type { RecentVoice } from "../../memory/intake/arrival-intake";
import { readRecentVoice } from "../../memory/intake/arrival-intake";
import { nameVoicesOnArrival } from "../../memory/intake/voice-naming-on-arrival";
import { askItemsOf, ICON_PICKS } from "../../memory/ledger/icon-picks";
import { pickIconsOnArrival } from "../../memory/ledger/pick-icons";
import { runMatterArrival } from "../../memory/matters/matter-arrival";
import { recordInboxDelivered } from "../../memory/matters/matter-delivery";
import { isOpenMatter } from "../../memory/matters/matter-events";
import {
  matterBookStampOf,
  readMatterBook,
} from "../../memory/matters/matters";
import { withdrawDraftsAnsweredInChat } from "../../memory/owner-requests/answered-himself";
import { shownClipsOf } from "../../memory/owner-requests/voice-owner-requests";
import type { readPeople } from "../../memory/people/read-people";
import { isLocked } from "../../memory/store/memory-lock";
import { dayNow } from "../../memory/time/zone-store";
import type { gather } from "../../memory/units/gather";
import { describeFilesOnArrival } from "../../memory/units/message-files";
import { listening } from "../../memory/units/sources";
import type { SourceEvent } from "../../records/source";
import { MESSAGES_ARRIVED } from "../../sources/archive/archived";
import { poll } from "../../sources/voice-server/voice-server-feed";
import { openStore } from "../../sources/voice-server/voice-store";
import { hostObserverReaders } from "../matters/observer-readers";
import { readOpenRequests } from "../owner-requests/inbox";
import {
  DECISIONS_TRIGGER,
  pushNewRequestsIfChanged,
} from "../owner-requests/owner-request-push";
import { readRunning, untilNewCode } from "../processes/running-code";
import { hear, speechIn } from "./hear-wake-words";
import type { Speech } from "./hearing-queue";
import { fold, hearings, holdFor, resumed, TRIES } from "./hearing-queue";
import { supervisedJob } from "./job-status";
import { startTodoListRead } from "./todo-list-read";
import { earliest, publishToday, syncVoiceIndex } from "./watch-index";
import { appointmentsEvery, WATCH_JOBS } from "./watch-jobs";
import type { WatcherHealth } from "./watcher-health";
import { readWatcherHealth, WATCHER_HEALTH } from "./watcher-health";

// `bun life watch` (kept running by the app): long-polls the voice server's change feed into the store and, when a page changed
// anything, rewrites the voice units from where it touched and their index rows; the whole index when a unit went
// or a code rule dropped or took one back, or what the full rebuild reads changed (not while the nightly holds the lock). Every 5 minutes it
// builds today's units from every other source the same way (`gather`); its model calls describe today's new files
// (`describeFilesOnArrival`), read what arrived (`readArrivals`), name the voices of a conversation under way or just
// closed (`nameVoicesOnArrival`) and pick the icons of open matters with none (`pickIconsOnArrival`), never awaited by the tick. Health is in
// derived/watch/health.json (`bun life watch status`). An outage (the Mac offline, mostly) delays, never loses: the cursor
// is gap-free and speech up to a week old is still heard, so nothing alerts on it (decided 20 Oct).
// It also hears "hey Life": once a conversation's speech is complete (`speechIn`, `SPEECH_WAIT_MS`), `hear` records its asks
// (a wake with no speaker waits for one, up to `NAMING_MS`). `todo-list-read.ts` reads his to-do list when its store changes (hourly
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

/** How often today's units from every source but the voice server are built (`gather`) without news: a message archived (`MESSAGES_ARRIVED`) builds them sooner. */
const TODAY_EVERY = 5 * MIN;
/** A burst of messages archived builds today's units once. */
const TODAY_SETTLE_MS = 5000;
/** How soon a new decision line runs the card push: its appends come in bursts. */
const DECISIONS_SETTLE_MS = 200;
/**
 * How often the draft cards he answered in their chat himself are looked for without news (iMessage and Apple Mail,
 * never archived, have only this): a message archived (`MESSAGES_ARRIVED`) looks at once. The card push's trigger then
 * takes them off his phone. ponytail: each look reads each channel holding an open draft card from its earliest card's
 * asking, 14 days at most (a card's deadline); a cursor per channel if a busy one ever costs.
 */
const WITHDRAW_EVERY = 30_000;
/** A message archived looks for his answers after this: a burst, once. */
const WITHDRAW_SETTLE_MS = 1000;
/**
 * What a message the archive copied (`MESSAGES_ARRIVED`) starts, each on its own trigger (runs never overlap) with its
 * old timer the fallback: draft cards he answered in the chat itself withdrawn, today's units built. Their stops.
 */
export const watchMessagesArrived = () => [
  onFileChange({
    debounceMs: WITHDRAW_SETTLE_MS,
    fallbackMs: WITHDRAW_EVERY,
    job: "watch.withdraw",
    ...fileAt(MESSAGES_ARRIVED),
    run: () => {
      withdrawDraftsAnsweredInChat();
    },
  }),
  onFileChange({
    debounceMs: TODAY_SETTLE_MS,
    fallbackMs: TODAY_EVERY,
    job: "watch.today",
    ...fileAt(MESSAGES_ARRIVED),
    run: syncToday,
  }),
];

/**
 * When a message arrives (`watchMessagesArrived`), else on its timer, one at a time: today's units read outside the
 * lock, written (passages prepared) and indexed under it, then the files that arrived described un-awaited
 * (`fileDescriptions.start`): the next run shows them. When a run holds the lock this one is skipped; the other way
 * round, a night that finds the lock held waits for the next.
 */
async function syncToday() {
  // While a run holds the lock its reads would be thrown away.
  if (isLocked()) {
    return;
  }
  const { evidence, people } = await publishToday();
  fileDescriptions.start(evidence.fileEvents);
  const voice = voiceOnce(people.truth);
  startArrivalReader(evidence, people, voice);
  startVoiceNaming(people, voice);
  startIconPicks(people);
}

/**
 * The pass's one read of the watcher's store (`readRecentVoice`), made only when a reader asks for it and shared by
 * both; none while voice is not a source he turned on (`listening`), or when the voice server is unreadable (chats and mail are
 * still read).
 */
function voiceOnce(truth: Truth) {
  let read: Promise<RecentVoice | undefined> | undefined;
  return () => {
    read ??= listening()
      ? readRecentVoice(dayNow(), truth).catch((e: Error): undefined => {
          log("run.error", { ...errorOf(e), step: "watch.arrivals.voice" });
        })
      : Promise.resolve(undefined);
    return read;
  };
}

/** Arrival work shares the same durable status and no-overlap guard as the timed jobs. */
export const fileDescriptions = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.files",
  run: (events: SourceEvent[]) => describeFilesOnArrival(events),
});

const startArrivalReader = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.arrivals",
  run: async (
    evidence: Awaited<ReturnType<typeof gather>>,
    people: Awaited<ReturnType<typeof readPeople>>,
    voice: () => Promise<RecentVoice | undefined>
  ) => {
    const res = await runMatterArrival(
      { ...evidence, voice: await voice() },
      people,
      { readers: hostObserverReaders() }
    );
    if (!isOn("desk")) {
      recordInboxDelivered();
    }
    if (res.appointmentReads > 0) {
      await appointmentsEvery();
    }
  },
}).start;

/** Pruned by nameVoicesOnArrival to the current recent conversations. */
const examined = new Set<string>();
const startVoiceNaming = supervisedJob({
  every: TODAY_EVERY,
  isOn: () => Boolean(settings().voiceNaming),
  name: "watch.voice-naming",
  run: async (
    people: Awaited<ReturnType<typeof readPeople>>,
    voice: () => Promise<RecentVoice | undefined>
  ) => {
    const v = await voice();
    return v && nameVoicesOnArrival(v, people, examined, { shownClipsOf });
  },
}).start;
const startIconPicks = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.icons",
  run: async (people: Awaited<ReturnType<typeof readPeople>>) =>
    pickIconsOnArrival(askItemsOf(await readOpenRequests()), {
      readOpen: async () =>
        (await readMatterBook(people, dayNow())).filter(isOpenMatter),
      stamp: matterBookStampOf([ICON_PICKS]),
    }),
}).start;

export async function watch(
  emit: (event: "quiet" | "restarting") => void = () => undefined
): Promise<{ state: "restarting" }> {
  // The code it runs, read before it may wait for another install: new code meanwhile restarts it on taking over.
  const running = readRunning(LIFE_CODE_DIR);
  await hold("watch");
  const started = clock();
  // Before the first minute: a watched list is read by its trigger alone.
  const stopTodoListRead = startTodoListRead();
  for (const job of WATCH_JOBS) {
    job.start();
  }
  const timers = WATCH_JOBS.map((job) => setInterval(job.run, job.every));
  const stops = [
    // A new decision pushes at once, and so does his correction that settles a card (a guessed person named): its removal
    // reaches his phone at once. The minute look also opens a card waiting past `CONTEST_WAIT`, which writes no line.
    onFileChange({
      debounceMs: DECISIONS_SETTLE_MS,
      ...DECISIONS_TRIGGER,
      fallbackMs: MIN,
      job: "watch.decisions",
      run: pushNewRequestsIfChanged,
    }),
    stopTodoListRead,
    ...watchMessagesArrived(),
  ];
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

async function listen(
  running: string,
  started: Date,
  emit: (event: "quiet" | "restarting") => void
): Promise<{ state: "restarting" }> {
  const store = openStore();
  const pending = resumed(store, clock().getTime());
  const speech: Speech = (conversation, from) =>
    speechIn(store, conversation, from);
  let health = readWatcherHealth();
  // At start, every unit follows the store (and the index is owed whole: `isIndexOwed`).
  let owed: Date | null = new Date(0);
  // The first poll answers at once, so health and units are fresh at start; later ones hold for news.
  let more = true;
  const pollJob = supervisedJob({
    every: MIN,
    name: "watch.poll",
    persistRuns: false,
    onFailure: () => undefined,
    run: async () => {
      const page = await poll(
        store,
        more ? 0 : holdFor(pending, clock().getTime(), speech)
      );
      ({ more } = page);
      owed = earliest(owed, page.touched);
      for (const h of hearings(
        pending,
        page.owner,
        clock().getTime(),
        speech
      )) {
        // Heard again after the next wait: words not fetched (never read as silence), or a wake still waiting for
        // its speaker. `again` is the tries it carries, null when done or lost.
        // biome-ignore lint/performance/noAwaitInLoops: one conversation at a time
        const again = await hear(store, h.conversation, h.from).then(
          ({ heard, marked }) => {
            // Its marks (its spans, on its turns from `from`) changed: the units carry them at the next sync.
            if (marked) {
              owed = earliest(owed, new Date(h.from));
            }
            return heard ? null : h.tries;
          },
          (e: Error): number | null => {
            const lost = h.tries + 1 >= TRIES;
            log("run.error", { ...errorOf(e), lost, step: "watch.hear" });
            return lost ? null : h.tries + 1;
          }
        );
        if (again !== null) {
          fold(
            pending,
            [{ at: h.from, conversation: h.conversation }],
            clock().getTime(),
            again
          );
        }
      }
      // The nightly rewrites the same unit files and index: while it holds the lock (`isLocked` spares the log a line
      // each poll), `owed` keeps the sync due.
      if (!(more || isLocked())) {
        owed = await syncVoiceIndex(store, page.cursor, owed);
      }
      return { cursor: page.cursor };
    },
  });
  // A commit changed apps/server/src/ or prompts/, or his sources changed: exit, the app starts it again (old code lost a request on 15 Oct by reading a renamed prompt).
  while (readRunning(LIFE_CODE_DIR) === running) {
    let result: { cursor: string } | { error: string };
    let failure: ReturnType<typeof errorOf> | undefined;
    // biome-ignore lint/performance/noAwaitInLoops: each pass resumes the preceding voice cursor
    const outcome = await pollJob.run();
    if (outcome?.ok) {
      result = outcome.value;
    } else {
      failure = errorOf(outcome?.error ?? new Error("poll already running"));
      result = { error: failure.error };
    }

    health = afterPoll(health, clock(), result, started);
    if ("error" in result && health.consecutiveErrors === 1) {
      log("run.error", { ...failure, step: "watch" });
    }
    await Bun.write(WATCHER_HEALTH, `${JSON.stringify(health, null, 2)}\n`);
    if ("error" in result) {
      await Bun.sleep(RETRY_MS);
    }
  }
  emit("restarting");
  return { state: "restarting" };
}

/** No voice source: nothing to hear or fold; the to-do minute runs on its timer until new code. */
async function quiet(
  running: string,
  emit: (event: "quiet" | "restarting") => void
): Promise<{ state: "restarting" }> {
  emit("quiet");
  await untilNewCode(running, LIFE_CODE_DIR);
  return { state: "restarting" };
}
