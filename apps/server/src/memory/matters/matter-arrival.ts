import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isOnline } from "../../models/llm";
import type { MatterNow } from "../../records/matter-event";
import { ARRIVAL_APPOINTMENT_READ } from "../../records/read-reply";
import { eventKey } from "../../records/source";
import type { VoiceTurn } from "../../sources/voice-server/voice-turns";
import { checkedAppointmentReply } from "../arrival-appointments";
import { arrivalsDue } from "../arrival-gate";
import {
  ownerNamesOf,
  type RecentVoice,
  readableVoiceOf,
} from "../arrival-intake";
import { sourceRefOf } from "../deletions";
import type { Evidence } from "../gather";
import { matterRulesNow } from "../instructions";
import { deletionsNow, MATTER_LOG, READ_REPLIES } from "../memory-files";
import { filesDueOnArrival, readFiles } from "../message-files";
import type { SourceLine } from "../quote-check";
import { type Asked, makeReplies } from "../read-replies";
import { OWNER, type Truth } from "../read-truth";
import { begin, readsOf } from "../run";
import { chatLines, turnLines } from "../unit-words";
import type { Built, Resolve } from "../units";
import { messageLine } from "../words";
import { dayNow, localDate, time, zoneNow } from "../zones";
import { openIndexOf, openIndexOfMatters } from "./matter-candidates";
import {
  type FilterAsk,
  filterMatterBatch,
  type MatterBatchItem,
  relevantMattersOf,
} from "./matter-filter";
import { type ObserverAsk, observeMatter } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { appendMatters, readMattersNow } from "./matter-store";

// Real-time arrival entry point for `host/watch.ts`: collects quiet-window-ready chat, mail,
// and closed-voice items into `MatterBatchItem[]`, cuts them into bounded chunks, runs Stage 1
// (`filterMatterBatch`) -> Stage 2 (`observeMatter`) on each with only the matters it touches
// (`relevantMattersOf`), persists validated versions via the matter log's writer (`appendMatters`)
// (never holding `memory-lock.ts`), and preserves real-time `arrival_appointment` calendar sync.

const SEEN_RETENTION_MS = 32 * DAY;
const DEFAULT_SEEN_PATH = join(LIFE_STATE_DIR, "watch", "matter-seen.json");

/** Items one call reads, and their words' total (Nod reads at most 96,000 characters per check; the matters share it). */
export const MAX_CHUNK_ITEMS = 40;
export const MAX_CHUNK_CHARS = 48_000;
/** Chunks one watcher tick runs; the rest stay unseen for the next tick. */
export const MAX_CHUNKS_PER_TICK = 4;
/** Times a chunk whose every change was rejected runs again before its items count as seen. */
export const MAX_REJECTED_TRIES = 3;

/** Seen source refs: `<when seen> <rules print>` (an entry from before 3 Dec 2026 holds the time alone). */
type SeenMap = Record<string, string>;

/** A print of his attention rules in force: an item seen under other rules is screened again (Nod's `screen_policy`). */
export const rulesPrintOf = (rules: ReturnType<typeof matterRulesNow>) =>
  digest(
    "sha256",
    JSON.stringify(rules.map((r) => [r.id, r.until ?? null])),
    16
  );

// ponytail: in-process count, lost when the watcher restarts (at most MAX_REJECTED_TRIES more runs then).
const rejectedTries = new Map<string, number>();
// The matters a chunk's screening wrote whole before one of its writes went stale, by `<file>\0<item sourceRef>`: its
// re-screen writes only the dropped ones. ponytail: in-process, lost on restart (the re-screen then rewrites them once).
const writtenBeforeStale = new Map<string, Set<string>>();
const staleKeyOf = (file: string, item: MatterBatchItem) =>
  `${file}\0${item.sourceRef}`;

/** Forgets what a stale pass of `chunk` wrote: on every exit that ends its re-screens (seen, screened out, given up). */
export function forgetWrittenBeforeStale(
  chunk: readonly MatterBatchItem[],
  file: string
) {
  for (const item of chunk) {
    writtenBeforeStale.delete(staleKeyOf(file, item));
  }
}

/**
 * The seen file within retention: `kept`, whatever rules each entry was seen under (an appointment read's keys stand
 * across a rules change: his attention rules don't change what a chat says about his calendar), and `seen`, those seen
 * under the rules in force (`print`): an item outside it is screened again.
 */
