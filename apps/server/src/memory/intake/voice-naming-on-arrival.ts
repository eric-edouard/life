import { clock } from "../../core/clock";
import { CONVERSATION_ENDS_AFTER } from "../../core/quiet";
import { isModelProviderReachable } from "../../models/llm";
import { VOICE_NAMING_READ } from "../../records/model-analysis-result";
import type { NamingQueueItem } from "../../voice-server/voice-server-speakers";
import {
  readNamingQueue,
  voiceKey,
} from "../../voice-server/voice-server-speakers";
import type { VoiceTurn } from "../../voice-server/voice-turns";
import { turnRef } from "../../voice-server/voice-turns";
import { wordsOf } from "../pages/page-format";
import { exchangesOf } from "../people/exchanges";
import type { People } from "../people/read-people";
import { READS, readRepliesSince } from "../people/read-replies";
import type { SpokenPart, SpokenTurn } from "../people/spoken-conversations";
import { readSpokenParts } from "../people/spoken-conversations";
import type {
  ShownClipsForQueueOf,
  ShownClipsOf,
} from "../people/voice-naming";
import {
  readVoiceNamingWork,
  recordingJobOf,
  voiceNaming,
} from "../people/voice-naming";
import { readCallsToday } from "../runs/run-log";
import { isLocked } from "../store/memory-lock";
import { READ_REPLIES } from "../store/memory-paths";
import type { Built } from "../units/units";
import { voiceOfKey } from "../units/voice-units";

/** What arrival intake reads of voice from one read-only pass over the watcher's store (`readRecentVoice`). */
export interface RecentVoice {
  built: Built[];
  /** The conversations the voice server has closed (`closedConversations`). */
  closed: ReadonlySet<string>;
  /** Each unit's turns, by unit id: who spoke and when, as the same read saw them. */
  turns: ReadonlyMap<string, VoiceTurn[]>;
}

// The voice naming on arrival (docs/glossary.md, "voice naming"): the watcher's daytime pass of the night's voice naming,
// his yes of 21 Nov 2026 to a third daytime model step. It asks during a conversation (a voice group said
// `LIVE_GROUP_WORDS`) or once the voice server closed it, never before a meeting, and asks and stores exactly as the night does.

const { prompt: PROMPT } = READS.voice_naming;

/** A voice group asks to be named during its conversation once it said this many words there (his word of 21 Nov 2026: during or after a meeting, never before). */
export const LIVE_GROUP_WORDS = 150;
/** The most voice naming calls on his day, the night's included: a runaway guard for the day's step. */
export const NAMINGS_A_DAY = 50;

/** The spoken conversations of the watcher's voice read, cut as the night cuts them (`exchangesOf`), each with whether the voice server closed every one of its conversations. */
export function recentConversationsOf(voice: RecentVoice) {
  const turns: SpokenTurn[] = voice.built
    .flatMap((b) =>
      (voice.turns.get(b.unit.id) ?? []).map((t) => ({
        ...t,
        conversation: b.unit.key,
      }))
    )
    .toSorted(
      (a, b) =>
        a.at.localeCompare(b.at) ||
        a.jobId.localeCompare(b.jobId) ||
        a.turnIndex - b.turnIndex
    );
  return exchangesOf(turns, CONVERSATION_ENDS_AFTER).map((c) => ({
    closed: c.every((t) => voice.closed.has(t.conversation)),
    // Its first and last turns: a conversation joined by later speech is another.
    ref: [c[0], c.at(-1)]
      .map((t) => turnRef(t?.jobId ?? "", t?.turnIndex ?? 0, t?.at ?? ""))
      .join(" "),
    turns: c,
  }));
}

/**
 * Whether a conversation still under way asks a naming read now: a voice group (a queue item) said `LIVE_GROUP_WORDS`
 * or more in it, and no stored naming line holds a turn of that group's voices (`asked`, `voiceOfKey` of its keys).
 */
