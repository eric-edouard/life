import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY } from "../core/clock";
import { writeWhole } from "../core/files";
import { digest } from "../core/hash";
import { isOn } from "../core/outputs";
import { LIFE_STATE_DIR } from "../core/paths";
import { isOnline } from "../models/llm";
import { ARRIVAL_APPOINTMENT_READ } from "../records/read-reply";
import { eventKey } from "../records/source";
import type { AttentionMatter } from "../records/attention";
import type { VoiceTurn } from "../sources/voice-server";
import { checkedAppointmentReply } from "./arrival-appointments";
import { arrivalsDue } from "./arrival-gate";
import {
  ownerNamesOf,
  type RecentVoice,
  readableVoiceOf,
} from "./arrival-intake";
import {
  type AttentionBatchItem,
  type FilterAsk,
  filterAttentionBatch,
  touchOf,
} from "./attention-filter";
import {
  type ObserverAsk,
  type ObserverReaders,
  observeAttention,
} from "./attention-observer";
import {
  ATTENTION_MATTERS,
  appendAttentionMatter,
  readAttentionMatters,
} from "./attention-store";
import { sourceRefOf } from "./deletions";
import { attentionRulesNow } from "./instructions";
import type { Evidence } from "./gather";
import { deletionsNow, READ_REPLIES } from "./memory-files";
import { filesDueOnArrival, readFiles } from "./message-files";
import type { SourceLine } from "./quote-check";
import { type Asked, makeReplies } from "./read-replies";
import { OWNER, type Truth } from "./read-truth";
import { begin, readsOf } from "./run";
import type { Built, Resolve } from "./units";
import { chatLines, messageLine, turnLines } from "./words";
import { dayNow, localDate, time, zoneNow } from "./zones";

// Real-time arrival entry point for `host/watch.ts`: collects quiet-window-ready chat, mail,
// and closed-voice items into `AttentionBatchItem[]`, cuts them into bounded chunks, runs Stage 1
// (`filterAttentionBatch`) -> Stage 2 (`observeAttention`) on each with only the matters it touches
// (`relevantMattersOf`), persists validated revisions via single-line `appendAttentionMatter`
// (never holding `memory-lock.ts`), and preserves real-time `arrival_appointment` calendar sync.

const SEEN_RETENTION_MS = 7 * DAY;
const DEFAULT_SEEN_PATH = join(LIFE_STATE_DIR, "watch", "attention-seen.json");

/** Items one call reads, and their words' total (Nod reads at most 96,000 characters per check; the matters share it). */
export const MAX_CHUNK_ITEMS = 40;
export const MAX_CHUNK_CHARS = 48_000;
/** Chunks one watcher tick runs; the rest stay unseen for the next tick. */
export const MAX_CHUNKS_PER_TICK = 4;
/** Times a chunk whose every change was rejected runs again before its items count as seen. */
export const MAX_REJECTED_TRIES = 3;
/** Matters one call sees at most: the safety net, not the rule (the owner's choice of 3 Dec 2026). */
export const MAX_MATTERS_PER_CALL = 60;
/** How long after closing a matter an item touching it may still reopen it. */
const REOPEN_WINDOW_MS = 30 * DAY;

/** Seen source refs: `<when seen> <rules print>` (an entry from before 3 Dec 2026 holds the time alone). */
type SeenMap = Record<string, string>;

/** A print of his attention rules in force: an item seen under other rules is screened again (Nod's `screen_policy`). */
export const rulesPrintOf = (rules: ReturnType<typeof attentionRulesNow>) =>
  digest(
    "sha256",
    JSON.stringify(rules.map((r) => [r.id, r.until ?? null])),
    16
  );

// ponytail: in-process count, lost when the watcher restarts (at most MAX_REJECTED_TRIES more runs then).
const rejectedTries = new Map<string, number>();

