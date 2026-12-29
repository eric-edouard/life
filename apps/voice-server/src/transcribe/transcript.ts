// A conversation's transcript as intelligence, search and the feed read it: the turns
// starting in its range (the one rule), with one name per speaker, minus media and quiet ranges.

import type { Db } from "@voice/db";
import type {
  JobMap,
  Turn,
  TurnRef,
  TurnWord,
  transcriptionJobs,
  turns as turnRows,
  Word,
} from "@voice/db/schema";

import { startsOf } from "../shared/index";
import {
  overlapsWake,
  assignmentsByJob,
  earliestBusyCapture,
  jobTurns,
  quietForTurns,
  readConversation,
  speakerOf,
  turnsIn,
  voiceId,
} from "../store/index";
import type { quietIn, WakeMark } from "../store/index";
import { textOf } from "./provider-transcript";

// Capture instant (epoch ms) of a prepared-audio position. A position before an interval's start
// (in a separator) moves forward to it, as the client's TimeMap rounds turn starts. Cases both
// read: fixtures/time-map.json.
export function captureMillis(map: JobMap, preparedSeconds: number) {
  const position = Math.round(preparedSeconds * 1000);
  const starts = startsOf(map);
  const i = map.segments.findIndex(
    ([from, to], k) => position < (starts[k] ?? 0) + to - from
  );
  const [start = 0] = map.segments[i] ?? [];
  return i === -1
    ? null
    : Math.round(start + Math.max(0, position - (starts[i] ?? 0)));
}

// The kept interval holding capture instant `at` (epoch ms): where it ends, and where `at` plays in
// the prepared audio (ms), `captureMillis` the other way. Null outside the kept intervals.
export function keptAt(map: JobMap, at: number) {
  const i = map.segments.findIndex(([from, to]) => from <= at && at < to);
  const [start = 0, end = 0] = map.segments[i] ?? [];
  return i === -1
    ? null
    : { end, prepared: (startsOf(map)[i] ?? 0) + at - start };
}

// Prepared-audio offset (ms) for a capture instant, clamping inclusive segment ends and silence gaps
// to the nearest kept boundary so every visible word in a multi-segment turn stays timed.
export function preparedMillisOf(
  map: JobMap,
  at: number,
  edge: "start" | "end"
): number | null {
  const { segments } = map;
  if (segments.length === 0) {
    return null;
  }
  const starts = startsOf(map);
  for (let i = 0; i < segments.length; i += 1) {
    const [from, to] = segments[i] ?? [0, 0];
    const begins = starts[i] ?? 0;
    if (at >= from && at <= to) {
      return begins + (at - from);
    }
    if (at < from) {
      if (i === 0 || edge === "start") {
        return begins;
      }
      const [prevFrom, prevTo] = segments[i - 1] ?? [0, 0];
      return (starts[i - 1] ?? 0) + (prevTo - prevFrom);
    }
  }
  const last = segments.length - 1;
  const [lastFrom, lastTo] = segments[last] ?? [0, 0];
  return (starts[last] ?? 0) + (lastTo - lastFrom);
}

// One turn's audio span and per-word read-along timings in its job's prepared audio, matching `GET /turns/clip`.
export function conversationTurnAudio(
  turn: Pick<LoadedTurn, "endSeconds" | "ref" | "startSeconds" | "words">,
  map: JobMap | null
): {
  audio: { end: number; jobId: string; start: number } | null;
  words: [number, number, number][];
} {
  if (map === null || map.segments.length === 0) {
    return { audio: null, words: [] };
  }
  if (turn.words.length === 0) {
    const startMs = preparedMillisOf(map, turn.startSeconds * 1000, "start");
    const endMs = preparedMillisOf(map, turn.endSeconds * 1000, "end");
    if (startMs === null || endMs === null || endMs <= startMs) {
      return { audio: null, words: [] };
    }
    return {
      audio: {
        end: endMs / 1000,
        jobId: turn.ref.jobId,
        start: startMs / 1000,
      },
      words: [],
    };
  }
  const mapped: { end: number; len: number; start: number }[] = [];
  for (let i = 0; i < turn.words.length; i += 1) {
    const w = turn.words[i];
    if (!w) continue;
    const wStart = preparedMillisOf(map, w.start, "start");
    const wEndRaw = preparedMillisOf(map, w.end, "end");
    if (wStart === null || wEndRaw === null) {
      return { audio: null, words: [] };
    }
    const wEnd = Math.max(wStart, wEndRaw);
    mapped.push({
      end: wEnd,
      len: (i === 0 ? 0 : w.spacing.length) + w.text.length,
      start: wStart,
    });
  }
  const first = mapped[0];
  const last = mapped.at(-1);
  if (!(first && last) || last.end <= first.start) {
    return { audio: null, words: [] };
  }
  const origin = first.start;
  return {
    audio: {
      end: last.end / 1000,
      jobId: turn.ref.jobId,
      start: origin / 1000,
    },
    words: mapped.map((w): [number, number, number] => [
      Math.round(w.start - origin),
      Math.round(w.end - origin),
      w.len,
    ]),
  };
}

