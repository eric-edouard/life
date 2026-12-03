import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY } from "../core/clock";
import { writeWhole } from "../core/files";
import { digest } from "../core/hash";
import { isOn } from "../core/outputs";
import { LIFE_STATE_DIR } from "../core/paths";
import { isOnline } from "../models/llm";
import type { AttentionMatter } from "../records/attention";
import { ARRIVAL_APPOINTMENT_READ } from "../records/read-reply";
import { eventKey } from "../records/source";
import type { VoiceTurn } from "../sources/voice-server";
import {
  isOpenTodoItem,
  type LedgerTodoItem,
  todoItemsOf,
} from "../todo-list/todo-items-from-ledger";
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
  POLICY_LOOKBACK_DAYS,
  relevantMattersOf,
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
import type { Evidence } from "./gather";
import { attentionRulesNow } from "./instructions";
import { deletionsNow, READ_REPLIES, readLedger } from "./memory-files";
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

/** How long a seen ref is kept: the reach of a new `catch` rule's re-check (`POLICY_LOOKBACK_DAYS`). */
const SEEN_RETENTION_MS = POLICY_LOOKBACK_DAYS * DAY;
/** A `catch` rule whose re-check of the last 14 days is done: its key in the seen map, kept whatever the rules. */
const CATCH_DONE = "catch:";
const DEFAULT_SEEN_PATH = join(LIFE_STATE_DIR, "watch", "attention-seen.json");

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
        k.startsWith(CATCH_DONE) ||
        (Date.parse(stamp) >= cutoff &&
          (seenUnder === undefined || seenUnder === print))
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

const isOpenMatter = (m: AttentionMatter) =>
  m.state === "open" || m.state === "offered";

/** Whether an open matter holds a unit: it cites the unit or one of its lines, or shares a person with it. */
export function isHeldByOpenMatterOf(
  matters: readonly AttentionMatter[],
  refOf: (ref: string) => string
): (b: Built) => boolean {
  const open = matters.filter(isOpenMatter);
  const refs = new Set(
    open.flatMap((m) => [
      ...m.sources.map((s) => s.sourceRef),
      ...m.steps.map((s) => s.ref),
    ])
  );
  const people = new Set(open.flatMap((m) => m.people.map(refOf)));
  people.delete(OWNER);
  return (b) =>
    refs.has(b.unit.id) ||
    b.messages.some((m) => refs.has(sourceRefOf(b.unit.source, m.id))) ||
    b.unit.people.some((p) => people.has(refOf(p)));
}

/**
 * Stage 0's to-do items: his open ones no matter holds (as a step or a source, or by the record it was made from) and
 * not screened under these rules, each one item (its key, its words): every to-do item gets the attention judgment.
 */
export function todoItemBatchOf(
  items: readonly LedgerTodoItem[],
  matters: readonly AttentionMatter[],
  seen: Readonly<SeenMap>
): AttentionBatchItem[] {
  const held = new Set(
    matters.flatMap((m) => [
      ...m.steps.map((s) => s.ref),
      ...m.sources.map((s) => s.sourceRef),
    ])
  );
  return items
    .filter(
      (it) =>
        isOpenTodoItem(it) &&
        !held.has(it.key) &&
        !(it.ref && held.has(it.ref)) &&
        !(it.key in seen)
    )
    .map((it) => {
      const f = it.fields;
      const said = [
        `To-do item: ${String(f.title ?? "")}`,
        ...(f.notes ? [`notes: ${String(f.notes)}`] : []),
        ...(f.due ? [`due: ${String(f.due)}`] : []),
        ...(f.urgent ? ["urgent"] : []),
      ];
      return {
        at: it.at,
        channel: "todo_item",
        people: [],
        sourceRef: it.key,
        text: said.join("; "),
      };
    });
}

