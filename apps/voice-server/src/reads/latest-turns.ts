// What was heard last, for the phone's Pendant page (`GET /turns/latest`): a bounded window of the newest passages,
// each one job's turns in the order spoken, and how far each voice got. A passing view, never stored or logged.

import { clock, DAY } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import type { QueueCache } from "../naming/index";
import { RECOGNITION } from "../speakers/index";
import type { Assignment } from "../store/index";
import {
  heldSpeech,
  listenedAtOf,
  newestTurns,
  quietForTurns,
  RECENT_TURNS,
  readJobAssignments,
  readPeopleByIds,
  speakerOf,
  voiceId,
} from "../store/index";
import { shownWords } from "../transcribe/index";

// The window: whole passages, newest first, until this many turns, none older than a day. `RECENT_TURNS` are read to
// fill it: hidden ones don't count, and the passage that limit cuts is left out.
const LATEST_TURNS = 40;

type TurnRow = ReturnType<typeof newestTurns>[number];

// How far the server got with a passage's voices: it listens to a whole job at once.
export const listeningStates = [
  "done",
  "identifying",
  "off",
  "waiting",
] as const;
type Listening = (typeof listeningStates)[number];

export interface Sampler {
  // Whether this job's voices are being listened to now.
  isListeningTo: (jobId: string) => boolean;
  // Whether recognition runs at all.
  isOn: () => boolean;
}

// The newest passages of the last day that have words to show, newest first.
function newestPassages(db: Db) {
  const now = clock();
  const rows = newestTurns(
    db,
    [new Date(now.getTime() - DAY), now],
    RECENT_TURNS
  ).toReversed();
  const quiet = quietForTurns(db, rows);
  const byJob = Map.groupBy(rows, (t) => t.jobId);
  // The oldest job may have turns past the limit.
  const cut = rows.length === RECENT_TURNS ? rows[0]?.jobId : undefined;
  const assigned = Map.groupBy(
    readJobAssignments(db, [...byJob.keys()]),
    (a) => a.jobId
  );
  const passages = [...byJob]
    .filter(([jobId]) => jobId !== cut)
    .map(([jobId, all]) => ({
      all,
      jobId,
      turns: all.flatMap((turn) => {
        const row = speakerOf(
          assigned.get(jobId),
          turn.speakerLabel,
          turn.turnIndex
        );
        const { text } = shownWords(turn, row?.status === "media", quiet);
        return text.trim() ? [{ row, text, turn }] : [];
      }),
    }))
    .filter((p) => p.turns.length > 0)
    .sort((a, b) => startOf(b) - startOf(a));
  let count = 0;
  return passages.filter((p) => {
    const fits = count < LATEST_TURNS;
    count += p.turns.length;
    return fits;
  });
}
export const voiceStates = [
  "guess",
  "named",
  "pending",
  "recognized",
  "too_short",
  "unmatched",
] as const;
const startOf = (p: { turns: { turn: TurnRow }[] }) =>
  p.turns[0]?.turn.startAt.getTime() ?? 0;

const secondsOf = (turns: TurnRow[], label: string) =>
  turns
    .filter((t) => t.speakerLabel === label)
    .reduce((sum, t) => sum + (t.endAt.getTime() - t.startAt.getTime()), 0) /
  1000;

