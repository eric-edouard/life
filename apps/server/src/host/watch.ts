import { clock, DAY, HOUR, MIN } from "../core/clock";
import { fileAt, onFileChange } from "../core/file-trigger";
import { appendJsonl } from "../core/files";
import { hold } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { isOn } from "../core/outputs";
import { LIFE_CODE_DIR } from "../core/paths";
import { isOwnLife } from "../core/platform";
import { readRunning, untilNewCode } from "../core/proc";
import { rotateProcessLogs } from "../core/service";
import { readSettings, setSettings, settings } from "../core/settings";
import { withdrawDraftsAnsweredInChat } from "../memory/answered-himself";
import { type RecentVoice, readRecentVoice } from "../memory/arrival-intake";
import { runAttentionArrival } from "../memory/attention-arrival";
import { markOfferedForInbox } from "../memory/attention-store";
import { DECISIONS } from "../memory/decision-lines";
import { recordSignIns } from "../memory/fix-checks";
import { gather } from "../memory/gather";
import {
  readSearchedTexts,
  readStaleness,
  reindex,
  reindexUnits,
} from "../memory/index-writer";
import { pickIconsOnArrival } from "../memory/matter-icons";
import { LEDGER, readLedger } from "../memory/memory-files";
import { isLocked, locked, lockedSince } from "../memory/memory-lock";
import { describeFilesOnArrival } from "../memory/message-files";
import { writePersonPictures } from "../memory/person-pictures";
import type { Truth } from "../memory/read-truth";
import { listening, quietly, readySources } from "../memory/sources";
import { publishTodayUnits, syncVoiceUnits } from "../memory/unit-writer";
import { embedderNow, embedNew } from "../memory/vectors";
import { nameVoicesOnArrival } from "../memory/voice-naming-on-arrival";
import { readPeople } from "../memory/who";
import { dayNow } from "../memory/zones";
import { isOnline } from "../models/llm";
import { LedgerEntry } from "../records/ledger-entry";
import type { SourceEvent } from "../records/source";
import type { Unit } from "../records/unit";
import {
  hasAppleHealthCopy,
  hasUploadedAppleHealth,
  syncAppleHealth,
} from "../sources/apple-health";
import { signBackIn } from "../sources/remembered-sign-in";
import { lastSeen, openStore, poll, type Store } from "../sources/voice-server";
import { voiceServerMissing } from "../sources/voice-server-call";
import { backend, pull } from "../todo-list/backend";
import { syncAppointments } from "./appointments-calendar";
import { afterLinked } from "./bridges";
import { pushNewCardsIfChanged } from "./card-push";
import { describePhotos } from "./describe-photos";
import { lookForAccessDone, lookForPaymentsDone } from "./done-seen";
import { HEALTH, type Health, polling, readHealth } from "./health";
import { hear, speechIn } from "./hear";
import { inbound, lagLeftOf } from "./inbound";
import { lookForMatterWaitsLogged } from "./matter-waits";
import { lockReport, sendReport } from "./report";
import { sampleResources } from "./resource-sample";

// `bun life watch` (kept running by the app): long-polls the voice server's change feed into the store and, when a page changed
// anything, rewrites the voice units from where it touched and their index rows; the whole index when a unit went
// or a code rule dropped or took one back, or what the full rebuild reads changed (not while the nightly holds the lock). Every 5 minutes it
// builds today's units from every other source the same way (`gather`); its model calls describe today's new files
// (`describeFilesOnArrival`), read what arrived (`readArrivals`), name the voices of a conversation under way or just
// closed (`nameVoicesOnArrival`) and pick the icons of open matters with none (`pickIconsOnArrival`), never awaited by the tick. Health is in
// derived/watch/health.json (`bun life status`). An outage (the Mac offline, mostly) delays, never loses: the cursor
// is gap-free and speech up to a week old is still heard, so nothing alerts on it (decided 20 Oct).
// It also hears "hey Life": once a conversation's speech is complete (`speechIn`, `SPEECH_WAIT_MS`), `hear` records its asks
// (a wake with no speaker waits for one, up to `NAMING_MS`). `tick` reads his to-do list when its store changes (hourly besides; each
// minute for a backend with no files here): the voice server down never stops it (1 Nov: 20 h without one). Every 30 minutes his calendar follows the appointments. Every 10 minutes, on another, what search ranks by meaning is embedded, and on a third the photos with no description are described.