function readSeen(path: string, now: Date, print: string): SeenMap {
  if (!existsSync(path)) {
    return {};
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return {};
    }
    const cutoff = now.getTime() - SEEN_RETENTION_MS;
    const kept: SeenMap = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v !== "string") {
        continue;
      }
      const [stamp = "", seenUnder] = v.split(" ");
      if (
        Date.parse(stamp) >= cutoff &&
        (seenUnder === undefined || seenUnder === print)
      ) {
        kept[k] = v;
      }
    }
    return kept;
  } catch {
    return {};
  }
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
  now: Date
): { candidates: AppointmentCandidate[]; items: AttentionBatchItem[] } {
  const waiting = new Set(
    filesDueOnArrival(
      evidence.fileEvents,
      evidence.fileLines ?? readFiles(),
      new Set()
    ).due.map(eventKey)
  );
  const readSet = new Set([...Object.keys(seen), ...waiting]);
  const ownerNames = people.truth ? ownerNamesOf(people.truth) : [];
  const due = arrivalsDue(evidence, { ownerNames, read: readSet }, now);
  const items: AttentionBatchItem[] = [];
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
      const rawKey = eventKey({ id: l.ref, source: a.unit.unit.source });
      const ref = sourceRefOf(a.unit.unit.source, l.ref) || rawKey;
      const lineText = messageLine(
        time(l.at),
        people.nameOf(l.speaker),
        l.text
      );
      formatted.push(lineText);
      keys.push(rawKey);
      itemRefs.push(ref);
      items.push({
        at: l.at,
        channel: a.unit.unit.source,
        people: [
          ...new Set(
            [l.speaker, ...a.unit.unit.people]
              .map((p) => people.refOf(p))
              .filter((p) => p !== OWNER)
          ),
        ],
        sourceRef: ref,
        text: lineText,
        unitId: a.unit.unit.id,
      });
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
): Promise<AttentionBatchItem[]> {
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
  const items: AttentionBatchItem[] = [];
  for (const b of readable) {
    for (const l of spoken.get(b.unit.id) ?? []) {
      const { ref } = l;
      if (ref in seen) {
        continue;
      }
      items.push({
        at: l.at,
        channel: b.unit.source,
        people: [
          ...new Set(
            [l.speaker, ...b.unit.people]
              .map((p) => people.refOf(p))
              .filter((p) => p !== OWNER)
          ),
        ],
        sourceRef: ref,
        text: messageLine(time(l.at), people.nameOf(l.speaker), l.text),
        unitId: b.unit.id,
      });
    }
  }
  return items;
}

async function runAppointmentReads(
  candidates: readonly AppointmentCandidate[],
  where: string
): Promise<number> {
  if (candidates.length === 0 || !isOn("appointmentsCalendar")) {
    return 0;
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
    return written.stored;
  } catch (e) {
    step.end({ error: (e as Error).message });
    throw e;
  }
}

const isActive = (m: AttentionMatter) =>
  m.state === "open" || m.state === "offered" || m.state === "probably_done";

/**
 * The matters one call sees, most relevant first, at most `MAX_MATTERS_PER_CALL`: those whose sources or steps the
 * items cite or whose unit they come from (`touched`), then those sharing a person with them, then those with a
 * due `nextCheck`. A closed one only when the items touch it within `REOPEN_WINDOW_MS` of its closing. Any other
 * matter stays in reach through the observer's `matter` read. `screened` is what the filter's bypass weighs: the
 * ones the items touch, never one merely due.
 */
export function relevantMattersOf(
  items: readonly AttentionBatchItem[],
  all: readonly AttentionMatter[],
  now: Date
): { matters: AttentionMatter[]; screened: AttentionMatter[] } {
  const nowMs = now.getTime();
  const touches = touchOf(items);
  const ranked = all.flatMap((m) => {
    const touch = touches(m);
    if (!isActive(m)) {
      const isRecent = nowMs - Date.parse(m.closedAt ?? m.at) <= REOPEN_WINDOW_MS;
      return touch && isRecent ? [{ m, rank: touch === "ref" ? 0 : 1 }] : [];
    }
    if (touch) {
      return [{ m, rank: touch === "ref" ? 0 : 1 }];
    }
    return m.nextCheck !== null && Date.parse(m.nextCheck) <= nowMs
      ? [{ m, rank: 2 }]
      : [];
  });
  const kept = ranked
    .toSorted((a, b) => a.rank - b.rank || b.m.at.localeCompare(a.m.at))
    .slice(0, MAX_MATTERS_PER_CALL);
  return {
    matters: kept.map((x) => x.m),
    screened: kept.filter((x) => x.rank < 2).map((x) => x.m),
  };
}