/** His `catch` rules in force whose 14-day re-check is not done yet (`CATCH_DONE` in the seen map at `seenPath`). */
export function catchRulesUncheckedOf(
  now = clock(),
  seenPath = DEFAULT_SEEN_PATH
): string[] {
  const seen = readSeen(seenPath, now, "");
  return attentionRulesNow(now)
    .filter((r) => r.effect === "catch" && !(`${CATCH_DONE}${r.id}` in seen))
    .map((r) => r.id);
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
  isHeld: (b: Built) => boolean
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
  const due = arrivalsDue(evidence, { isHeld, ownerNames, read: readSet }, now);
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
      // A line an earlier tick screened stays out; its unit waits for the rest (`itemRefs`) before its keys are seen.
      if (ref in seen) {
        continue;
      }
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

/** Writes the seen map with the re-checks `checked` done, when any. */
function writeSeenIfChecked(
  path: string,
  seen: SeenMap,
  checked: Record<string, string>
) {
  if (Object.keys(checked).length > 0) {
    writeWhole(path, `${JSON.stringify({ ...seen, ...checked }, null, 2)}\n`);
  }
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
 * One chunk through both stages, its revisions appended. Seen once screened out, once anything applied or nothing
 * was refused, or once out of tries.
 */
async function screenChunk(
  chunk: AttentionBatchItem[],
  file: string,
  refOf: (ref: string) => string,
  opts: {
    filterAsk?: FilterAsk;
    now: Date;
    observerAsk?: ObserverAsk;
    readers?: ObserverReaders;
  }
): Promise<{ applied: number; isSeen: boolean; reviewed: boolean }> {
  // Read again per chunk: the previous chunk's revisions are what this one must see.
  const all = readAttentionMatters(deletionsNow(), refOf, file);
  const filter = await filterAttentionBatch(chunk, all, {
    ask: opts.filterAsk,
    now: opts.now,
    refOf,
  });
  if (!filter.review) {
    return { applied: 0, isSeen: true, reviewed: false };
  }
  const res = await observeAttention(
    {
      items: chunk,
      lookup: all,
      matters: relevantMattersOf(chunk, all, opts.now),
    },
    { ask: opts.observerAsk, now: opts.now, readers: opts.readers }
  );
  for (const next of res.applied) {
    appendAttentionMatter(next, file);
  }
  const isSeen =
    res.applied.length > 0 || res.rejected.length === 0 || isOutOfTries(chunk);
  return { applied: res.applied.length, isSeen, reviewed: true };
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
    /** The `catch` rules whose 14-day re-check this pass makes (`evidence` then holds the last 14 days). */
    recheck?: readonly string[];
    seenPath?: string;
    /** His to-do items (default: the ledger's). */
    todoItems?: readonly LedgerTodoItem[];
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
  const matters = readAttentionMatters(deletionsNow(), people.refOf, file);
  const { candidates, items: chatItems } = collectChatItems(
    evidence,
    people,
    seen,
    now,
    isHeldByOpenMatterOf(matters, people.refOf)
  );
  const voiceItems = await collectVoiceItems(
    evidence.voice,
    people,
    seen,
    dayNow(now),
    opts.spoken ?? ((t, convs) => turnLines(t, convs, people.resolve))
  );
  const todoItems = todoItemBatchOf(
    opts.todoItems ?? [...todoItemsOf(readLedger()).values()],
    matters,
    seen
  );
  // Today's first: a re-check's older days never hold back what arrives now.
  const today = dayNow(now);
  const all = [...chatItems, ...voiceItems, ...todoItems];
  const items = [
    ...all.filter((i) => localDate(i.at) >= today),
    ...all.filter((i) => localDate(i.at) < today),
  ];
  const chunks = chunksOf(items);
  const stamp = `${now.toISOString()} ${print}`;
  // A re-check is done once one pass reaches every item it holds.
  const checked = Object.fromEntries(
    chunks.length <= MAX_CHUNKS_PER_TICK
      ? (opts.recheck ?? []).map((id) => [`${CATCH_DONE}${id}`, stamp])
      : []
  );
  if (items.length === 0) {
    writeSeenIfChecked(seenPath, seen, checked);
    return { applied: 0, appointmentReads: 0, items: 0, reviewed: false };
  }

  const nextSeen: SeenMap = { ...seen, ...checked };
  let applied = 0;
  let reviewed = false;
  for (const chunk of chunks.slice(0, MAX_CHUNKS_PER_TICK)) {
    // biome-ignore lint/performance/noAwaitInLoops: chunks run in order, each seeing the last one's revisions
    const res = await screenChunk(chunk, file, people.refOf, { ...opts, now });
    applied += res.applied;
    reviewed ||= res.reviewed;
    if (res.isSeen) {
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