let ticking = false;
/** Whether his to-do list is read each minute: a backend with no files on this computer to stat (settings are read once a process). */
let isTodoReadEachMinute = true;
let syncingMeasurements = false;
/** One copy sync at a time; a failed page waits for the next minute. Auto-enables `apple-health` once when the phone uploads its first measurements and no local copy exists yet (so turning it off later is respected). */
export async function syncMeasurements(
  deps: {
    hasCopy?: () => boolean;
    hasUploaded?: () => Promise<boolean>;
    isEnabled?: () => boolean;
    sync?: () => Promise<void>;
    voiceMissing?: () => boolean;
  } = {}
) {
  if (syncingMeasurements) {
    return;
  }
  const hasPhysical =
    deps.isEnabled?.() ?? readySources().some((s) => s.kind === "physical");
  const hasCopy = deps.hasCopy ?? hasAppleHealthCopy;
  const voiceMissing = deps.voiceMissing ?? voiceServerMissing;
  const hasUploaded = deps.hasUploaded ?? hasUploadedAppleHealth;
  const sync = deps.sync ?? syncAppleHealth;
  if (!hasPhysical) {
    if (hasCopy() || voiceMissing()) {
      return;
    }
    syncingMeasurements = true;
    try {
      let uploaded = false;
      try {
        uploaded = await hasUploaded();
      } catch {
        // Voice server may not be running yet while Apple Health is still off; stay quiet until reachable.
        return;
      }
      if (!uploaded) {
        return;
      }
      const before = readSettings();
      if (!before.sources.includes("apple-health")) {
        setSettings({ sources: [...before.sources, "apple-health"] });
      }
      await sync();
    } finally {
      syncingMeasurements = false;
    }
    return;
  }
  syncingMeasurements = true;
  try {
    await sync();
  } finally {
    syncingMeasurements = false;
  }
}
/**
 * One at a time, beside the loop (reading his lists takes about 10 s): his changes in his to-do list
 * (apps/server/src/todo-list) recorded as state. `at` is taken before the read: what Life writes during it falls in the
 * lag window, and the pass says when to come back for it (ms), so the trigger reads it then.
 */
async function tick(byFallback = false) {
  if (ticking || !isOn("todoList")) {
    return;
  }
  ticking = true;
  try {
    const at = clock().toISOString();
    const read = performance.now();
    const s = await pull();
    const ms = Math.round(performance.now() - read);
    const ledger = readLedger();
    const lines = inbound(s, ledger, at);
    log("sync.pull", { lines: lines.length, ms });
    if (byFallback && lines.some((l) => l.kind !== "import")) {
      // His change, read by the hourly run: the store's stat never showed it (an import is Life catching up, not his).
      log("trigger.missed", { job: "todo.pull" });
    }
    if (lines.length > 0) {
      appendJsonl(LEDGER, LedgerEntry, lines);
    }
    const left = lagLeftOf(s.prefix, ledger, at);
    return left === undefined ? undefined : { againInMs: left + 1000 };
  } finally {
    ticking = false;
  }
}

/** How long a burst of writes to his to-do list's store settles before it is read. */
const TODO_SETTLE_MS = 3000;
/** How often his to-do list's store is stat'ed (Reminders holds it open: no watch sees its writes). */
const TODO_STAT_MS = 5000;

let embedding = false;
/** How often the texts search ranks by meaning are embedded: what is new waits at most this for search by meaning. */
const EMBED_EVERY = 10 * MIN;
/** On its own timer, one at a time, beside the loop: the texts search ranks by meaning with no vector yet (`embedNew`). */
async function embedSearched() {
  const embedder = embedderNow();
  if (embedding || !embedder) {
    return;
  }
  embedding = true;
  try {
    await embedNew(embedder, readSearchedTexts);
  } finally {
    embedding = false;
  }
}