/** Cuts `items` in order into chunks of at most `MAX_CHUNK_ITEMS` items and `MAX_CHUNK_CHARS` characters of words. */
export function chunksOf(
  items: readonly AttentionBatchItem[]
): AttentionBatchItem[][] {
  const chunks: AttentionBatchItem[][] = [];
  let chunk: AttentionBatchItem[] = [];
  let chars = 0;
  for (const item of items) {
    if (
      chunk.length > 0 &&
      (chunk.length >= MAX_CHUNK_ITEMS ||
        chars + item.text.length > MAX_CHUNK_CHARS)
    ) {
      chunks.push(chunk);
      chunk = [];
      chars = 0;
    }
    chunk.push(item);
    chars += item.text.length;
  }
  if (chunk.length > 0) {
    chunks.push(chunk);
  }
  return chunks;
}

/** Whether a chunk whose every change was rejected has had its tries: counts one more for each of its items. */
function isOutOfTries(chunk: readonly AttentionBatchItem[]): boolean {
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

export interface ArrivalAttentionResult {
  applied: number;
  appointmentReads: number;
  items: number;
  reviewed: boolean;
}

/**
 * Runs one real-time attention pass over today's gathered chat/mail/voice arrivals, at most
 * `MAX_CHUNKS_PER_TICK` chunks. A chunk's items are seen once Stage 1 (+ Stage 2 when triggered) completes, or
 * once every change it proposed was rejected `MAX_REJECTED_TRIES` times; offline or failed runs retry on the
 * next watcher tick.
 */
export async function runAttentionArrival(
  evidence: Pick<Evidence, "built" | "fileEvents"> &
    Partial<Pick<Evidence, "fileLines">> & { voice?: RecentVoice },
  people: {
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    resolve: Resolve;
    truth?: Truth;
  },
  opts: {
    appointments?: boolean;
    file?: string;
    filterAsk?: FilterAsk;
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
): Promise<ArrivalAttentionResult> {
  const now = opts.now ?? clock();
  const online = opts.online ?? isOnline;
  if (!(await online())) {
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }
  const seenPath = opts.seenPath ?? DEFAULT_SEEN_PATH;
  const file = opts.file ?? ATTENTION_MATTERS;
  const print = rulesPrintOf(attentionRulesNow(now));
  const seen = readSeen(seenPath, now, print);
  const { candidates, items: chatItems } = collectChatItems(
    evidence,
    people,
    seen,
    now
  );
  const voiceItems = await collectVoiceItems(
    evidence.voice,
    people,
    seen,
    dayNow(now),
    opts.spoken ?? ((t, convs) => turnLines(t, convs, people.resolve))
  );
  const items = [...chatItems, ...voiceItems];
  if (items.length === 0) {
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }

  const stamp = `${now.toISOString()} ${print}`;
  const nextSeen: SeenMap = { ...seen };
  let applied = 0;
  let reviewed = false;
  for (const chunk of chunksOf(items).slice(0, MAX_CHUNKS_PER_TICK)) {
    // Read again per chunk: the previous chunk's revisions are what this one must see.
    const all = readAttentionMatters(deletionsNow(), people.refOf, file);
    const { matters, screened } = relevantMattersOf(chunk, all, now);
    // biome-ignore lint/performance/noAwaitInLoops: chunks run in order, each seeing the last one's revisions
    const filter = await filterAttentionBatch(chunk, screened, {
      ask: opts.filterAsk,
      now,
      refOf: people.refOf,
    });
    let isSeen = true;
    if (filter.review) {
      reviewed = true;
      const res = await observeAttention(
        { items: chunk, lookup: all, matters },
        { ask: opts.observerAsk, now, readers: opts.readers }
      );
      for (const next of res.applied) {
        appendAttentionMatter(next, file);
        applied += 1;
      }
      isSeen =
        res.applied.length > 0 ||
        res.rejected.length === 0 ||
        isOutOfTries(chunk);
    }
    if (isSeen) {
      for (const item of chunk) {
        nextSeen[item.sourceRef] = stamp;
      }
    }
  }

  // A unit's appointment read runs once all its items are seen; its keys are then seen too.
  const ready = candidates.filter((c) =>
    c.itemRefs.every((r) => nextSeen[r] === stamp || r in seen)
  );
  const appointmentReads =
    opts.appointments !== false && ready.length > 0
      ? await runAppointmentReads(ready, opts.where ?? READ_REPLIES)
      : 0;
  for (const c of ready) {
    for (const k of c.keys) {
      nextSeen[k] = stamp;
    }
  }
  writeWhole(seenPath, `${JSON.stringify(nextSeen, null, 2)}\n`);

  return { applied, appointmentReads, items: items.length, reviewed };
}
