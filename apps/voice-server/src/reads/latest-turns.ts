// What was heard last, for the phone's Pendant page (`GET /turns/latest`): a bounded window of the newest passages,
// each one job's turns in the order spoken (a wake and the jobs joining it, one passage: `joinWakes`), and how far each
// voice got. A passing view, never stored or logged.

import { clock, DAY } from "@life/server/src/core/clock";
import { ASK_JOIN_GAP_MS } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";
import { z } from "zod";

import type { QueueCache } from "../naming/index";
import { RECOGNITION } from "../speakers/index";
import type { Assignment } from "../store/index";
import {
  conversationIdsOf,
  heldSpeech,
  latestRun,
  listenedAtOf,
  newestTurns,
  quietForTurns,
  RECENT_TURNS,
  readJobAssignments,
  readJobsByIds,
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
        const { text } = shownWords(turn, row?.status === "media", quiet(turn));
        return text.trim() ? [{ row, text, turn }] : [];
      }),
    }))
    .filter((p) => p.turns.length > 0);
  const joined = joinWakes(db, passages).sort(
    (a, b) => startOf(b) - startOf(a)
  );
  let count = 0;
  return joined.filter((p) => {
    const fits = count < LATEST_TURNS;
    count += p.turns.length;
    return fits;
  });
}
type JobPassage = {
  all: TurnRow[];
  jobId: string;
  turns: { row: Assignment | undefined; text: string; turn: TurnRow }[];
};

/**
 * A wake his phone marked and the jobs after it on the same source, each starting within Life's join gap
 * (`ASK_JOIN_GAP_MS`) of the passage's last word, are one passage: the cutter closes a marked job at a short pause (the
 * fast track), so one stretch of his talk would otherwise read as two. A job with its own wake starts a passage of its
 * own, as Life hears a new ask, and so does one starting after the request closed (`closed`). Every word stays, in the order spoken; a joined job's turn numbers follow the ones
 * before it, so a passage's are unique.
 */
function joinWakes(db: Db, passages: JobPassage[]) {
  const jobs = new Map(
    readJobsByIds(
      db,
      passages.map((p) => p.jobId)
    ).map((j) => [j.id, j])
  );
  type Joined = JobPassage & {
    jobIds: string[];
    shown: { index: number; turn: TurnRow }[];
  };
  const joined: Joined[] = [];
  // Each source's latest passage: a recording joins only its own source's wake.
  const latestOf = new Map<string, Joined>();
  for (const p of passages.toSorted((a, b) => startOf(a) - startOf(b))) {
    const job = jobs.get(p.jobId);
    const source = job?.sourceId;
    const head = typeof source === "string" ? latestOf.get(source) : undefined;
    const headJob = head && jobs.get(head.jobId);
    const wake = headJob?.settings.wake;
    const isPastClose =
      wake?.closed === true && startOf(p) > (wake.speechEnd ?? Infinity);
    const lastWord = Math.max(
      0,
      ...(head?.all.map((t) => t.endAt.getTime()) ?? [])
    );
    if (
      head &&
      wake !== undefined &&
      !isPastClose &&
      job?.settings.wake === undefined &&
      startOf(p) - lastWord <= ASK_JOIN_GAP_MS
    ) {
      const after =
        Math.max(...head.turns.map(({ turn }) => indexOf(head, turn))) + 1;
      head.jobIds.push(p.jobId);
      head.all.push(...p.all);
      head.turns.push(...p.turns);
      head.shown.push(
        ...p.turns.map(({ turn }) => ({ index: after + turn.turnIndex, turn }))
      );
      continue;
    }
    const own: Joined = {
      ...p,
      all: [...p.all],
      jobIds: [p.jobId],
      shown: p.turns.map(({ turn }) => ({ index: turn.turnIndex, turn })),
      turns: [...p.turns],
    };
    joined.push(own);
    if (typeof source === "string") latestOf.set(source, own);
  }
  return joined;
}
/** A turn's number in its passage: its own, or after the turns of the jobs before it. */
const indexOf = (
  p: { shown: { index: number; turn: TurnRow }[] },
  turn: TurnRow
) => p.shown.find((s) => s.turn === turn)?.index ?? turn.turnIndex;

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
const endOf = (p: { turns: { turn: TurnRow }[] }) =>
  Math.max(startOf(p), ...p.turns.map(({ turn }) => turn.endAt.getTime()));