let describing = false;
/** How often photos with no description are looked for: a pass takes about 8 minutes, so a new photo waits about this long. */
const DESCRIBE_EVERY = 10 * MIN;
/** On its own timer, one pass at a time, beside the loop and apart from the memory lock: the model runs for minutes (`describePhotos`). */
async function describeNew() {
  const from = settings().describePhotos?.from;
  if (describing || !from || !readySources().some((s) => s.kind === "photos")) {
    return;
  }
  describing = true;
  try {
    await describePhotos(from);
  } finally {
    describing = false;
  }
}

const WAIT_S = 60;
const RETRY_MS = 30_000;
/**
 * How long after his last turn arrived a conversation is heard (`speechIn`): complete speech once the voice server's rows for
 * it have settled (its speaker, mostly within 3 s), open speech once the next recording is usually in. A wake with no
 * speaker yet waits longer, in `hear` (`NAMING_MS`).
 * ponytail: a recording later than that ends the ask before it (`spansIn` starts at a wake); joining it to the open
 * ask would need a ledger line that extends an ask.
 */
const SPEECH_WAIT_MS = { complete: 5000, open: MIN };
/** A replay of the store (after a restart or an outage) never acts on speech older than a week. */
const RECENT_MS = 7 * DAY;
/**
 * How far before the newest turn a restarted watcher hears again: past any wait (2 min at most, 10–21 Oct), hold or
 * retry. ponytail: a hearing pending longer (five failed fetches while other turns arrive) is lost on a restart; mark
 * heard turns in the store if that ever happens.
 */
const REPLAY_S = 600;

/** The health after one poll. */
export function afterPoll(
  prev: Health | null,
  at: Date,
  result: { cursor: string } | { error: string },
  started = at
): Health {
  const ok = "cursor" in result;
  const lastOkAt = ok ? at.toISOString() : (prev?.lastOkAt ?? null);
  const quietMs = at.getTime() - new Date(lastOkAt ?? started).getTime();
  return {
    consecutiveErrors: ok ? 0 : (prev?.consecutiveErrors ?? 0) + 1,
    cursor: ok ? result.cursor : (prev?.cursor ?? "0"),
    lagSec: Math.round(quietMs / 1000),
    lastError: ok ? null : result.error,
    lastOkAt,
    lastPollAt: at.toISOString(),
  };
}

/** Conversations to hear (new turns of his or unattributed ones, at start every recent one): `at` is when the last such turn arrived, `from` the earliest not yet heard, `tries` its failed hearings. */
export type Pending = Map<string, { at: number; from: string; tries: number }>;
/** A hearing whose words could not be fetched is tried again this many times, then logged lost. */
const TRIES = 5;

/** Folds turns into `pending`, each conversation due after its last one arrived (`dueAt`); speech older than a week is left out, and logged. */
function fold(
  pending: Pending,
  turns: { at: string; conversation: string }[],
  now: number,
  tries = 0
) {
  const recent = turns.filter((t) => now - Date.parse(t.at) < RECENT_MS);
  if (recent.length < turns.length) {
    console.log(
      `${new Date(now).toISOString()} not heard: ${turns.length - recent.length} turns older than a week`
    );
  }
  for (const t of recent) {
    const p = pending.get(t.conversation);
    pending.set(t.conversation, {
      at: now,
      from: p && p.from < t.at ? p.from : t.at,
      tries: Math.max(p?.tries ?? 0, tries),
    });
  }
}

/** Where a conversation's speech stands (`speechIn`). */
type Speech = (
  conversation: string,
  from: string
) => keyof typeof SPEECH_WAIT_MS;

