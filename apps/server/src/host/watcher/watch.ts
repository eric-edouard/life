import { readOpenMeaningWaitsNow } from "../../agent-service-reads/meaning-wait-reads";
import { clock, isMeasuredCopy, MIN, SECOND } from "../../core/clock";
import { fileAt, foldersOf, onFileChange } from "../../core/file-trigger";
import { writeJson } from "../../core/files";
import { checkHostTakeover } from "../../core/host-lease";
import { hold } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import {
  CHAT_CHANGES_WRITTEN,
  LIFE_CODE_DIR,
  MESSAGE_TRANSLATIONS_WRITTEN,
} from "../../core/paths";
import { settings } from "../../core/settings";
import type { Truth } from "../../memory/identity/read-truth";
import type { RecentVoice } from "../../memory/intake/arrival-intake";
import {
  nameVoicesOnArrival,
  readRecentVoice,
} from "../../memory/intake/arrival-intake";
import { pickIconsOnArrival } from "../../memory/ledger/pick-icons";
import { askItemsOf, ICON_PICKS } from "../../memory/ledger/read-ledger";
import { findRef, readsOnce } from "../../memory/lookups/find-refs";
import { convertInstructionsAtStart } from "../../memory/matters/convert-instructions-v2";
import { recordShownWithoutAgents } from "../../memory/matters/matter-delivery";
import { isOpenMatter } from "../../memory/matters/matter-events";
import {
  matterBookStampOf,
  readMatterBook,
} from "../../memory/matters/matters";
import { withdrawDraftsAnsweredInChat } from "../../memory/needs-owner/answer-owner-request";
import {
  shownClipsForQueueOf,
  shownClipsOf,
} from "../../memory/needs-owner/matter-list";
import { runMatterArrival } from "../../memory/observer/matter-sweep";
import { backfillOpenAskVisuals } from "../../memory/owner-requests/requests-for-owner";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import type { readPeople } from "../../memory/people/read-people";
import {
  arrivalsGate,
  headroomEveryFiveMinutes,
} from "../../memory/runs/schedule";
import { isLocked } from "../../memory/store/memory-lock";
import { dayNow } from "../../memory/time/zone-store";
import type { gather } from "../../memory/units/gather";
import { describeFilesOnArrival } from "../../memory/units/message-files";
import { listening } from "../../memory/units/sources";
import { installCodex } from "../../models/runtime-auth";
import type { SourceEvent } from "../../records/source";
import { MESSAGES_ARRIVED } from "../../sources/archive/archived";
import type { StoredPress } from "../../voice-server/voice-server-feed";
import { poll, unhandledPresses } from "../../voice-server/voice-server-feed";
import { openStore } from "../../voice-server/voice-store";
import { supervisedJob } from "../health/job-status";
import type { WatcherHealth } from "../health/watcher-health";
import { WATCHER_HEALTH, readWatcherHealth } from "../health/watcher-health";
import { writeMatterBriefingsNow } from "../matters/matter-briefing-inputs";
import {
  hostObserverReaders,
  meaningFilterMatcherOf,
} from "../matters/observer-readers";
import { writePersonNowPages } from "../matters/person-now-inputs";
import { writePersonPortraits } from "../matters/person-portrait-inputs";
import { readOpenRequests } from "../open-requests/open-requests";
import {
  OWNER_REQUESTS_TRIGGER,
  pushNewRequestsIfChanged,
} from "../owner-requests/owner-request-push";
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
import {
  earliest,
  publishToday,
  syncVoiceIndex,
  voiceSyncWait,
} from "./watch-index";
import { appointmentsEvery, receivedMessages, WATCH_JOBS } from "./watch-jobs";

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

/** How often today's units from every source but the voice server are built (`gather`) without news: a message archived (`MESSAGES_ARRIVED`) builds them sooner. */
const TODAY_EVERY = 5 * MIN;
/** A burst of messages archived builds today's units once. */
const TODAY_SETTLE_MS = 5000;
/** How soon a new request line runs the card push: its appends come in bursts. */
const OWNER_REQUESTS_SETTLE_MS = 50;
/**
 * How often the draft cards he answered in their chat himself are looked for without news (iMessage and Apple Mail,
 * never archived, have only this): a message archived (`MESSAGES_ARRIVED`) looks at once. The card push's trigger then
 * takes them off his phone. ponytail: each look reads each channel holding an open draft card from its earliest card's
 * asking, as far back as its deadline allows; a cursor per channel if a busy one ever costs.
 */
const WITHDRAW_EVERY = 30_000;
/** A message archived looks for his answers after this: a burst, once. */
const WITHDRAW_SETTLE_MS = 1000;
const withdrawJob = supervisedJob({
  every: WITHDRAW_EVERY,
  name: "watch.withdraw",
  run: () => withdrawDraftsAnsweredInChat(),
});
const todayJob = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.today",
  run: () => syncToday(),
});
/**
 * What a message the archive copied (`MESSAGES_ARRIVED`) starts, each on its own trigger (runs never overlap) with its
 * old timer the fallback: draft cards he answered in the chat itself withdrawn, today's units built. Their stops.
 */
export const watchMessagesArrived = () => [
  onFileChange({
    debounceMs: WITHDRAW_SETTLE_MS,
    fallbackMs: WITHDRAW_EVERY,
    job: withdrawJob.name,
    ...fileAt(MESSAGES_ARRIVED),
    run: async () => {
      await withdrawJob.run();
    },
  }),
  onFileChange({
    debounceMs: TODAY_SETTLE_MS,
    fallbackMs: TODAY_EVERY,
    job: todayJob.name,
    ...fileAt(MESSAGES_ARRIVED),
    run: async () => {
      await todayJob.run();
    },
  }),
];

