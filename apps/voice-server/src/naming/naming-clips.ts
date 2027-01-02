import type { Db } from "@voice/db";
import type { JobMap, Suggestion } from "@voice/db/schema";

import { keptAt } from "../shared/index";
import {
  cleanRunOf,
  RECOGNITION,
  readSpeakerProfiles,
} from "../speakers/index";
import {
  clipTurnRefs,
  conversationsHoldingJob,
  jobAudioMap,
} from "../store/index";
import type { LoadedTurn, TurnBefore } from "../transcribe/index";
import {
  loadTurns,
  readConversationBefores,
  textOf,
  timedWords,
} from "../transcribe/index";
import { NAMING } from "./naming-thresholds";

export interface Clip {
  at: string | null;
  audio: { end: number; jobId: string; start: number } | null;
  before?: TurnBefore | null;
  conversationId: string;
  jobId: string;
  personId: string | null;
  speakerLabel: string | null;
  text: string;
  turnIndex: number;
  until: string | null;
  words: [number, number, number][];
}

// A turn as a card plays it: its words begun within NAMING.clipSeconds, from the first to the end
// of the last (never past the cut), so it stops where its voice does. With audio store audio it also
// stops where its stretch of kept speech does: the audio store audio has the silence after it cut out,
// so only inside one stretch do capture time and the file's time run together (docs/formats.md).
// A turn with a stretched word (RECOGNITION.maxWordSeconds) plays its longest clean run, the stretch its voice
// sample came from, so the card never opens on the speech the word hid.
export function clipOf(
  conversationId: string,
  turn: LoadedTurn,
  // The job's map when it has audio store audio.
  map: JobMap | null,
  before: TurnBefore | null = null
): Clip {
  const words =
    cleanRunOf(turn.words, RECOGNITION.maxWordSeconds * 1000) ?? turn.words;
  const isWhole = words === turn.words;
  const from =
    isWhole || words[0] === undefined
      ? turn.startSeconds * 1000
      : words[0].start;
  // Without audio store audio the phone plays the recording from `at`: the clean run's start.
  const at = isWhole ? turn.ref.capturedAt : new Date(from).toISOString();
  const kept = map && keptAt(map, from);
  const cut = Math.min(
    from + NAMING.clipSeconds * 1000,
    kept?.end ?? Number.POSITIVE_INFINITY
  );
  const said = words.filter((w) => w.start < cut);
  const end = Math.min(said.at(-1)?.end ?? turn.endSeconds * 1000, cut);
  return {
    at,
    audio: kept
      ? {
          end: (kept.prepared + end - from) / 1000,
          jobId: turn.ref.jobId,
          start: kept.prepared / 1000,
        }
      : null,
    ...(before !== null ? { before } : {}),
    conversationId,
    jobId: turn.ref.jobId,
    personId: turn.person?.id ?? null,
    speakerLabel: turn.speakerLabel,
    text: textOf(said),
    turnIndex: turn.ref.turnIndex,
    until: new Date(end).toISOString(),
    words: timedWords(said, from),
  };
}

// The clips of an open card, best first: the clean turns (samples) that clearly sound like its
// voice (RECOGNITION.matchThreshold), 5–20 s before other lengths, then the rest by likeness;
// each is cut to NAMING.clipSeconds. A turn the provider gave one speaker can hold several
// people: it sounds unlike the voice, so it comes late, and one that clearly is someone else
// (RECOGNITION.notThem) only when nothing else is left.
export function readClip(db: Db) {
  const loaded = new Map<string, LoadedTurn[]>();
  const befores = new Map<string, Map<string, TurnBefore>>();
  const audioStore = new Map<string, JobMap | null>();
  const turnsOf = (conversationId: string) => {
    const turns =
      loaded.get(conversationId) ?? loadTurns(db, conversationId)?.turns ?? [];
    loaded.set(conversationId, turns);
    return turns;
  };
  const beforesOf = (conversationId: string) => {
    let map = befores.get(conversationId);
    if (!map) {
      map = readConversationBefores(db, conversationId);
      befores.set(conversationId, map);
    }
    return map;
  };
  // The turn in the live conversations that hold its job now (a regroup can split a job).
  const turnOf = (jobId: string, turnIndex: number) => {
    for (const { conversationId: id } of conversationsHoldingJob(db, jobId)) {
      const turn = turnsOf(id).find(
        (t) => t.ref.jobId === jobId && t.ref.turnIndex === turnIndex
      );
      if (turn) {
        return { conversationId: id, turn };
      }
    }
    return null;
  };
  // The job's map when it has audio store audio, which the map places in capture time.
  const storedAudioMap = (jobId: string) => {
    if (audioStore.has(jobId)) {
      return audioStore.get(jobId) ?? null;
    }
    const row = jobAudioMap(db, jobId);
    const map = (row?.key ?? "") !== "" ? (row?.map ?? null) : null;
    audioStore.set(jobId, map);
    return map;
  };
  return (ref: { jobId: string; turnIndex: number }) => {
    const found = turnOf(ref.jobId, ref.turnIndex);
    return found
      ? {
          ...found,
          clip: clipOf(
            found.conversationId,
            found.turn,
            storedAudioMap(ref.jobId),
            beforesOf(found.conversationId).get(
              `${ref.jobId}:${ref.turnIndex}`
            ) ?? null
          ),
        }
      : null;
  };
}

export function cardClips(
  db: Db,
  reader = readSpeakerProfiles(db),
  clip = readClip(db)
) {
  return (card: Pick<Suggestion, "kind" | "personId" | "voices">): Clip[] => {
    const ranked = reader.rank(
      card.voices,
      card.kind === "known_person" ? card.personId : null
    );
    const fit = ranked.filter((r) => r.score > RECOGNITION.notThem);
    const usable = fit.length > 0 ? fit : ranked;
    const fits = (seconds: number) =>
      seconds >= NAMING.clipMinSeconds && seconds <= NAMING.clipSeconds;
    const sure = usable.filter((r) => r.score >= RECOGNITION.matchThreshold);
    const ordered = [
      ...sure.filter((r) => fits(r.sample.durationSeconds)),
      ...sure.filter((r) => !fits(r.sample.durationSeconds)),
      ...usable.filter((r) => r.score < RECOGNITION.matchThreshold),
    ];
    // A voice with no sample yet (most turns before the server cut excerpts): its own turns with the
    // most words, never one named on its own, so the card still has something to hear.
    const picks =
      ordered.length > 0
        ? ordered.map((r) => r.sample)
        : clipTurnRefs(db, card.voices, NAMING.clips * 3);
    const clips: Clip[] = [];
    for (const sample of picks) {
      if (clips.length >= NAMING.clips) {
        break;
      }
      const found = clip(sample);
      if (found) {
        clips.push(found.clip);
      }
    }
    return clips;
  };
}