/** When a pending conversation is due: `SPEECH_WAIT_MS` after its last turn arrived, by where its speech stands. */
const dueAt = (
  [conversation, p]: [string, { at: number; from: string }],
  speech: Speech
) => p.at + SPEECH_WAIT_MS[speech(conversation, p.from)];

/**
 * Folds the turns of one poll into `pending` and takes out the conversations due (`dueAt`, measured on arrival, not on
 * speech time), ready for `hear`.
 */
export function hearings(
  pending: Pending,
  turns: { at: string; conversation: string }[],
  now: number,
  speech: Speech
) {
  fold(pending, turns, now);
  const due = [...pending].filter((e) => dueAt(e, speech) <= now);
  for (const [conversation] of due) {
    pending.delete(conversation);
  }
  return due.map(([conversation, { from, tries }]) => ({
    conversation,
    from,
    tries,
  }));
}

/** Seconds the next poll may hold: until the first pending conversation could be due, a minute at most. */
export const holdFor = (pending: Pending, now: number, speech: Speech) =>
  Math.min(
    WAIT_S,
    ...[...pending].map((e) =>
      Math.max(1, Math.ceil((dueAt(e, speech) - now) / 1000))
    )
  );

/**
 * What a watcher starts with: `pending` lives in memory, so the turns first seen in the `REPLAY_S` before the newest
 * are heard again (`hear` finds the asks; `ask` records each once, so a second hearing is harmless).
 */
export function resumed(store: Store, now: number) {
  const pending: Pending = new Map();
  fold(pending, lastSeen(store, REPLAY_S), now);
  return pending;
}

/** The earlier of two instants the units are owed from. */
const earliest = (a: Date | null, b: Date | null) =>
  a && b && b < a ? b : (a ?? b);

/**
 * Pays what is owed holding the lock: the voice units from `from` on (null: none) and the index (`reindexFor`),
 * with what the index's staleness adds (`readStaleness`: a correction is searchable within the minute; a `truth/` edit
 * builds every voice unit again); returns the instant still owed (all of it when another run held the lock).
 */
async function settle(
  store: Store,
  cursor: string,
  from: Date | null
): Promise<Date | null> {
  const stale = readStaleness();
  isIndexOwed ||= stale !== null;
  const due = stale === "truth" ? new Date(0) : from;
  if (!(due || isIndexOwed)) {
    return null;
  }
  const done = await locked(async () => {
    const built = due ? await syncVoiceUnits(store, due) : null;
    await reindexFor(built);
    return { built };
  });
  if (done?.built) {
    const n = done.built;
    console.log(
      `${clock().toISOString()} cursor ${cursor}: ${n.added} built, ${n.changed} updated, ${n.removed} removed`
    );
  }
  return done ? null : due;
}

/**
 * Whether the whole index is owed: at start (the last run may have stopped between units and index), when what it
 * reads went stale (`readStaleness`), and while it follows units a sync wrote (they no longer differ, so an update that
 * threw is redone whole by whichever sync runs next); cleared once it is built.
 */
let isIndexOwed = true;
/**
 * The index after a sync (under the lock): whole when owed (`isIndexOwed`) or when a unit went or a code rule dropped
 * or took one back, else only the units written (`reindexUnits`).
 */
async function reindexFor(
  built: { hasGoneOrBack: boolean; written: Unit[] } | null
) {
  const isWhole = isIndexOwed || !!built?.hasGoneOrBack;
  isIndexOwed ||= !!(built?.written.length || built?.hasGoneOrBack);
  if (isWhole) {
    await reindex();
  } else if (built?.written.length) {
    await reindexUnits(built.written);
  }
  isIndexOwed = false;
}

let syncing = false;
/** How often today's units from every source but the voice server are built (`gather`), the first a tick after start: search finds a message by its words within this. */
const TODAY_EVERY = 5 * MIN;
/** How soon a new decision line runs the card push: its appends come in bursts. */
const DECISIONS_SETTLE_MS = 200;
/** How soon a draft card he answered in its chat himself is withdrawn: as fast as the desk sees messages. */
const WITHDRAW_EVERY = 30_000;