const translationsJob = supervisedJob({
  every: MIN,
  name: "watch.message-translations",
  persistRuns: false,
  run: () => receivedMessages.look(),
});
/** How long a burst of messages settles before it is translated, one call for all of it. */
const TRANSLATE_SETTLE_MS = SECOND;
/**
 * What others wrote put in his language (`message-translator.ts`): once `chat-sync` told a chat moved, a page he opened
 * asked for more, or a minute passed. Its calls run on their own. Its stops.
 */
const watchReceivedMessages = () =>
  foldersOf([CHAT_CHANGES_WRITTEN, MESSAGE_TRANSLATIONS_WRITTEN]).map((f) =>
    onFileChange({
      debounceMs: TRANSLATE_SETTLE_MS,
      fallbackMs: MIN,
      job: translationsJob.name,
      ...f,
      run: async () => {
        await translationsJob.run();
      },
    })
  );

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
      ? readRecentVoice(dayNow(), truth).catch((error: unknown): undefined => {
          log("run.error", { ...errorOf(error), step: "watch.arrivals.voice" });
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

const headroom = headroomEveryFiveMinutes();
const mayScreenArrivals = arrivalsGate(headroom);
/** Drawing visuals can wait: none starts while memory's subscription is over its reserve. */
const unlessOverReserve = async (draw: () => Promise<unknown>) => {
  if ((await headroom()) !== "over") {
    await draw();
  }
};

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
      {
        matchesFilter: meaningFilterMatcherOf(people),
        mayStart: mayScreenArrivals,
        meaningWaits: readOpenMeaningWaitsNow(people),
        readers: hostObserverReaders(),
      }
    );
    if (!isOn("agentService")) {
      recordShownWithoutAgents();
    }
    matterBriefings.start();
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
    return await (v &&
      nameVoicesOnArrival(v, people, examined, {
        shownClipsForQueue: shownClipsForQueueOf,
        shownClipsOf,
      }));
  },
}).start;
const requestsPush = supervisedJob({
  every: MIN,
  name: "watch.requests_for_owner",
  run: pushNewRequestsIfChanged,
});

/** Draws each open card with no visual yet; a card already drawn or judged plain costs no call. */
const cardVisuals = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.card-visuals",
  run: () =>
    unlessOverReserve(() =>
      backfillOpenAskVisuals(() => {
        const reads = readsOnce();
        return (ref) => findRef(ref, reads);
      })
    ),
});

/** Writes what each open matter's page opens with, once its words or requests changed; an unchanged one costs no call. */
const matterBriefings = supervisedJob({
  every: TODAY_EVERY,
  isOn: () => !isMeasuredCopy(),
  name: "watch.matter-briefing",
  run: () => unlessOverReserve(writeMatterBriefingsNow),
});

/** Writes the top of each person's page whose texts changed; an unchanged one costs no call. */
const personNow = supervisedJob({
  every: TODAY_EVERY,
  isOn: () => !isMeasuredCopy(),
  name: "watch.person-now",
  run: () => unlessOverReserve(writePersonNowPages),
});

/** Draws each person's portrait whose months, story or persona changed; its own engine's reserve is read by the pass. */
const personPortraits = supervisedJob({
  every: TODAY_EVERY,
  isOn: () => !isMeasuredCopy(),
  name: "watch.person-portrait",
  run: () => writePersonPortraits(),
});

const startIconPicks = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.icons",
  run: async (people: Awaited<ReturnType<typeof readPeople>>) =>
    await pickIconsOnArrival(askItemsOf(await readOpenRequests()), {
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
  personNow.start();
  personPortraits.start();
  const timers = [
    ...WATCH_JOBS.map((job) =>
      setInterval(() => {
        void job.run();
      }, job.every)
    ),
    setInterval(personNow.start, personNow.every),
    setInterval(personPortraits.start, personPortraits.every),
  ];
  // Never sleep is matched at once: an update's restart must not leave a lid-closed Mac a minute to fall asleep.
  void WATCH_JOBS.find((job) => job.name === "watch.never-sleep")?.run();
  const stops = [
    // A new request pushes at once, and so does his correction that settles a card (a guessed person named): its removal
    // reaches his phone at once. The minute look also opens a card waiting past `CONTEST_WAIT`, which writes no line.
    onFileChange({
      debounceMs: OWNER_REQUESTS_SETTLE_MS,
      ...OWNER_REQUESTS_TRIGGER,
      fallbackMs: MIN,
      job: requestsPush.name,
      run: async () => {
        await requestsPush.run();
      },
    }),
    // Drawn as the card is written (and at start), so it is there when he opens it.
    ...(isMeasuredCopy()
      ? []
      : [
          onFileChange({
            debounceMs: OWNER_REQUESTS_SETTLE_MS,
            fallbackMs: TODAY_EVERY,
            job: cardVisuals.name,
            ...fileAt(OWNER_REQUESTS),
            run: async () => {
              await cardVisuals.run();
            },
          }),
          // A matter's sentence may count a request he just answered: it is written again at once.
          onFileChange({
            debounceMs: OWNER_REQUESTS_SETTLE_MS,
            fallbackMs: TODAY_EVERY,
            job: matterBriefings.name,
            ...fileAt(OWNER_REQUESTS),
            // One already running (an arrival's) read the requests before this change: it runs again after it.
            run: async () =>
              (await matterBriefings.run())
                ? undefined
                : { againInMs: MIN / 6 },
          }),
        ]),
    stopTodoListRead,
    ...watchMessagesArrived(),
    ...watchReceivedMessages(),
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