// The marked job's wake clip in its own block seconds: from the greeting's start (clamped to the
// first overlapping kept segment if detector start leads VAD by a few ms) to the block's end, so
// speech before the greeting stays outside it. Null when the mark doesn't overlap its kept audio.
export function wakeClipOf(
  job: Pick<
    typeof transcriptionJobs.$inferSelect,
    "map" | "preparedDurationSeconds" | "sourceId"
  >,
  mark: WakeMark
) {
  if (job.sourceId !== mark.sourceId || !job.map) {
    return null;
  }
  const seg = job.map.segments.find(([from, to]) =>
    overlapsWake(from, to, mark)
  );
  if (!seg) {
    return null;
  }
  const kept = keptAt(job.map, Math.max(mark.start, seg[0]));
  return kept
    ? { end: job.preparedDurationSeconds, start: kept.prepared / 1000 }
    : null;
}

/** Immediately preceding visible turn in the same conversation (`naming-clips.ts`). IDs only; clients resolve display labels. */
export interface TurnBefore {
  at: string;
  jobId: string;
  personId: string | null;
  text: string;
  turnIndex: number;
}

/** Maximum silence gap (seconds) between a preceding turn and a clip turn for `before` to stay relevant. */
const MAX_BEFORE_GAP_SECONDS = 45;

// One transcript turn as intelligence and search read it.
export interface LoadedTurn {
  // How its speaker assignment was made: owner answer, automatic recognition, or none.
  basis?: "owner" | "recognized" | null;
  // Capture instant of its end (ISO).
  endedAt: string | null;
  // Its end in capture time, in seconds since the epoch.
  endSeconds: number;
  languageCode: string;
  // The person the owner named for it, if any.
  person: { id: string; name: string } | null;
  ref: TurnRef;
  // What every reader calls its speaker (`speakerName`).
  speaker: string;
  // The transcript's own label (speaker_0), null when unlabeled; a voice is its job and label.
  speakerLabel: string | null;
  startSeconds: number;
  text: string;
  // Its words as kept, in capture time: `text` rebuilt from them.
  words: TurnWord[];
}

// Each word as the phone lights it while it plays: [start, end] in ms from `from`, and its length
// in the text (UTF-16, with the spacing before it but the first's): `textOf(words)` piece by piece.
export const timedWords = (words: TurnWord[], from: number) =>
  words.map((w, i): [number, number, number] => [
    w.start - from,
    w.end - from,
    (i === 0 ? 0 : w.spacing.length) + w.text.length,
  ]);

/** The one visible-word rule shared by the feed, recording cuts, and conversation transcripts. */
function visibleWords(
  turn: typeof turnRows.$inferSelect,
  media: boolean,
  quiet: ReturnType<typeof quietIn>
) {
  const kept = media
    ? null
    : keptWords(turn.words, turn.startAt.getTime(), quiet);
  if (!kept) {
    return null;
  }
  return {
    kept,
    text: kept.length ? textOf(kept) : turn.text,
  };
}

/** A turn's visible text and word timings, as the feed and a recording cut read them. */
export function shownWords(
  turn: typeof turnRows.$inferSelect,
  media: boolean,
  quiet: ReturnType<typeof quietIn>
) {
  const visible = visibleWords(turn, media, quiet);
  if (!visible) {
    return { text: "", words: [] };
  }
  return {
    text: visible.text,
    words: timedWords(visible.kept, turn.startAt.getTime()),
  };
}