/**
 * Withdraws the draft cards he answered in their chat himself (`withdrawDraftsAnsweredInChat`); the card push's trigger then
 * takes them off his phone. ponytail: reads each channel holding an open draft card from its earliest card's asking,
 * every 30 s, 14 days at most (a card's deadline); a cursor per channel if a busy one ever costs.
 */
function withdrawAnsweredEvery() {
  try {
    withdrawDraftsAnsweredInChat();
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "watch.withdraw" });
  }
}
/**
 * Today's units as the watcher keeps them: gathered from today's chats and mail, published and reindexed under memory's
 * lock. Its evidence and people, for the readers on arrival (and the replay's desk, `desk/replay-desk.ts`).
 */
export async function publishToday() {
  const day = dayNow();
  const people = await readPeople();
  const evidence = await gather({ from: day, to: day }, people, {
    files: false,
    log: quietly,
    voice: false,
  });
  // Without the voice loop (`listen` → `settle`), corrections, deletions and `truth/` edits still reindex here.
  isIndexOwed ||= !listening() && readStaleness() !== null;
  await locked(async () => reindexFor(await publishTodayUnits(evidence)));
  return { evidence, people };
}

/**
 * On its own timer, one at a time: today's units read outside the lock, written (passages prepared) and indexed under it,
 * then the files that arrived described un-awaited (`startFileDescriptions`): the next tick shows them. When a run holds
 * the lock this turn is skipped; the other way round, a night that finds the lock held waits for the next tick.
 */
async function syncToday() {
  // While a run holds the lock its reads would be thrown away.
  if (syncing || isLocked()) {
    return;
  }
  syncing = true;
  try {
    const { evidence, people } = await publishToday();
    startFileDescriptions(evidence.fileEvents);
    const voice = voiceOnce(people.truth);
    startArrivalReader(evidence, people, voice);
    startVoiceNaming(people, voice);
    startIconPicks(people);
  } finally {
    syncing = false;
  }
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

let describingFiles = false;
/**
 * Starts the pass that describes today's new files, un-awaited (a call may take minutes): one at a time, so the day's
 * limit is exact and no file goes to two calls. A failure is logged and stops nothing; the night takes what it left.
 */
export function startFileDescriptions(events: SourceEvent[]) {
  if (describingFiles) {
    return;
  }
  describingFiles = true;
  describeFilesOnArrival(events)
    .catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "watch.files" })
    )
    .finally(() => {
      describingFiles = false;
    });
}

let readingArrivals = false;
/**
 * Starts the arrival reader on today's units, un-awaited (Apple's calls take seconds each): one pass at a time. A
 * failure is logged and stops nothing; the night reads every unit as it does today.
 */
function startArrivalReader(
  evidence: Awaited<ReturnType<typeof gather>>,
  people: Awaited<ReturnType<typeof readPeople>>,
  voice: () => Promise<RecentVoice | undefined>
) {
  if (readingArrivals) {
    return;
  }
  readingArrivals = true;
  voice()
    .then((v) => runAttentionArrival({ ...evidence, voice: v }, people))
    .then((res) => {
      if (!settings().desk) {
        markOfferedForInbox();
      }
      // An appointment read made: his calendar now, not at the next half hour.
      return res.appointmentReads > 0 && appointmentsEvery();
    })
    .catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "watch.arrivals" })
    )
    .finally(() => {
      readingArrivals = false;
    });
}

let naming = false;
/** The closed conversations the day's voice naming already read, this process (`nameVoicesOnArrival`). */
const examined = new Set<string>();
/**
 * Starts the day's voice naming (`nameVoicesOnArrival`) on the pass's voice read, un-awaited, one pass at a time, behind his
 * `voiceNaming` setting like the night's. A failure is logged and stops nothing; the night reads what it missed.
 */
