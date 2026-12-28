// What the owner chose to keep of what the Pendant hears (docs/plans/2026-12-28-recording-privacy.md, D1 and D2). A recording
// follows every choice in force while it was captured, so the strictest wins. No choice stored: everyone's voice is kept
// and nothing here is asked again.
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { recordingChoices } from "@voice/db/schema";
import { asc } from "drizzle-orm";

// A plain string: a choice a newer version stored, not in this schema, is compared with it.
const EVERYONE: string = "everyone";
const AUDIO_TOO: string = "audio_and_words";
// How well a capture time is known: an Omi stamps whole seconds, and pages follow on from the ones before, or from the ones
// before a missing one, until they are a second off. A choice made this close to a recording counts for it.
const NEAR_MS = 2000;
type Choice = typeof recordingChoices.$inferSelect;

// ponytail: a cache in this process, right for one replica (as switches.ts).
let current: Choice[] = [];
// When each was in force (epoch ms, `to` null while it goes on): until any later one began. One stamped by a clock that ran
// ahead, and replaced once it was right, never was.
let inForce: { choice: Choice; from: number; to: number | null }[] = [];
let keptOnlySomeEver = false;
let keptWordsOnlyEver = false;

export function loadRecordingChoices(db: Db) {
  current = db
    .select()
    .from(recordingChoices)
    .orderBy(asc(recordingChoices.revision))
    .all();
  inForce = [];
  let to: number | null = null;
  for (const choice of current.toReversed()) {
    const from = choice.at.getTime();
    if (to === null || from <= to) {
      inForce.unshift({ choice, from, to });
      to = from;
    }
  }
  keptOnlySomeEver = keepsOnlySomeVoices(null);
  keptWordsOnlyEver = keepsWordsOnly(null);
}

/** The choice in force now; null while he never made one, which keeps everyone's voice, audio and words. */
export const recordingChoice = () => current.at(-1) ?? null;

/**
 * Stores his choice, made at `at`, for what is recorded from then on. False when it isn't newer than the last one: a late
 * retry never undoes a newer choice, and the same one twice is one. Keeping everything when nothing else was ever chosen
 * stores nothing.
 */
export function chooseRecording(db: Db, choice: Choice): boolean {
  const last = recordingChoice();
  if (
    last === null &&
    choice.voices === EVERYONE &&
    choice.audio === AUDIO_TOO
  ) {
    return true;
  }
  if (last !== null && choice.revision <= last.revision) {
    return (
      choice.revision === last.revision &&
      choice.voices === last.voices &&
      choice.audio === last.audio
    );
  }
  // Never ahead of now, whatever the clock that stamped it said. It may be earlier than the last one's, made while the clock
  // was ahead: it counts from its own time all the same.
  const at = Math.min(choice.at.getTime(), clock().getTime());
  db.insert(recordingChoices)
    .values({ ...choice, at: new Date(at) })
    .run();
  loadRecordingChoices(db);
  return true;
}

// The choices in force in or near [start, end]: the last made by its start, and each made during it. Everyone's voice was kept
// before the first. A capture time nobody knows follows them all.
const choicesDuring = (range: { end: number; start: number } | null) =>
  range === null
    ? current
    : inForce
        .filter(
          ({ from, to }) =>
            from <= range.end + NEAR_MS &&
            (to ?? Number.POSITIVE_INFINITY) > range.start - NEAR_MS
        )
        .map(({ choice }) => choice);

// Whether any choice ever kept only some voices. Until one does, a raw page needs no reading at the door.
export const everKeptOnlySomeVoices = () => keptOnlySomeEver;

// Whether only some voices of a recording may be kept. Any choice but "everyone" says so, one this version can't read
// included.
export const keepsOnlySomeVoices = (
  range: { end: number; start: number } | null
) => choicesDuring(range).some(({ voices }) => voices !== EVERYONE);

// Whether only the words of a recording may be kept: its audio goes once they are written.
export const keepsWordsOnly = (range: { end: number; start: number } | null) =>
  choicesDuring(range).some(({ audio }) => audio !== AUDIO_TOO);

/** Whether any choice ever kept words only. */
export const everKeptWordsOnly = () => keptWordsOnlyEver;

// Whether some of a recording may not be kept, voices or audio: its raw pages wait in the holding store.
export const keepsLess = (range: { end: number; start: number } | null) =>
  keepsOnlySomeVoices(range) || keepsWordsOnly(range);
export const everKeptLess = () => keptOnlySomeEver || keptWordsOnlyEver;

/** The stretches of time (epoch ms, `[from, to]`, `to` null while it goes on) in which some of a recording may not be kept. */
export function stretchesKeptLess() {
  const out: [number, number | null][] = [];
  for (const { choice, from, to } of inForce) {
    const { audio, voices }: { audio: string; voices: string } = choice;
    if (voices === EVERYONE && audio === AUDIO_TOO) {
      continue;
    }
    const last = out.at(-1);
    if (last?.[1] === from) {
      last[1] = to;
    } else {
      out.push([from, to]);
    }
  }
  return out;
}