const secondsOf = (turns: TurnRow[], of: TurnRow) =>
  turns
    .filter((t) => t.jobId === of.jobId && t.speakerLabel === of.speakerLabel)
    .reduce((sum, t) => sum + (t.endAt.getTime() - t.startAt.getTime()), 0) /
  1000;

const MediaRunResult = z.object({
  speakerIdentities: z
    .array(
      z.object({
        jobId: z.string(),
        kind: z.string(),
        speakerLabel: z.string(),
      })
    )
    .optional(),
});

export function latestPassages(
  db: Db,
  sampler: Sampler,
  likeness: QueueCache["likeness"]
) {
  const passages = newestPassages(db);
  const listened = listenedAtOf(
    db,
    passages.flatMap((p) => p.jobIds)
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
  // A joined passage's voices are as far as its least listened job's.
  const voicesOf = (jobIds: string[]): Listening => {
    const states = jobIds.map(listening);
    return (
      states.find((s) => s === "identifying") ??
      states.find((s) => s !== "done") ??
      "done"
    );
  };
  // Nobody named, by him or by sound, and he was not asked: only these take a guess. Never a turn with a row of its own,
  // which recognition set apart from its label: the guess is the label's.
  const isOpen = (row: Assignment | undefined, label: string | null) =>
    label !== null &&
    typeof row?.turnIndex !== "number" &&
    (row?.personId ?? "") === "" &&
    row?.source !== "owner" &&
    row?.status !== "stranger" &&
    row?.mixed !== true;
  const isAsked = passages.some((p) =>
    p.turns.some(
      ({ row, turn }) =>
        listened.get(turn.jobId) !== null &&
        listened.get(turn.jobId) !== undefined &&
        isOpen(row, turn.speakerLabel)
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
              likeOf(turn.jobId, turn.speakerLabel)?.personId ??
              []
          )
        )
      ),
    ]).map((p) => [p.id, p])
  );
  const mediaVoices = new Set<string>();
  const conversationIds = conversationIdsOf(
    db,
    passages.flatMap((p) => p.jobIds)
  );
  for (const cid of conversationIds) {
    const run = latestRun(db, cid);
    if (run?.state !== "valid" || run.result === null) {
      continue;
    }
    const parsed = MediaRunResult.safeParse(run.result);
    if (!parsed.success) {
      continue;
    }
    for (const entry of parsed.data.speakerIdentities ?? []) {
      if (entry.kind === "media" || entry.kind === "announcement") {
        mediaVoices.add(voiceId(entry.jobId, entry.speakerLabel));
      }
    }
  }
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
      return {
        isMedia: false,
        isOwner: named.isOwner,
        name: named.name,
        voice,
        ...how,
      };
    }
    const isMediaVoice =
      row?.status === "media" ||
      (isOpen(row, turn.speakerLabel) &&
        mediaVoices.has(voiceId(turn.jobId, turn.speakerLabel)));
    const nobody = {
      isMedia: isMediaVoice,
      isOwner: false,
      match: null,
      name: null,
      voice,
    };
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
        isMedia: false,
        isOwner: guess.isOwner,
        match: like.score,
        name: guess.name,
        state: "guess" as const,
        voice,
      };
    }
    const isShort = secondsOf(all, turn) < RECOGNITION.minSpeakerSeconds;
    return {
      ...nobody,
      state: isShort ? ("too_short" as const) : ("unmatched" as const),
    };
  };
  return passages.map((p) => ({
    durationSeconds: Math.max(0, Math.round((endOf(p) - startOf(p)) / 1000)),
    jobId: p.jobId,
    startAt: new Date(startOf(p)).toISOString(),
    turns: p.turns.map(({ row, text, turn }) => ({
      speaker: speaker(p.all, turn, row),
      text,
      turnIndex: indexOf(p, turn),
    })),
    voices: voicesOf(p.jobIds),
  }));
}

// Speech held without words yet, what holds it, and what of the last day will never have any.
export function wordless(db: Db, { isTranscribing }: WordlessInputs) {
  const held = heldSpeech(db, clock().getTime() - DAY);
  return {
    blockedBy: isTranscribing() ? null : ("transcription_off" as const),
    gatheringSeconds: held.gathering,
    gaveUpSeconds: held.gaveUp,
    queuedSeconds: held.queued,
    waitingSince:
      held.oldest === null ? null : new Date(held.oldest).toISOString(),
    writingSeconds: held.writing,
  };
}
export const wordlessBlockers = ["transcription_off"] as const;
interface WordlessInputs {
  isTranscribing: () => boolean;
}