function startVoiceNaming(
  people: Awaited<ReturnType<typeof readPeople>>,
  voice: () => Promise<RecentVoice | undefined>
) {
  if (naming || !settings().voiceNaming) {
    return;
  }
  naming = true;
  voice()
    .then((v) => v && nameVoicesOnArrival(v, people, examined))
    .catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "watch.voice-naming" })
    )
    .finally(() => {
      naming = false;
    });
}

let pickingIcons = false;
/** Starts the day's icon picks (`pickIconsOnArrival`), un-awaited, one pass at a time. A failure is logged and stops nothing; the night picks what it missed. */
function startIconPicks(people: Awaited<ReturnType<typeof readPeople>>) {
  if (pickingIcons) {
    return;
  }
  pickingIcons = true;
  pickIconsOnArrival(people)
    .catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "watch.matter-icons" })
    )
    .finally(() => {
      pickingIcons = false;
    });
}

function todayEvery() {
  syncToday().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.today" })
  );
}

export async function watch(): Promise<number> {
  // The code it runs, read before it may wait for another install: new code meanwhile restarts it on taking over.
  const running = readRunning(LIFE_CODE_DIR);
  await hold("watch");
  const started = clock();
  // Before the first minute: a watched list is read by its trigger alone.
  const todoFiles = isOn("todoList") ? backend().watched : undefined;
  isTodoReadEachMinute = !todoFiles;
  minute();
  embedEvery();
  describeEvery();
  picturesEvery();
  appointmentsEvery();
  const timers = [
    setInterval(minute, MIN),
    setInterval(withdrawAnsweredEvery, WITHDRAW_EVERY),
    setInterval(embedEvery, EMBED_EVERY),
    setInterval(describeEvery, DESCRIBE_EVERY),
    setInterval(todayEvery, TODAY_EVERY),
    setInterval(picturesEvery, HOUR),
    setInterval(appointmentsEvery, APPOINTMENTS_EVERY),
  ];
  const stops = [
    // A new decision pushes at once; the minute look also opens a card waiting past `CONTEST_WAIT`, which writes no line.
    onFileChange({
      debounceMs: DECISIONS_SETTLE_MS,
      ...fileAt(DECISIONS),
      fallbackMs: MIN,
      job: "watch.cards",
      run: pushNewCardsIfChanged,
    }),
    // His to-do list when its store changes (a burst settles past the 2 s read-after-write lag), hourly besides; a
    // failed read is tried again in a minute, as the minute's was.
    ...(todoFiles
      ? [
          onFileChange({
            ...todoFiles,
            debounceMs: TODO_SETTLE_MS,
            fallbackMs: HOUR,
            job: "todo.pull",
            run: (byFallback) =>
              tick(byFallback).catch((e: Error) => {
                log("run.error", { ...errorOf(e), step: "todo.tick" });
                return { againInMs: MIN };
              }),
            statEveryMs: TODO_STAT_MS,
          }),
        ]
      : []),
  ];
  try {
    return await (listening() ? listen(running, started) : quiet(running));
  } finally {
    for (const t of timers) {
      clearInterval(t);
    }
    for (const stop of stops) {
      stop();
    }
  }
}

async function listen(running: string, started: Date): Promise<number> {
  const store = openStore();
  const pending = resumed(store, clock().getTime());
  const speech: Speech = (conversation, from) =>
    speechIn(store, conversation, from);
  let health = readHealth();
  // At start, every unit follows the store (and the index is owed whole: `isIndexOwed`).
  let owed: Date | null = new Date(0);
  // The first poll answers at once, so health and units are fresh at start; later ones hold for news.
  let more = true;
  // A commit changed apps/server/src/ or prompts/, or his sources changed: exit, the app starts it again (old code lost a request on 15 Oct by reading a renamed prompt).
  while (readRunning(LIFE_CODE_DIR) === running) {
    let result: { cursor: string } | { error: string };
    let failure: ReturnType<typeof errorOf> | undefined;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the poll loop is sequential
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
          (e: Error) => {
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
        owed = await settle(store, page.cursor, owed);
      }
      result = { cursor: page.cursor };
    } catch (e) {
      // What the status reads show: a model's error by its type, Life's own by its first line (`errorOf`).
      failure = errorOf(e);
      result = { error: failure.error };
      console.error(clock().toISOString(), (e as Error).message);
    }
    health = afterPoll(health, clock(), result, started);
    if ("error" in result && health.consecutiveErrors === 1) {
      log("run.error", { ...failure, step: "watch" });
    }
    await Bun.write(HEALTH, `${JSON.stringify(health, null, 2)}\n`);
    if ("error" in result) {
      await Bun.sleep(RETRY_MS);
    }
  }
  console.log(`${clock().toISOString()} new code or sources: restarting`);
  return 0;
}