function readSeen(
  path: string,
  now: Date,
  print: string
): { kept: SeenMap; seen: SeenMap } {
  const kept: SeenMap = {};
  const seen: SeenMap = {};
  if (!existsSync(path)) {
    return { kept, seen };
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { kept, seen };
    }
    const cutoff = now.getTime() - SEEN_RETENTION_MS;
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v !== "string") {
        continue;
      }
      const [stamp = "", seenUnder] = v.split(" ");
      if (Date.parse(stamp) < cutoff) {
        continue;
      }
      kept[k] = v;
      if (seenUnder === undefined || seenUnder === print) {
        seen[k] = v;
      }
    }
  } catch {
    // An unreadable file: nothing seen.
  }
  return { kept, seen };
}

interface AppointmentCandidate {
  at: string;
  firstAt: string;
  /** Its items' `sourceRef`s: its appointment read runs once they are all seen. */
  itemRefs: string[];
  keys: string[];
  lines: string[];
  source: Built["unit"]["source"];
  unitId: string;
}

/** One line of a unit as the stages read it: its source ref (a chat or mail line's by default; a voice turn's given), its words with time and speaker, the people. */
export function chatItemOf(
  b: Built,
  l: { at: string; ref: string; speaker: string; text: string },
  people: { nameOf: (ref: string) => string; refOf: (ref: string) => string },
  sourceRef = sourceRefOf(b.unit.source, l.ref) ||
    eventKey({ id: l.ref, source: b.unit.source })
): MatterBatchItem {
  const { source } = b.unit;
  return {
    at: l.at,
    channel: source,
    chat: b.unit.key,
    people: [
      ...new Set(
        [l.speaker, ...b.unit.people]
          .map((p) => people.refOf(p))
          .filter((p) => p !== OWNER)
      ),
    ],
    sourceRef,
    text: messageLine(time(l.at), people.nameOf(l.speaker), l.text),
    unitId: b.unit.id,
  };
}

function collectChatItems(
  evidence: Pick<Evidence, "built" | "fileEvents"> &
    Partial<Pick<Evidence, "fileLines">>,
  people: {
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    resolve: Resolve;
    truth?: Truth;
  },
  seen: SeenMap,
  now: Date,
  night: boolean
): { candidates: AppointmentCandidate[]; items: MatterBatchItem[] } {
  // By day a message waits for its file's description; at night it is read as it stands (the night describes the rest).
  const waiting = night
    ? []
    : filesDueOnArrival(
        evidence.fileEvents,
        evidence.fileLines ?? readFiles(),
        new Set()
      ).due.map(eventKey);
  const readSet = new Set([...Object.keys(seen), ...waiting]);
  const ownerNames = people.truth ? ownerNamesOf(people.truth) : [];
  const due = arrivalsDue(evidence, { ownerNames, read: readSet }, now, night);
  const items: MatterBatchItem[] = [];
  const candidates: AppointmentCandidate[] = [];

  for (const a of due) {
    if (!("due" in a)) {
      continue;
    }
    const freshKeys = new Set(
      a.fresh.map((m) => eventKey({ id: m.id, source: a.unit.unit.source }))
    );
    const lines = chatLines(a.unit, people.resolve).filter((l) =>
      freshKeys.has(eventKey({ id: l.ref, source: a.unit.unit.source }))
    );
    if (lines.length === 0) {
      continue;
    }
    const formatted: string[] = [];
    const keys: string[] = [];
    const itemRefs: string[] = [];
    for (const l of lines) {
      const item = chatItemOf(a.unit, l, people);
      formatted.push(item.text);
      keys.push(eventKey({ id: l.ref, source: a.unit.unit.source }));
      itemRefs.push(item.sourceRef);
      // A line an earlier tick screened stays out; its unit waits for the rest (`itemRefs`) before its keys are seen.
      if (!(item.sourceRef in seen)) {
        items.push(item);
      }
    }
    candidates.push({
      at: lines.at(-1)?.at ?? a.unit.unit.end,
      firstAt: lines[0]?.at ?? a.unit.unit.start,
      itemRefs,
      keys,
      lines: formatted,
      source: a.unit.unit.source,
      unitId: a.unit.unit.id,
    });
  }
  return { candidates, items };
}

