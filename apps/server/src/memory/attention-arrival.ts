import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY } from "../core/clock";
import { writeWhole } from "../core/files";
import { isOn } from "../core/outputs";
import { LIFE_STATE_DIR } from "../core/paths";
import { isOnline } from "../models/llm";
import { ARRIVAL_APPOINTMENT_READ } from "../records/read-reply";
import { eventKey } from "../records/source";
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
// and closed-voice items into `AttentionBatchItem[]`, runs Stage 1 (`filterAttentionBatch`) ->
// Stage 2 (`observeAttention`), persists validated revisions via single-line `appendAttentionMatter`
// (never holding `memory-lock.ts`), and preserves real-time `arrival_appointment` calendar sync.

const SEEN_RETENTION_MS = 7 * DAY;
const DEFAULT_SEEN_PATH = join(LIFE_STATE_DIR, "watch", "attention-seen.json");

type SeenMap = Record<string, string>;

function readSeen(path: string, now: Date): SeenMap {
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
      if (typeof v === "string" && Date.parse(v) >= cutoff) {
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

function persistSeen(
  seenPath: string,
  seen: SeenMap,
  items: readonly AttentionBatchItem[],
  candidates: readonly AppointmentCandidate[],
  now: Date
) {
  const nextSeen: SeenMap = { ...seen };
  const stamp = now.toISOString();
  for (const item of items) {
    nextSeen[item.sourceRef] = stamp;
  }
  for (const c of candidates) {
    for (const k of c.keys) {
      nextSeen[k] = stamp;
    }
  }
  writeWhole(seenPath, `${JSON.stringify(nextSeen, null, 2)}\n`);
}

export interface ArrivalAttentionResult {
  applied: number;
  appointmentReads: number;
  items: number;
  reviewed: boolean;
}

/**
 * Runs one real-time attention pass over today's gathered chat/mail/voice arrivals.
 * Persists seen keys only after Stage 1 (+ Stage 2 when triggered) completes cleanly,
 * so offline or failed runs retry on the next watcher tick.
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
  const seen = readSeen(seenPath, now);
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

  const openMatters = readAttentionMatters(deletionsNow(), people.refOf, file);
  const filter = await filterAttentionBatch(items, openMatters, {
    ask: opts.filterAsk,
    now,
    refOf: people.refOf,
  });

  let applied = 0;
  let appointmentReads = 0;
  let allRejected = false;
  if (filter.review) {
    const res = await observeAttention(
      { items, matters: openMatters },
      { ask: opts.observerAsk, now, readers: opts.readers }
    );
    for (const next of res.applied) {
      appendAttentionMatter(next, file);
      applied += 1;
    }
    allRejected = res.applied.length === 0 && res.rejected.length > 0;
  }
  if (opts.appointments !== false && candidates.length > 0) {
    appointmentReads = await runAppointmentReads(
      candidates,
      opts.where ?? READ_REPLIES
    );
  }

  if (!allRejected) {
    persistSeen(seenPath, seen, items, candidates, now);
  }

  return {
    applied,
    appointmentReads,
    items: items.length,
    reviewed: filter.review,
  };
}
