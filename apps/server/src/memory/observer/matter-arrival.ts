import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, DAY, daysBefore, iso } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isModelProviderReachable } from "../../models/llm";
import { rethrowModelPause } from "../../models/runtime-auth";
import type { MatterEvent } from "../../records/matter-event";
import { ARRIVAL_APPOINTMENT_READ } from "../../records/model-analysis-result";
import { eventKey } from "../../records/source";
import type { VoiceTurn } from "../../voice-server/voice-turns";
import { checkedAppointmentReply } from "../appointments/arrival-appointments";
import {
  isAhead,
  plannedOf,
  readAppointmentEvents,
  readArrivalAppointments,
  readStoredAppointments,
} from "../appointments/calendar-events";
import { deletionsNow } from "../corrections/corrections";
import { sourceRefOf } from "../corrections/deletions";
import type { Truth } from "../identity/read-truth";
import { OWNER } from "../identity/read-truth";
import {
  arrivalsDue,
  isGroupChat,
  skippedForMeaningOf,
} from "../intake/arrival-gate";
import type { RecentVoice } from "../intake/arrival-intake";
import { ownerNamesOf, readableVoiceOf } from "../intake/arrival-intake";
import { standingInstructionsFor } from "../matters/instructions";
import type { MatterBatchItem } from "../matters/matter-candidates";
import {
  CANDIDATE_LIMIT,
  openIndexOfMatters,
  unitsOf,
} from "../matters/matter-candidates";
import {
  readArrivalMatters,
  readArrivalPrefix,
  resolveMatterPeople,
} from "../matters/matter-index-reads";
import { relevantMattersOf } from "../matters/matter-subject";
import { appendMatterEvents } from "../matters/matter-writer";
import type { Asked } from "../people/store-reply";
import { makeReplies } from "../people/store-reply";
import { begin, readsOf } from "../runs/run";
import { MATTER_LOG, READ_REPLIES } from "../store/memory-paths";
import { dayNow, localDate, time, zoneNow } from "../time/zone-store";
import type { Evidence } from "../units/gather";
import { dueFileEvents } from "../units/message-files";
import type { SourceLine } from "../units/quote-check";
import { readFiles } from "../units/read-files";
import { messageLine } from "../units/unit-lines";
import { chatLines, turnLines } from "../units/unit-words";
import type { Built, Resolve } from "../units/units";
import type { ObserverAsk } from "./matter-observer";
import { observeMatter } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import type { FilterMatchFn, MeaningAsk, MeaningWait } from "./meaning-waits";
import { appendMeaningHits, observeMeaningOnly } from "./meaning-waits";

// Real-time arrival entry point for `host/watcher/watch.ts`, and `host/night/nightly.ts`:
// collects quiet-window-ready chat/mail & voice arrivals, runs `runAppointmentReads`, and screens
// Screens pending arrival evidence chunks directly through the tool-free Attention observer (`observeMatter`) onto `MatterNow`.

const SEEN_RETENTION_MS = 32 * DAY;
const DEFAULT_SEEN_PATH = join(LIFE_STATE_DIR, "watch", "matter-seen.json");
const meaningSeenKeyOf = (ref: string) => `meaning:${ref}`;
export const MAX_CHUNK_ITEMS = 40;
export const MAX_CHUNK_CHARS = 48_000;
/** Chunks one arrival tick screens; the rest stays unseen for the next tick (no model-call burst after a backlog). */
export const MAX_CHUNKS_PER_TICK = 4;
const MIN_CHUNK_CHARS = 8000;
export const MAX_FAILED_TRIES = 3;

type SeenMap = Record<string, string>;
const failedTries = new Map<string, number>();
const meaningFailedTries = new Map<string, number>();
const writtenBeforeStale = new Map<string, Set<string>>();
const staleKeyOf = (file: string, item: MatterBatchItem) =>
  `${file}\0${item.ref}`;