async function collectVoiceItems(
  voice: RecentVoice | undefined,
  people: { nameOf: (ref: string) => string; refOf: (ref: string) => string },
  seen: SeenMap,
  day: string,
  spokenFn: (
    turns: Map<string, VoiceTurn[]>,
    conversations: string[]
  ) => Promise<ReadonlyMap<string, SourceLine[]>>
): Promise<MatterBatchItem[]> {
  if (!voice) {
    return [];
  }
  const readable = readableVoiceOf(voice, day);
  if (readable.length === 0) {
    return [];
  }
  const turns = new Map(
    readable.map((b) => [b.unit.id, voice.turns.get(b.unit.id) ?? []])
  );
  const conversations = [...new Set(readable.map((b) => b.unit.key))];
  const spoken = await spokenFn(turns, conversations);
  const items: MatterBatchItem[] = [];
  for (const b of readable) {
    for (const l of spoken.get(b.unit.id) ?? []) {
      const { ref } = l;
      if (ref in seen) {
        continue;
      }
      items.push(chatItemOf(b, l, people, ref));
    }
  }
  return items;
}

async function runAppointmentReads(
  candidates: readonly AppointmentCandidate[],
  where: string
): Promise<AppointmentReads> {
  if (candidates.length === 0 || !isOn("appointmentsCalendar")) {
    return { failed: [], stored: 0 };
  }
  const asked: Asked[] = candidates.map((c) => {
    const firstDay = localDate(c.firstAt);
    return {
      at: c.at,
      call: {
        checked: (answer) =>
          checkedAppointmentReply(answer, { firstDay, lines: c.lines }),
        firstAt: c.firstAt,
        input: {
          firstDay,
          here: zoneNow() ?? null,
          lastDay: localDate(c.at),
          lines: c.lines,
        },
        keys: c.keys,
        reads: readsOf([{ source: c.source, unit: c.unitId }]),
        starts: [0],
        unit: c.unitId,
      },
      read: ARRIVAL_APPOINTMENT_READ,
    };
  });
  const step = await begin("arrival-appointments", "fast", {
    reads: asked.length,
  });
  try {
    const written = await makeReplies(asked, step, where);
    step.end({ reads: written.stored });
    const failed = new Set(written.failed);
    return {
      failed: candidates.filter((_, i) => failed.has(asked[i] as Asked)),
      stored: written.stored,
    };
  } catch (e) {
    step.end({ error: (e as Error).message });
    throw e;
  }
}

/** What an arrival's appointment reads did: how many replies were stored, and the candidates whose read failed. */
export interface AppointmentReads {
  failed: readonly AppointmentCandidate[];
  stored: number;
}

/** The least a chunk's words get, however big the index and rules beside them grow. */
const MIN_CHUNK_CHARS = 8000;

const chunkCharsFor = (
  openIndex: readonly { id: string; matterKey: string; title: string }[],
  rules: ReturnType<typeof matterRulesNow>
) =>
  Math.max(
    MIN_CHUNK_CHARS,
    MAX_CHUNK_CHARS -
      JSON.stringify(openIndex).length -
      JSON.stringify(rules.map((r) => [r.effect, r.scope, r.text])).length
  );

/**
 * The characters a chunk's words may take: `MAX_CHUNK_CHARS` less what every call carries beside them, the open
 * matters' index (`openIndexOf`) and his rules, never under `MIN_CHUNK_CHARS`.
 */
export const chunkCharsOf = (
  all: Parameters<typeof openIndexOf>[0],
  rules: ReturnType<typeof matterRulesNow>
) => chunkCharsFor(openIndexOf(all), rules);

/** `chunkCharsOf` for indexed `MatterNow` rows (`openIndexOfMatters`). */
export const chunkCharsOfMatters = (
  all: readonly MatterNow[],
  rules: ReturnType<typeof matterRulesNow>
) => chunkCharsFor(openIndexOfMatters(all), rules);

/** Cuts `items` in order into chunks of at most `MAX_CHUNK_ITEMS` items and `chars` characters of words. */
export function chunksOf(
  items: readonly MatterBatchItem[],
  chars = MAX_CHUNK_CHARS
): MatterBatchItem[][] {
  const chunks: MatterBatchItem[][] = [];
  let chunk: MatterBatchItem[] = [];
  let used = 0;
  for (const item of items) {
    if (
      chunk.length > 0 &&
      (chunk.length >= MAX_CHUNK_ITEMS || used + item.text.length > chars)
    ) {
      chunks.push(chunk);
      chunk = [];
      used = 0;
    }
    chunk.push(item);
    used += item.text.length;
  }
  if (chunk.length > 0) {
    chunks.push(chunk);
  }
  return chunks;
}