/** Full capture timings for one job, keyed by the original transcript turn index. */
export function captureWordsOfJob(db: Db, jobId: string) {
  const turns = jobTurns(db, jobId);
  if (!turns.length) {
    return null;
  }
  const quiet = quietForTurns(db, turns);
  const assignments = assignmentsByJob(db, [jobId]).get(jobId);
  return new Map(
    turns.map((turn) => [
      turn.turnIndex,
      {
        at: turn.startAt.toISOString(),
        ...shownWords(
          turn,
          speakerOf(assignments, turn.speakerLabel, turn.turnIndex)?.status ===
            "media",
          quiet(turn)
        ),
      },
    ])
  );
}

// The one name of a speaker, in transcripts, the feed and summaries alike: the person's (the
// owner's too), else "Speaker N", the conversation's voices without a person numbered in order of
// first appearance.
function speakerNames(
  turns: {
    person: { name: string } | null;
    ref: { jobId: string };
    speakerLabel: string | null;
  }[]
) {
  const numbered = new Map<string, string>();
  for (const t of turns) {
    const key = voiceId(t.ref.jobId, t.speakerLabel);
    if (!(t.person || numbered.has(key))) {
      numbered.set(key, `Speaker ${numbered.size + 1}`);
    }
  }
  return (t: (typeof turns)[number]) =>
    t.person?.name ??
    numbered.get(voiceId(t.ref.jobId, t.speakerLabel)) ??
    "Speaker";
}

// The conversation's turns in order: those that start inside its range, with owner-assigned
// speaker names. Turns the owner marked as media (a video, TV) and words inside quiet ranges
// (dictation, playback) are left out of everything built on this: summaries, search, the feed.
// `pendingFrom` is where the first job over it still to transcribe starts: the words before it are
// all there. Null for an unknown conversation.
export function loadTurns(db: Db, conversationId: string) {
  const conversation = readConversation(db, conversationId);
  if (!conversation) {
    return null;
  }
  const { captureEndedAt: end, captureStartedAt: start } = conversation;
  const rows = turnsIn(db, conversation);
  const [first] = earliestBusyCapture(db, conversation);
  const quiet = quietForTurns(db, rows);
  const assigned = assignmentsByJob(
    db,
    rows.map((t) => t.jobId)
  );
  const shown = rows.flatMap((t) => {
    const assignedTo = speakerOf(
      assigned.get(t.jobId),
      t.speakerLabel,
      t.turnIndex
    );
    const visible = visibleWords(t, assignedTo?.status === "media", quiet(t));
    if (!visible) {
      return [];
    }
    const { kept, text } = visible;
    const from = kept[0]?.start ?? t.startAt.getTime();
    const to = kept.at(-1)?.end ?? t.endAt.getTime();
    return [
      {
        basis: assignedTo?.source ?? null,
        endedAt: new Date(to).toISOString(),
        endSeconds: to / 1000,
        languageCode: t.language,
        person: personOf(assignedTo),
        ref: {
          capturedAt: new Date(from).toISOString(),
          jobId: t.jobId,
          turnIndex: t.turnIndex,
        },
        speakerLabel: t.speakerLabel,
        startSeconds: from / 1000,
        text,
        words: kept,
      },
    ];
  });
  const nameOf = speakerNames(shown);
  const loaded: LoadedTurn[] = shown.map((t) => ({ ...t, speaker: nameOf(t) }));
  return {
    languages: [...new Set(loaded.map((t) => t.languageCode))],
    ownerTitle: conversation.ownerTitle,
    pendingFrom: first?.at?.getTime() ?? null,
    // Its capture range (epoch ms).
    range: [start.getTime(), end.getTime()] as const,
    turns: loaded,
  };
}

function isSameBeforeSpeaker(
  t: ReturnType<typeof turnsIn>[number],
  prev: ReturnType<typeof turnsIn>[number],
  curPerson: ReturnType<typeof personOf>,
  prevPerson: ReturnType<typeof personOf>
): boolean {
  const isSameSpeakerLabel =
    prev.jobId === t.jobId &&
    prev.speakerLabel !== null &&
    prev.speakerLabel === t.speakerLabel;
  const isSamePerson =
    curPerson !== null && prevPerson !== null && curPerson.id === prevPerson.id;
  return isSameSpeakerLabel || isSamePerson;
}