export function forgetWrittenBeforeStale(
  chunk: readonly MatterBatchItem[],
  file: string
) {
  for (const item of chunk) {
    writtenBeforeStale.delete(staleKeyOf(file, item));
  }
}

/** The items read, each once: a change to his instructions reads none again (his yes of 23 Dec 2026). */
function readSeen(path: string, now: Date): SeenMap {
  const seen: SeenMap = {};
  if (!existsSync(path)) {
    return seen;
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return seen;
    }
    const cutoff = iso(now.getTime() - SEEN_RETENTION_MS);
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string" && v >= cutoff) {
        seen[k] = v;
      }
    }
  } catch {
    // Unreadable file: nothing seen.
  }
  return seen;
}

interface AppointmentCandidate {
  at: string;
  firstAt: string;
  itemRefs: string[];
  keys: string[];
  lines: string[];
  source: Built["unit"]["source"];
  unitId: string;
}

/** One line of a unit as the stages read it. */
export function chatItemOf(
  b: Built,
  l: { at: string; ref: string; speaker: string; text: string },
  people: { nameOf: (ref: string) => string; refOf: (ref: string) => string },
  ref = sourceRefOf(b.unit.source, l.ref) ||
    eventKey({ id: l.ref, source: b.unit.source })
): MatterBatchItem {
  const speaker = people.refOf(l.speaker);
  return {
    at: l.at,
    channel: b.unit.source,
    chat: b.unit.key,
    people: [
      ...new Set(
        [l.speaker, ...b.unit.people]
          .map((p) => people.refOf(p))
          .filter((p) => p !== OWNER)
      ),
    ],
    ref,
    ...(speaker === OWNER ? {} : { sender: speaker }),
    text: messageLine(time(l.at), people.nameOf(l.speaker), l.text),
    unitId: b.unit.id,
  };
}