/** No voice source: nothing to hear or fold; the to-do minute runs on its timer until new code. */
async function quiet(running: string) {
  console.log(
    `${clock().toISOString()} watcher: no voice source, not listening`
  );
  await untilNewCode(running, LIFE_CODE_DIR);
  return 0;
}

function minute() {
  syncMeasurements().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.apple-health" })
  );
  if (isTodoReadEachMinute) {
    tick().catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "todo.tick" })
    );
  }
  mailStuckLock().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.lock" })
  );
  lookForPaymentsDone().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.done-seen" })
  );
  lookForAccessDone().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.access-seen" })
  );
  lookForMatterWaitsLogged();
  // The one process that signs a network back in with its remembered form (LINE): its PIN goes on the fix ask.
  signBackIn(afterLinked).catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.sign-back-in" })
  );
  // The one process that reads who must sign in to a bridge: every process's fix asks read what it stores.
  recordSignIns().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.sign-ins" })
  );
  if (isOwnLife()) {
    rotateProcessLogs();
    sampleResources().catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "watch.resources" })
    );
  }
}

const STUCK_MS = 3 * HOUR;
/** A run holding the lock over 3 hours, mailed from here: a hung night blocks every tick that could tell. Online only. */
export async function mailStuckLock() {
  const held = lockedSince();
  if (
    held &&
    clock().getTime() - held.getTime() > STUCK_MS &&
    (await isOnline())
  ) {
    await sendReport(
      `lock/${held.toISOString()}`,
      lockReport(held.toISOString())
    );
  }
}

let keepingPictures = false;
/** Each hour, one at a time, off the night's path: the person pictures (`memory/person-pictures.ts`). */
function picturesEvery() {
  if (keepingPictures) {
    return;
  }
  keepingPictures = true;
  writePersonPictures()
    .catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "watch.pictures" })
    )
    .finally(() => {
      keepingPictures = false;
    });
}

/** How often his calendar is brought in line with the appointments (the only sync of them, `appointments-calendar.ts`). */
const APPOINTMENTS_EVERY = 30 * MIN;
function appointmentsEvery() {
  syncAppointments().catch((e: Error) =>
    log("run.error", { error: e.message, step: "watch.appointments" })
  );
}

function embedEvery() {
  embedSearched().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.embed" })
  );
}

function describeEvery() {
  describeNew().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.describe" })
  );
}

/** `status`: what the watcher says about itself. Non-zero when it is not polling. */
export function status(): number {
  if (!listening()) {
    console.log("watcher: no voice source, not listening");
    return 0;
  }
  const h = readHealth();
  if (!h) {
    console.log("watcher: never ran (no derived/watch/health.json)");
    return 1;
  }
  const ago = (iso: string | null) =>
    iso
      ? `${Math.round((clock().getTime() - new Date(iso).getTime()) / 1000)}s ago`
      : "never";
  const healthy = polling(h);
  console.log(
    [
      `watcher: ${healthy ? "ok" : "NOT POLLING"}`,
      `last poll ${ago(h.lastPollAt)}, last ok ${ago(h.lastOkAt)}`,
      `cursor ${h.cursor}, lag ${h.lagSec}s, consecutive errors ${h.consecutiveErrors}`,
      ...(h.lastError ? [`last error: ${h.lastError}`] : []),
    ].join("\n")
  );
  return healthy ? 0 : 1;
}
