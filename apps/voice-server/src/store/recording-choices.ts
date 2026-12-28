// What the owner chose to keep of what the Pendant hears (docs/plans/2026-12-28-recording-privacy.md, D1 and D2). A recording
// follows every choice in force while it was captured, so the strictest wins. No choice stored: everyone's voice is kept
// and nothing here is asked again.
import type { Db } from "@voice/db";
import { recordingChoices } from "@voice/db/schema";
import { asc } from "drizzle-orm";

// A plain string: the stricter choices, not in the schema yet, are compared with it.
const EVERYONE: string = "everyone";
const AUDIO_TOO: string = "audio_and_words";
// How well a capture time is known: an Omi stamps whole seconds, and pages follow on from the ones before, or from the ones
// before a missing one, until they are a second off. A choice made this close to a recording counts for it.
const NEAR_MS = 2000;
type Choice = typeof recordingChoices.$inferSelect;

// ponytail: a cache in this process, right for one replica (as switches.ts).
let current: Choice[] = [];
let keptOnlySomeEver = false;
let keptWordsOnlyEver = false;

export function loadRecordingChoices(db: Db) {
  current = db
    .select()
    .from(recordingChoices)
    .orderBy(asc(recordingChoices.revision))
    .all();
  keptOnlySomeEver = keepsOnlySomeVoices(null);
  keptWordsOnlyEver = keepsWordsOnly(null);
}

// The choices in force in or near [start, end]: the last made by its start, and each made during it. Everyone's voice was kept
// before the first. A capture time nobody knows follows them all.
const choicesDuring = (range: { end: number; start: number } | null) =>
  current.filter(
    ({ at }, i) =>
      range === null ||
      (at.getTime() <= range.end + NEAR_MS &&
        (current[i + 1]?.at.getTime() ?? Number.POSITIVE_INFINITY) >
          range.start - NEAR_MS)
  );

// Whether any choice ever kept only some voices. Until one does, a raw page needs no reading at the door.
export const everKeptOnlySomeVoices = () => keptOnlySomeEver;

// "People who agreed" at any time in [start, end]: nobody else's word may pass for the owner's, so "Hey Life" checks every
// one of them.
export const keepsOnlyAgreed = (range: { end: number; start: number }) =>
  choicesDuring(range).some(
    ({ voices }: { voices: string }) =>
      ![EVERYONE, "my_conversations"].includes(voices)
  );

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
  for (const [i, choice] of current.entries()) {
    const { at, audio, voices }: { at: Date; audio: string; voices: string } =
      choice;
    if (voices === EVERYONE && audio === AUDIO_TOO) {
      continue;
    }
    const from = at.getTime();
    const to = current[i + 1]?.at.getTime() ?? null;
    const last = out.at(-1);
    if (last?.[1] === from) {
      last[1] = to;
    } else {
      out.push([from, to]);
    }
  }
  return out;
}