function turnBeforeOf(
  t: ReturnType<typeof turnsIn>[number],
  prev: ReturnType<typeof turnsIn>[number],
  assigned: ReturnType<typeof assignmentsByJob>,
  quiet: ReturnType<typeof quietForTurns>
): TurnBefore | null {
  const curAssigned = speakerOf(
    assigned.get(t.jobId),
    t.speakerLabel,
    t.turnIndex
  );
  const prevAssigned = speakerOf(
    assigned.get(prev.jobId),
    prev.speakerLabel,
    prev.turnIndex
  );
  const curVisible = visibleWords(t, curAssigned?.status === "media", quiet(t));
  const prevVisible = visibleWords(
    prev,
    prevAssigned?.status === "media",
    quiet(prev)
  );
  if (
    curVisible === null ||
    prevVisible === null ||
    prevVisible.text.trim() === ""
  ) {
    return null;
  }
  const curPerson = personOf(curAssigned);
  const prevPerson = personOf(prevAssigned);
  if (isSameBeforeSpeaker(t, prev, curPerson, prevPerson)) {
    return null;
  }
  const curStartMs = curVisible.kept[0]?.start ?? t.startAt.getTime();
  const prevStartMs = prevVisible.kept[0]?.start ?? prev.startAt.getTime();
  const prevEndMs = prevVisible.kept.at(-1)?.end ?? prev.endAt.getTime();
  if ((curStartMs - prevEndMs) / 1000 > MAX_BEFORE_GAP_SECONDS) {
    return null;
  }
  return {
    at: new Date(prevStartMs).toISOString(),
    jobId: prev.jobId,
    personId: prevPerson?.id ?? null,
    text: prevVisible.text,
    turnIndex: prev.turnIndex,
  };
}

/**
 * Computes the immediately preceding visible turn (`TurnBefore`) for each turn in a conversation,
 * called only by clip readers (`naming-clips.ts`), never by every `loadTurns`.
 * Omits `before` when there is no preceding turn, when the preceding raw turn is media/TV or quiet-hidden
 * (never skipping over hidden speech), when it is the same voice/person as the clip, or when the silence gap exceeds 45 s.
 */
export function readConversationBefores(
  db: Db,
  conversationId: string
): Map<string, TurnBefore> {
  const out = new Map<string, TurnBefore>();
  const conversation = readConversation(db, conversationId);
  if (!conversation) {
    return out;
  }
  const rows = turnsIn(db, conversation);
  if (rows.length < 2) {
    return out;
  }
  const quiet = quietForTurns(db, rows);
  const assigned = assignmentsByJob(
    db,
    rows.map((t) => t.jobId)
  );
  for (let i = 1; i < rows.length; i += 1) {
    const t = rows[i];
    const prev = rows[i - 1];
    if (!(t && prev)) {
      continue;
    }
    const before = turnBeforeOf(t, prev, assigned, quiet);
    if (before) {
      out.set(`${t.jobId}:${t.turnIndex}`, before);
    }
  }
  return out;
}

// The one hiding rule (summaries, search, the feed): a word that starts inside a quiet
// range is the owner dictating to the Mac and goes; a turn without words goes by its own start.
// `at` places a start in capture time (epoch ms; null: unplaced, kept). Returns `words` itself
// when nothing goes, null when everything does.
export function keptWords<W extends { start: number }>(
  words: W[],
  turnStart: number,
  quiet: (readonly [number, number])[],
  at: (start: number) => number | null = (start) => start
): W[] | null {
  const isQuiet = (start: number) => {
    const t = at(start);
    return t !== null && quiet.some(([from, to]) => from <= t && t < to);
  };
  if (words.length === 0) {
    return isQuiet(turnStart) ? null : words;
  }
  const kept = words.filter((w) => !isQuiet(w.start));
  if (kept.length === words.length) {
    return words;
  }
  return kept.length > 0 ? kept : null;
}

// The words of a turn: its speaker's, inside its span.
export const ownWords = (turn: Turn, words: Word[]) =>
  words.filter(
    (w) =>
      w.speakerId === turn.speakerId &&
      w.start >= turn.start &&
      w.end <= turn.end
  );

// The person the owner named in an assignment, if any.
export const personOf = (
  assigned:
    | { personId: string | null; personName: string | null; status: string }
    | undefined
) =>
  assigned?.status === "person" && assigned.personId && assigned.personName
    ? { id: assigned.personId, name: assigned.personName }
    : null;