export function isGroupDue(
  parts: SpokenPart[],
  queue: readonly NamingQueueItem[],
  asked: ReadonlySet<string>
) {
  const words = new Map<string, number>();
  for (const p of parts) {
    for (const [n, v] of p.voices.entries()) {
      const key = voiceKey(recordingJobOf(p.keys[n] ?? ""), v.label);
      words.set(key, (words.get(key) ?? 0) + wordsOf(v.text));
    }
  }
  return queue.some((item) => {
    const here = item.voices
      .map((v) => voiceKey(v.jobId, v.speakerLabel))
      .filter((k) => words.has(k));
    return (
      here.reduce((n, k) => n + (words.get(k) ?? 0), 0) >= LIVE_GROUP_WORDS &&
      !here.some((k) => asked.has(k))
    );
  });
}

/** What the pass reads and calls outside memory, one place so a test injects each (the watcher passes none). */
const OUTSIDE = {
  callsToday: readCallsToday,
  isModelProviderReachable,
  queue: readNamingQueue,
  spoken: readSpokenParts,
  voiceNaming,
  work: readVoiceNamingWork,
};
export type Outside = typeof OUTSIDE;

/**
 * The day's voice naming (his yes of 21 Nov 2026 to a third daytime model step), on the watcher's voice read: a
 * conversation holding a voice group (`held` already requires a queued voice, which is always worth naming) is read
 * when the voice server closed it (once per process: `examined`, its first turn's ref), or, still under way, when a
 * group is due (`isGroupDue`). Asked and stored exactly as the night's (`readVoiceNamingWork`, `voiceNaming`), within
 * `NAMINGS_A_DAY`; skipped while a run holds the memory lock. The night reads what this missed. Returns the calls made.
 */
export async function nameVoicesOnArrival(
  voice: RecentVoice,
  people: People,
  examined: Set<string>,
  {
    shownClipsForQueue,
    shownClipsOf,
  }: {
    shownClipsForQueue?: ShownClipsForQueueOf;
    shownClipsOf: ShownClipsOf;
  },
  where = READ_REPLIES,
  outside: Partial<Outside> = {}
) {
  const o = { ...OUTSIDE, ...outside };
  const recent = recentConversationsOf(voice);
  // Only conversations still read: the set never outgrows the voice read.
  for (const ref of examined) {
    if (!recent.some((c) => c.ref === ref)) {
      examined.delete(ref);
    }
  }
  const pending = recent.filter((c) => !examined.has(c.ref));
  if (pending.length === 0) {
    return 0;
  }
  const queue = await o.queue(
    new Set(pending.flatMap((c) => c.turns.map((t) => t.jobId)))
  );
  const jobs = new Set(queue.flatMap((i) => i.voices.map((v) => v.jobId)));
  const held = pending.filter((c) => c.turns.some((t) => jobs.has(t.jobId)));
  if (held.length === 0) {
    return 0;
  }
  const asked = new Set(
    readRepliesSince(held[0]?.turns[0]?.at ?? "", VOICE_NAMING_READ, where)
      .flatMap((l) => l.messages)
      .filter((k) => k.includes(" voice:"))
      .map(voiceOfKey)
  );
  const due: SpokenPart[][] = [];
  const dueRefs: string[] = [];
  // Closed conversations read whole this pass: examined only once the pass ends, not when a cap, the lock or a failure stops it.
  const closing = held.filter((c) => c.closed).map((c) => c.ref);
  const finish = (calls: number, extra: readonly string[] = []) => {
    for (const ref of [...closing, ...extra]) {
      examined.add(ref);
    }
    return calls;
  };
  const readAt = clock();
  for (const c of held) {
    const parts = await o.spoken(c.turns, people);
    if (!(parts.length > 0 && (c.closed || isGroupDue(parts, queue, asked)))) {
      continue;
    }
    due.push(parts);
    dueRefs.push(c.ref);
  }
  if (due.length === 0) {
    return finish(0);
  }
  const left = NAMINGS_A_DAY - (await o.callsToday([PROMPT]));
  if (left <= 0 || !(await o.isModelProviderReachable())) {
    return 0;
  }
  const work = await o.work(
    { parts: due, readAt },
    people,
    { shownClipsForQueue, shownClipsOf },
    where
  );
  if (work.asked.length === 0) {
    // Nothing to ask for these conversations as they stand (e.g., already read): mark examined so open ones don't re-poll every tick.
    return finish(0, dueRefs);
  }
  if (isLocked()) {
    return 0;
  }
  return finish((await o.voiceNaming(work, left, where)).calls);
}