/** Whether a chunk whose every change was rejected has had its tries: counts one more for each of its items. */
function isOutOfTries(chunk: readonly MatterBatchItem[]): boolean {
  let isOut = true;
  for (const item of chunk) {
    const tries = (rejectedTries.get(item.sourceRef) ?? 0) + 1;
    rejectedTries.set(item.sourceRef, tries);
    isOut &&= tries >= MAX_REJECTED_TRIES;
  }
  if (isOut) {
    for (const item of chunk) {
      rejectedTries.delete(item.sourceRef);
    }
  }
  return isOut;
}

export interface ArrivalMatterResult {
  applied: number;
  appointmentReads: number;
  items: number;
  reviewed: boolean;
}

/**
 * One chunk through both stages, its versions appended. Seen once screened out, once anything applied or nothing
 * was refused, or once out of tries; never after a stale write, whose re-screen writes only the matters it dropped.
 */
export async function screenChunk(
  chunk: MatterBatchItem[],
  file: string,
  refOf: (ref: string) => string,
  opts: {
    filterAsk?: FilterAsk;
    now: Date;
    observerAsk?: ObserverAsk;
    readers?: ObserverReaders;
  }
): Promise<{ applied: number; isSeen: boolean; reviewed: boolean }> {
  // Read again per chunk: the previous chunk's versions are what this one must see.
  const all = readMattersNow(deletionsNow(), refOf, file);
  const filter = await filterMatterBatch(chunk, all, {
    ask: opts.filterAsk,
    now: opts.now,
    refOf,
  });
  if (!filter.review) {
    forgetWrittenBeforeStale(chunk, file);
    return { applied: 0, isSeen: true, reviewed: false };
  }
  const res = await observeMatter(
    {
      items: chunk,
      lookup: all,
      matters: relevantMattersOf(chunk, all, opts.now),
    },
    { ask: opts.observerAsk, now: opts.now, readers: opts.readers }
  );
  const keyOf = (item: MatterBatchItem) => staleKeyOf(file, item);
  const before = new Set(
    chunk.flatMap((item) => [...(writtenBeforeStale.get(keyOf(item)) ?? [])])
  );
  const fresh = new Set(
    chunk
      .filter((item) => !writtenBeforeStale.has(keyOf(item)))
      .map((item) => item.sourceRef)
  );
  // A re-screen after a stale write rewrites only the matters it dropped, and what a newly arrived item brings.
  const toWrite = res.applied.filter(
    (r) => !before.has(r.id) || r.sources.some((s) => fresh.has(s.sourceRef))
  );
  const { stale, written } = appendMatters(toWrite, file);
  // A stale write leaves the chunk unseen: the next tick screens it again against the matter as it now stands.
  const isStale = stale.size > 0;
  const isSeen =
    !isStale &&
    (written.length > 0 ||
      toWrite.length < res.applied.length ||
      res.rejected.length === 0 ||
      isOutOfTries(chunk));
  const whole = [...new Set(written.map((r) => r.id))].filter(
    (id) => !stale.has(id)
  );
  if (isStale) {
    for (const item of chunk) {
      writtenBeforeStale.set(keyOf(item), new Set([...before, ...whole]));
    }
  } else if (isSeen) {
    forgetWrittenBeforeStale(chunk, file);
  }
  return { applied: written.length, isSeen, reviewed: true };
}

/**
 * `chunks` in order, each seeing the last one's versions. A chunk that throws stops the run, keeping what the earlier
 * chunks saw: they never run twice.
 */
export async function screenChunks(
  chunks: MatterBatchItem[][],
  screen: (chunk: MatterBatchItem[]) => ReturnType<typeof screenChunk>
) {
  let applied = 0;
  let reviewed = false;
  // ponytail: the failed chunk retries every tick, no backoff; add one if a chunk keeps throwing while online.
  try {
    for (const chunk of chunks) {
      // biome-ignore lint/performance/noAwaitInLoops: chunks run in order, each seeing the last one's versions
      const res = await screen(chunk);
      applied += res.applied;
      reviewed ||= res.reviewed;
    }
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "matter.arrival" });
  }
  return { applied, reviewed };
}