export function latestPassages(
  db: Db,
  sampler: Sampler,
  likeness: QueueCache["likeness"]
) {
  const passages = newestPassages(db);
  const listened = listenedAtOf(
    db,
    passages.map((p) => p.jobId)
  );
  const listening = (jobId: string): Listening => {
    if (listened.get(jobId)) {
      return "done";
    }
    if (sampler.isListeningTo(jobId)) {
      return "identifying";
    }
    return sampler.isOn() ? "waiting" : "off";
  };
  // Nobody named, by him or by sound, and he was not asked: only these take a guess. Never a turn with a row of its own,
  // which recognition set apart from its label: the guess is the label's.
  const isOpen = (row: Assignment | undefined, label: string | null) =>
    label !== null &&
    typeof row?.turnIndex !== "number" &&
    !row?.personId &&
    row?.source !== "owner" &&
    row?.status !== "stranger" &&
    !row?.mixed;
  const isAsked = passages.some((p) =>
    p.turns.some(
      ({ row, turn }) => listened.get(p.jobId) && isOpen(row, turn.speakerLabel)
    )
  );
  const likes = new Map(
    (isAsked ? likeness() : []).map((like) => [like.voice, like])
  );
  const likeOf = (jobId: string, label: string | null) =>
    likes.get(voiceId(jobId, label));
  const people = new Map(
    readPeopleByIds(db, [
      ...new Set(
        passages.flatMap((p) =>
          p.turns.flatMap(
            ({ row, turn }) =>
              row?.personId ??
              likeOf(p.jobId, turn.speakerLabel)?.personId ??
              []
          )
        )
      ),
    ]).map((p) => [p.id, p])
  );
  // First that applies. His own answer always wins, so a voice he left unnamed is never guessed.
  const speaker = (
    all: TurnRow[],
    turn: TurnRow,
    row: Assignment | undefined
  ) => {
    const voice =
      row?.personId ??
      row?.candidateId ??
      voiceId(turn.jobId, turn.speakerLabel);
    const named = people.get(row?.personId ?? "");
    if (named) {
      // His own answer carries no score: it is named, not recognized.
      const how =
        row?.source === "owner"
          ? { match: null, state: "named" as const }
          : { match: row?.score ?? null, state: "recognized" as const };
      return { isOwner: named.isOwner, name: named.name, voice, ...how };
    }
    const nobody = { isOwner: false, match: null, name: null, voice };
    if (!isOpen(row, turn.speakerLabel)) {
      return { ...nobody, state: "unmatched" as const };
    }
    if (!listened.get(turn.jobId)) {
      return { ...nobody, state: "pending" as const };
    }
    const like = likeOf(turn.jobId, turn.speakerLabel);
    const guess = people.get(like?.personId ?? "");
    if (like && guess) {
      return {
        isOwner: guess.isOwner,
        match: like.score,
        name: guess.name,
        state: "guess" as const,
        voice,
      };
    }
    const isShort =
      secondsOf(all, turn.speakerLabel ?? "") < RECOGNITION.minSpeakerSeconds;
    return {
      ...nobody,
      state: isShort ? ("too_short" as const) : ("unmatched" as const),
    };
  };
  return passages.map((p) => ({
    jobId: p.jobId,
    startAt: new Date(startOf(p)).toISOString(),
    turns: p.turns.map(({ row, text, turn }) => ({
      speaker: speaker(p.all, turn, row),
      text,
      turnIndex: turn.turnIndex,
    })),
    voices: listening(p.jobId),
  }));
}

// Speech held without words yet, what holds it, and what of the last day will never have any.
export function wordless(
  db: Db,
  { isTranscribing, macStuckSince }: WordlessInputs
) {
  const held = heldSpeech(db, clock().getTime() - DAY);
  const isHeld = held.gathering + held.queued + held.writing > 0;
  let blockedBy: (typeof wordlessBlockers)[number] | null = null;
  if (!isTranscribing()) {
    blockedBy = "transcription_off";
  } else if (isHeld && macStuckSince()) {
    blockedBy = "mac_away";
  }
  return {
    blockedBy,
    gatheringSeconds: held.gathering,
    gaveUpSeconds: held.gaveUp,
    queuedSeconds: held.queued,
    waitingSince:
      held.oldest === null ? null : new Date(held.oldest).toISOString(),
    writingSeconds: held.writing,
  };
}
export const wordlessBlockers = ["mac_away", "transcription_off"] as const;
interface WordlessInputs {
  isTranscribing: () => boolean;
  macStuckSince: () => Date | null;
}