// A previous tick may have screened the question and its addressee.
// Only the new messages have actionable refs or enter the appointment read.
function earlierInGroup(
  lines: SourceLine[],
  first: SourceLine,
  source: string,
  seen: SeenMap,
  nameOf: (ref: string) => string
) {
  const earlier: string[] = [];
  for (let i = lines.indexOf(first) - 1; i >= 0 && earlier.length < 6; i--) {
    const line = lines[i];
    if (
      !line ||
      Date.parse(line.at) > Date.parse(first.at) ||
      !(sourceRefOf(source, line.ref) in seen)
    ) {
      continue;
    }
    const text =
      line.text.length > 320
        ? `${sliceWellFormedOf(line.text, 320)}…`
        : line.text;
    earlier.push(messageLine(time(line.at), nameOf(line.speaker), text));
  }
  return earlier.toReversed();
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
  night: boolean,
  earliestMeaningMs?: number
): {
  candidates: AppointmentCandidate[];
  items: MatterBatchItem[];
  skipped: MatterBatchItem[];
} {
  const waiting = night
    ? []
    : dueFileEvents(
        evidence.fileEvents,
        evidence.fileLines ?? readFiles(),
        new Set()
      ).map(eventKey);
  const readSet = new Set([...Object.keys(seen), ...waiting]);
  const ownerNames = people.truth ? ownerNamesOf(people.truth) : [];
  const due = arrivalsDue(evidence, { ownerNames, read: readSet }, now, night);
  const items: MatterBatchItem[] = [];
  const candidates: AppointmentCandidate[] = [];
  const skipped: MatterBatchItem[] = [];
  for (const a of due) {
    if (!("due" in a)) {
      continue;
    }
    const freshKeys = new Set(
      a.fresh.map((m) => eventKey({ id: m.id, source: a.unit.unit.source }))
    );
    const allLines = chatLines(a.unit, people.resolve);
    const lines = allLines.filter((l) =>
      freshKeys.has(eventKey({ id: l.ref, source: a.unit.unit.source }))
    );
    if (lines.length === 0) {
      continue;
    }
    const firstItem = items.length;
    const formatted: string[] = [];
    const keys: string[] = [];
    const itemRefs: string[] = [];
    for (const l of lines) {
      const item = chatItemOf(a.unit, l, people);
      formatted.push(item.text);
      keys.push(eventKey({ id: l.ref, source: a.unit.unit.source }));
      itemRefs.push(item.ref);
      if (!(item.ref in seen)) {
        if (items.length === firstItem && isGroupChat(a.unit)) {
          const earlier = earlierInGroup(
            allLines,
            l,
            a.unit.unit.source,
            seen,
            people.nameOf
          );
          if (earlier.length) {
            item.earlierInGroup = earlier;
          }
        }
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
  if (earliestMeaningMs !== undefined) {
    const held = skippedForMeaningOf(evidence, due, earliestMeaningMs);
    for (const { messages, unit } of held) {
      const want = new Set(
        messages.map((m) => eventKey({ id: m.id, source: unit.unit.source }))
      );
      for (const l of chatLines(unit, people.resolve)) {
        if (!want.has(eventKey({ id: l.ref, source: unit.unit.source }))) {
          continue;
        }
        const item = chatItemOf(unit, l, people);
        if (!(item.ref in seen || meaningSeenKeyOf(item.ref) in seen)) {
          skipped.push(item);
        }
      }
    }
  }
  return { candidates, items, skipped };
}

async function collectVoiceItems(
  voice: RecentVoice | undefined,
  people: { nameOf: (ref: string) => string; refOf: (ref: string) => string },
  seen: SeenMap,
  day: string,
  spokenFn: (
    turns: Map<string, VoiceTurn[]>,
    conversations: string[]
  ) => Promise<ReadonlyMap<string, SourceLine[]>>,
  earliestMeaningMs?: number
): Promise<{ items: MatterBatchItem[]; skipped: MatterBatchItem[] }> {
  if (!voice) {
    return { items: [], skipped: [] };
  }
  const readable = readableVoiceOf(voice, day);
  const readableSet = new Set(readable.map((b) => b.unit.id));
  const extraVoice =
    earliestMeaningMs === undefined
      ? []
      : voice.built.filter(
          (b) =>
            !readableSet.has(b.unit.id) &&
            b.unit.drop === undefined &&
            voice.closed.has(b.unit.key) &&
            b.unit.date >= daysBefore(day, 1)
        );
  const all = [...readable, ...extraVoice];
  if (all.length === 0) {
    return { items: [], skipped: [] };
  }
  const turns = new Map(
    all.map((b) => [b.unit.id, voice.turns.get(b.unit.id) ?? []])
  );
  const spoken = await spokenFn(turns, [
    ...new Set(all.map((b) => b.unit.key)),
  ]);
  const items: MatterBatchItem[] = [];
  const skipped: MatterBatchItem[] = [];
  for (const b of readable) {
    for (const l of spoken.get(b.unit.id) ?? []) {
      if (!(l.ref in seen)) {
        items.push(chatItemOf(b, l, people, l.ref));
      }
    }
  }
  if (earliestMeaningMs !== undefined) {
    for (const b of extraVoice) {
      for (const l of spoken.get(b.unit.id) ?? []) {
        if (
          Date.parse(l.at) >= earliestMeaningMs &&
          !(l.ref in seen || meaningSeenKeyOf(l.ref) in seen)
        ) {
          skipped.push(chatItemOf(b, l, people, l.ref));
        }
      }
    }
  }
  return { items, skipped };
}

export interface AppointmentReads {
  failed: readonly AppointmentCandidate[];
  stored: number;
}

async function runAppointmentReads(
  candidates: readonly AppointmentCandidate[],
  readAt: Date,
  where: string
): Promise<AppointmentReads> {
  if (candidates.length === 0 || !isOn("appointmentsCalendar")) {
    return { failed: [], stored: 0 };
  }
  const events = readAppointmentEvents();
  const night = readStoredAppointments()?.appointments ?? [];
  const arrivals = readArrivalAppointments(
    readAt,
    where,
    undefined,
    undefined,
    events.restored
  );
  const held = plannedOf(
    night,
    arrivals,
    new Map(),
    (id) => events.byAppointment.has(id),
    readAt
  )
    .filter((a) => {
      const op = events.byAppointment.get(a.id)?.op;
      return op !== "refused" && op !== "removed" && isAhead(a, readAt);
    })
    .map((a) => ({
      allDay: a.allDay,
      end: a.end,
      id: a.id,
      place: a.place,
      start: a.start,
      title: a.title,
      zone: a.zone,
    }));
  const heldIds = new Set(held.map((h) => h.id));
  const asked: Asked[] = candidates.map((c) => {
    const firstDay = localDate(c.firstAt);
    return {
      at: c.at,
      call: {
        checked: (answer) =>
          checkedAppointmentReply(answer, {
            firstDay,
            heldIds,
            lines: c.lines,
          }),
        firstAt: c.firstAt,
        input: {
          firstDay,
          ...(held.length > 0 ? { held } : {}),
          here: zoneNow() ?? null,
          lastDay: localDate(c.at),
          lines: c.lines,
        },
        keys: c.keys,
        readAt,
        reads: readsOf([{ source: c.source, unit: c.unitId }]),
        starts: [0],
        unit: c.unitId,
      },
      read: ARRIVAL_APPOINTMENT_READ,
    };
  });
  const step = await begin("arrival-appointments", "fast", {
    reads: asked.length,
    units: [...new Set(candidates.map((c) => c.unitId))],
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

/** Characters a chunk's words may take (`MAX_CHUNK_CHARS` less openIndex + his standing instructions, at least `MIN_CHUNK_CHARS`). */
export const readChunkChars = (
  file: string,
  instructions: string,
  index?: string
): number => {
  const all = readArrivalPrefix(CANDIDATE_LIMIT, deletionsNow(), file, index);
  return Math.max(
    MIN_CHUNK_CHARS,
    MAX_CHUNK_CHARS -
      JSON.stringify(openIndexOfMatters(all)).length -
      instructions.length
  );
};

/** Cuts `items` in order into chunks of at most `MAX_CHUNK_ITEMS` items and `chars` characters. */
export function chunksOf(
  items: readonly MatterBatchItem[],
  chars = MAX_CHUNK_CHARS
): MatterBatchItem[][] {
  const chunks: MatterBatchItem[][] = [];
  let chunk: MatterBatchItem[] = [];
  let used = 0;
  for (const item of items) {
    const size =
      item.text.length + (item.earlierInGroup?.join("\n").length ?? 0);
    if (
      chunk.length > 0 &&
      (chunk.length >= MAX_CHUNK_ITEMS || used + size > chars)
    ) {
      chunks.push(chunk);
      chunk = [];
      used = 0;
    }
    chunk.push(item);
    used += size;
  }
  if (chunk.length > 0) {
    chunks.push(chunk);
  }
  return chunks;
}

function isOutOfTries(
  chunk: readonly MatterBatchItem[],
  triesMap: Map<string, number> = failedTries
): boolean {
  let isOut = true;
  for (const item of chunk) {
    const tries = (triesMap.get(item.ref) ?? 0) + 1;
    triesMap.set(item.ref, tries);
    isOut &&= tries >= MAX_FAILED_TRIES;
  }
  if (isOut) {
    for (const item of chunk) {
      triesMap.delete(item.ref);
    }
  }
  return isOut;
}

/** The records one event cites, each as written and in its canonical key (a voice turn with or without its instant). */
const refsOfEvent = (e: MatterEvent): string[] =>
  [
    ...("primary" in e ? [e.primary] : []),
    ...("refs" in e ? e.refs : []),
  ].flatMap((r) => [r.ref, sourceRefOf(r.channel, r.ref)]);

/** One line per matter written, with the units of this chunk its new events cite: never the ones the observer only read. */
function logWritten(
  events: readonly MatterEvent[],
  chunk: readonly MatterBatchItem[]
): void {
  for (const [matter, own] of Map.groupBy(events, (e) => e.matterId)) {
    const cited = new Set(own.flatMap(refsOfEvent));
    log("matter.written", {
      matter,
      units: unitsOf(
        chunk.filter((i) =>
          [i.ref, sourceRefOf(i.channel, i.ref), i.unitId ?? ""].some((ref) =>
            cited.has(ref)
          )
        )
      ),
    });
  }
}

/** Screens one chunk directly through the Attention observer (`observeMatter`) and appends validated events via `appendMatterEvents`. */
export async function screenChunk(
  chunk: MatterBatchItem[],
  file: string,
  refOf: (ref: string) => string,
  opts: {
    matchesFilter?: FilterMatchFn;
    meaningHitsPath?: string;
    meaningWaits?: readonly MeaningWait[];
    now: Date;
    observerAsk?: ObserverAsk;
    readers?: ObserverReaders;
  }
): Promise<{ applied: number; isSeen: boolean; reviewed: boolean }> {
  const d = deletionsNow();
  const all = readArrivalMatters(opts.now, d, file, {
    items: chunk,
    refOf,
  }).map((m) => resolveMatterPeople(m, refOf));
  const res = await observeMatter(
    {
      items: chunk,
      lookup: all,
      matters: relevantMattersOf(chunk, all, opts.now),
      ...(opts.meaningWaits && opts.meaningWaits.length > 0
        ? { meaningWaits: opts.meaningWaits }
        : {}),
    },
    {
      ask: opts.observerAsk,
      matchesFilter: opts.matchesFilter,
      now: opts.now,
      readers: opts.readers,
    }
  );
  // Save validated meaning hits BEFORE returning `isSeen: true` (and before `matter-seen.json` is written).
  if (res.meaningHits && res.meaningHits.length > 0) {
    appendMeaningHits(res.meaningHits, opts.meaningHitsPath);
  }
  const before = new Set(
    chunk.flatMap((i) => [
      ...(writtenBeforeStale.get(staleKeyOf(file, i)) ?? []),
    ])
  );
  const fresh = new Set(
    chunk
      .filter((i) => !writtenBeforeStale.has(staleKeyOf(file, i)))
      .map((i) => i.ref)
  );
  const keepIds = new Set(
    res.applied
      .filter(
        (m) => !before.has(m.id) || m.sources?.some((s) => fresh.has(s.ref))
      )
      .map((m) => m.id)
  );
  const drafts = res.events.filter((e) => keepIds.has(e.matterId));
  const expected = new Map(all.map((m) => [m.id, m.revision] as const));
  const written = appendMatterEvents(drafts, {
    d,
    evidence: res.readInRun,
    expectedRevisions: expected,
    file,
  });
  logWritten(written.events, chunk);
  const stale = new Set(
    written.refused
      // Busy wrote nothing either: retried, never seen (case matter-arrival-busy-not-stamped-seen).
      .filter((r) => r.reason === "stale" || r.reason === "busy")
      .map((r) => r.draft.matterId)
  );
  const isStale = stale.size > 0;
  // Only a failed call is worth the whole chunk again: a part refused or left out had its second ask.
  const isFailed = res.rejected.some((r) => r.kind === "parse");
  const isSeen = !isStale && (!isFailed || isOutOfTries(chunk));
  if (isStale || (!isSeen && written.matters.size > 0)) {
    const done = [...written.matters.keys()].filter((id) => !stale.has(id));
    for (const item of chunk) {
      writtenBeforeStale.set(
        staleKeyOf(file, item),
        new Set([...before, ...done])
      );
    }
  } else if (isSeen) {
    forgetWrittenBeforeStale(chunk, file);
  }
  return { applied: written.matters.size, isSeen, reviewed: true };
}

/**
 * Screens `chunks` in order, each seeing the last one's writes; `onSeen` runs after each chunk whose items are seen (the
 * caller stamps them at once, so a crash mid-pass never screens them again). A throwing chunk is logged and stops the run;
 * so does `mayStart`'s no, which leaves the rest unseen for a later pass.
 */
export async function screenChunks(
  chunks: readonly MatterBatchItem[][],
  screen: (
    chunk: MatterBatchItem[]
  ) => Promise<{ applied: number; isSeen: boolean; reviewed: boolean }>,
  onSeen: (chunk: readonly MatterBatchItem[]) => void = () => undefined,
  mayStart: () => Promise<boolean> = () => Promise.resolve(true)
) {
  let applied = 0;
  let reviewed = false;
  for (const chunk of chunks) {
    if (!(await mayStart())) {
      break;
    }
    try {
      const res = await screen(chunk);
      applied += res.applied;
      reviewed ||= res.reviewed;
      if (res.isSeen) {
        onSeen(chunk);
      }
    } catch (error) {
      rethrowModelPause(error);
      log("run.error", { ...errorOf(error), step: "matter.arrival" });
      break;
    }
  }
  return { applied, reviewed };
}

export interface ArrivalMatterResult {
  applied: number;
  appointmentReads: number;
  items: number;
  reviewed: boolean;
}

/** Runs appointment reads and Stage 1 / Stage 2 matter screening over today's ready chat/mail and voice arrivals. */
export async function runMatterArrival(
  evidence: Pick<Evidence, "at" | "built" | "fileEvents"> &
    Partial<Pick<Evidence, "fileLines">> & { voice?: RecentVoice },
  people: {
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    resolve: Resolve;
    truth?: Truth;
  },
  opts: {
    appointments?:
      | false
      | ((ready: AppointmentCandidate[]) => Promise<AppointmentReads>);
    file?: string;
    matchesFilter?: FilterMatchFn;
    /** Asked before each chunk: the subscription's reserve (`arrivalsGate`, the night's `readHeadroom`). */
    mayStart: () => Promise<boolean>;
    meaningAsk?: MeaningAsk;
    meaningHitsPath?: string;
    /** `null`: the agent-service store was briefly unreadable, so leave arrivals unread. */
    meaningWaits?: readonly MeaningWait[] | null;
    night?: boolean;
    now?: Date;
    observerAsk?: ObserverAsk;
    online?: typeof isModelProviderReachable;
    readers?: ObserverReaders;
    seenPath?: string;
    spoken?: (
      turns: Map<string, VoiceTurn[]>,
      conversations: string[]
    ) => Promise<ReadonlyMap<string, SourceLine[]>>;
    where?: string;
  }
): Promise<ArrivalMatterResult> {
  const now = opts.now ?? clock();
  const online = opts.online ?? isModelProviderReachable;
  if (!(await online()) || opts.meaningWaits === null) {
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }
  const file = opts.file ?? MATTER_LOG;
  const seenPath = opts.seenPath ?? DEFAULT_SEEN_PATH;
  const seen = readSeen(seenPath, now);
  const meaningWaits = opts.meaningWaits ?? [];
  const earliestMeaningMs =
    meaningWaits.length > 0
      ? Math.min(...meaningWaits.map((w) => Date.parse(w.since)))
      : undefined;
  const {
    candidates,
    items: chatItems,
    skipped: skippedChats,
  } = collectChatItems(
    evidence,
    people,
    seen,
    now,
    opts.night ?? false,
    earliestMeaningMs
  );
  const { items: voiceItems, skipped: skippedVoice } = await collectVoiceItems(
    evidence.voice,
    people,
    seen,
    dayNow(now),
    opts.spoken ?? ((turns, convs) => turnLines(turns, convs, people.resolve)),
    earliestMeaningMs
  );
  // Voice first: it is read for two days only, chats have the night for a month (case voice-before-held-chats).
  const items = [...voiceItems, ...chatItems];
  const skippedItems = [...skippedVoice, ...skippedChats];
  if (
    items.length === 0 &&
    candidates.length === 0 &&
    skippedItems.length === 0
  ) {
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }
  const stamp = now.toISOString();
  // Only what this pass sees, merged into the file as it is at each write, so another pass's stamps meanwhile stay.
  const nextSeen: SeenMap = {};
  const writeSeen = (): void => {
    const merged = { ...readSeen(seenPath, now), ...nextSeen };
    writeWhole(seenPath, `${JSON.stringify(merged, null, 2)}\n`);
  };
  const chars =
    items.length > 0
      ? readChunkChars(
          file,
          standingInstructionsFor({ step: "observer" }, now).block
        )
      : MAX_CHUNK_CHARS;
  const { applied, reviewed } = await screenChunks(
    chunksOf(items, chars).slice(0, MAX_CHUNKS_PER_TICK),
    (chunk) =>
      screenChunk(chunk, file, people.refOf, {
        matchesFilter: opts.matchesFilter,
        meaningHitsPath: opts.meaningHitsPath,
        meaningWaits,
        now,
        observerAsk: opts.observerAsk,
        readers: opts.readers,
      }),
    (chunk) => {
      for (const item of chunk) {
        nextSeen[item.ref] = stamp;
      }
      writeSeen();
    },
    opts.mayStart
  );
  // While a meaning wait is open, skipped items get a hits-only call that can never open or change a matter.
  if (meaningWaits.length > 0 && skippedItems.length > 0) {
    const markMeaningSeen = (chunk: readonly MatterBatchItem[]): void => {
      for (const item of chunk) {
        nextSeen[meaningSeenKeyOf(item.ref)] = stamp;
      }
      writeSeen();
    };
    for (const chunk of chunksOf(skippedItems, MAX_CHUNK_CHARS).slice(
      0,
      MAX_CHUNKS_PER_TICK
    )) {
      if (!(await opts.mayStart())) {
        break;
      }
      try {
        const res = await observeMeaningOnly(chunk, meaningWaits, {
          ask: opts.meaningAsk,
          matchesFilter: opts.matchesFilter,
          now,
        });
        if (res.ok) {
          for (const item of chunk) {
            meaningFailedTries.delete(item.ref);
          }
          appendMeaningHits(res.hits, opts.meaningHitsPath);
          markMeaningSeen(chunk);
        } else if (isOutOfTries(chunk, meaningFailedTries)) {
          markMeaningSeen(chunk);
        }
      } catch (error) {
        rethrowModelPause(error);
        log("run.error", { ...errorOf(error), step: "meaning.waits" });
        if (isOutOfTries(chunk, meaningFailedTries)) {
          markMeaningSeen(chunk);
        }
        continue;
      }
    }
  }
  // A unit's appointment read runs once all its items are seen (case matter-appointment-seen-after-screening); its
  // keys are then seen too. A read that failed is not done: its keys stay unseen (case appointment-failed-not-stamped).
  const settled = candidates.filter((c) =>
    c.itemRefs.every((r) => r in nextSeen || r in seen)
  );
  const readCandidates =
    opts.appointments ??
    ((c: AppointmentCandidate[]) =>
      runAppointmentReads(c, evidence.at, opts.where ?? READ_REPLIES));
  const { failed, stored: appointmentReads } =
    readCandidates && settled.length > 0
      ? await readCandidates(settled)
      : { failed: [], stored: 0 };
  for (const c of settled) {
    if (!readCandidates || failed.includes(c)) {
      continue;
    }
    for (const k of c.keys) {
      nextSeen[k] = stamp;
    }
  }
  writeSeen();
  return { applied, appointmentReads, items: items.length, reviewed };
}