/**
 * Runs one real-time matter pass over today's gathered chat/mail/voice arrivals, at most
 * `MAX_CHUNKS_PER_TICK` chunks. A chunk's items are seen once Stage 1 (+ Stage 2 when triggered) completes, or
 * once every change it proposed was rejected `MAX_REJECTED_TRIES` times; offline or failed runs retry on the
 * next watcher tick.
 */
export async function runMatterArrival(
  evidence: Pick<Evidence, "built" | "fileEvents"> &
    Partial<Pick<Evidence, "fileLines">> & { voice?: RecentVoice },
  people: {
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    resolve: Resolve;
    truth?: Truth;
  },
  opts: {
    /** `false`: no appointment reads, and their keys stay unseen for a pass that reads them; else what reads them (`runAppointmentReads` by default). */
    appointments?:
      | false
      | ((ready: AppointmentCandidate[]) => Promise<AppointmentReads>);
    file?: string;
    filterAsk?: FilterAsk;
    /** The night's pass (`screenHeldArrivals`): the gate's hold rules off, no file waited for. */
    night?: boolean;
    now?: Date;
    observerAsk?: ObserverAsk;
    online?: typeof isOnline;
    readers?: ObserverReaders;
    seenPath?: string;
    spoken?: (
      turns: Map<string, VoiceTurn[]>,
      conversations: string[]
    ) => Promise<ReadonlyMap<string, SourceLine[]>>;
    where?: string;
  } = {}
): Promise<ArrivalMatterResult> {
  const now = opts.now ?? clock();
  const online = opts.online ?? isOnline;
  if (!(await online())) {
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }
  const seenPath = opts.seenPath ?? DEFAULT_SEEN_PATH;
  const file = opts.file ?? MATTER_LOG;
  const rules = matterRulesNow(now);
  const print = rulesPrintOf(rules);
  const { kept, seen } = readSeen(seenPath, now, print);
  const { candidates, items: chatItems } = collectChatItems(
    evidence,
    people,
    seen,
    now,
    opts.night ?? false
  );
  const voiceItems = await collectVoiceItems(
    evidence.voice,
    people,
    seen,
    dayNow(now),
    opts.spoken ?? ((t, convs) => turnLines(t, convs, people.resolve))
  );
  const items = [...chatItems, ...voiceItems];
  // A unit whose lines were all screened may still owe its appointment read (one that failed): it runs alone.
  if (items.length === 0 && candidates.length === 0) {
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }

  const stamp = `${now.toISOString()} ${print}`;
  // Only what this pass sees: merged into the file as it is at the end, so another pass's stamps meanwhile stay.
  const nextSeen: SeenMap = {};
  const chars = chunkCharsOf(
    readMattersNow(deletionsNow(), people.refOf, file),
    rules
  );
  const chunks = chunksOf(items, chars).slice(0, MAX_CHUNKS_PER_TICK);
  const { applied, reviewed } = await screenChunks(chunks, (chunk) =>
    screenChunk(chunk, file, people.refOf, { ...opts, now }).then((res) => {
      if (res.isSeen) {
        for (const item of chunk) {
          nextSeen[item.sourceRef] = stamp;
        }
      }
      return res;
    })
  );

  // A unit's appointment read runs once all its items are seen; its keys are then seen too. Keys read under other
  // rules are not read again (only the screening depends on his rules), just seen under these.
  const settled = candidates.filter((c) =>
    c.itemRefs.every((r) => nextSeen[r] === stamp || r in seen)
  );
  const ready = settled.filter((c) => !c.keys.every((k) => k in kept));
  const readAppointments =
    opts.appointments ??
    ((c: AppointmentCandidate[]) =>
      runAppointmentReads(c, opts.where ?? READ_REPLIES));
  // A read that failed is not done: its keys stay unseen, so the next pass reads it again (case appointment-failed-not-stamped).
  const { failed, stored: appointmentReads } =
    readAppointments && ready.length > 0
      ? await readAppointments(ready)
      : { failed: [], stored: 0 };
  for (const c of settled) {
    if (failed.includes(c) || (!readAppointments && ready.includes(c))) {
      continue;
    }
    for (const k of c.keys) {
      nextSeen[k] = stamp;
    }
  }
  const merged = { ...readSeen(seenPath, now, print).kept, ...nextSeen };
  writeWhole(seenPath, `${JSON.stringify(merged, null, 2)}\n`);

  return { applied, appointmentReads, items: items.length, reviewed };
}
