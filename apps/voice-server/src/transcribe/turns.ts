// Words in capture time, one row per transcript turn (`turns`): a cache rebuilt from a job's
// parsed transcript and its time map, with one mapping, `captureMillis`. Each job carries its
// map (`transcription_jobs.map`): a block's from its fragments' maps (cutter.ts) or its upload, an
// older job's copied from the conversation parts that cited it (migration `rebuild`). A
// conversation shows the turns that start inside its range; the feed reads them (feed.ts).

import type { Db } from "@voice/db";
import type { JobMap, ParsedTranscript, TurnWord } from "@voice/db/schema";
import { z } from "zod";

import { captureMillis, keptAt } from "../shared/index";
import {
  deleteJobTurns,
  insertJobTurns,
  inTransaction,
  jobTranscriptRow,
  landedEarlier,
  logChange,
  logPlacedIn,
  turnKey,
  updateParsedTranscript,
} from "../store/index";
import { PARSER_VERSION, parseTranscript } from "./provider-transcript";
import { ownWords } from "./transcript";

const INSERT_CHUNK = 200;

// The first and last capture instants of a map, or null when it keeps nothing.

// A turn's rows: the turns whose start falls on the map, their words on it too. Index = the
// turn's index in the transcript, which the owner's speaker assignments use. A word stays in the
// interval it starts in: the provider stretches one over the separators and the cut-out silence
// after it (a 2-letter word lasting 94 s, Oct 13), which mapped forward would cover that silence.
// A turn ends with its last word (docs/formats.md, "The time map").
function buildTurns(parsed: ParsedTranscript, language: string, map: JobMap) {
  // The end of `seconds` of audio from capture instant `at`, cut at the end of its interval.
  const endFrom = (at: number, seconds: number) =>
    Math.min(
      keptAt(map, at)?.end ?? at,
      at + Math.max(0, Math.round(seconds * 1000))
    );
  return parsed.turns.flatMap((turn, turnIndex) => {
    const start = captureMillis(map, turn.start);
    if (start === null) {
      return [];
    }
    const words = ownWords(turn, parsed.words).flatMap((w): TurnWord[] => {
      const at = captureMillis(map, w.start);
      return at === null
        ? []
        : [
            {
              end: endFrom(at, w.end - w.start),
              spacing: w.spacing,
              start: at,
              text: w.text,
            },
          ];
    });
    return {
      endAt: new Date(
        words.at(-1)?.end ?? endFrom(start, turn.end - turn.start)
      ),
      language,
      speakerLabel: turn.speakerId,
      startAt: new Date(start),
      text: turn.text,
      turnIndex,
      words,
    };
  });
}

// Rebuilds one completed job's turns from its transcript and map; a job without a map has none.
// A transcript parsed by an older parser first gets the current words from its raw answer (its
// turns stay as stored: owner assignments point at their indexes). The feed hears of the job's
// turns, and of every turn, chapter and title of a conversation where they land before words
// already there: a voice that speaks earlier renumbers its "Speaker N" (transcript.ts
// `speakerNames`). Returns the rows written.
export const rebuildTurns = (db: Db, jobId: string) =>
  inTransaction(db, (tx) => rebuildTurnsIn(tx, jobId));

// `rebuildTurns` in the caller's transaction (a completion, a moved map), so the words land with
// what made them; it logs, so only other logs may follow it.
export function rebuildTurnsIn(
  tx: Pick<Db, "all" | "delete" | "insert" | "run" | "select" | "update">,
  jobId: string
) {
  const refs = writeTurns(tx, jobId);
  const renumbered = landedEarlier(tx, jobId);
  logChange(tx, "turn", refs.all);
  logPlacedIn(
    tx,
    renumbered.map((c): [number, number] => [c.start, c.end])
  );
  logChange(
    tx,
    "conversation",
    renumbered.map((c) => c.id)
  );
  logChange(
    tx,
    "chapter",
    renumbered.flatMap((c) => chapterIdsSchema.parse(JSON.parse(c.chapters)))
  );
  return refs.written;
}

const chapterIdsSchema = z.array(z.string());

// `rebuildTurns` inside the caller's transaction, which logs: the refs of the turns written and
// of those gone (a turn moved off the map: the feed says it went).
function writeTurns(
  tx: Pick<Db, "delete" | "insert" | "select" | "update">,
  jobId: string
) {
  const row = jobTranscriptRow(tx, jobId);
  if (!row) {
    return { all: [], written: 0 };
  }
  let { parsed } = row;
  if (row.version < PARSER_VERSION) {
    parsed = { ...parsed, words: parseTranscript(row.raw).transcript.words };
    updateParsedTranscript(tx, jobId, {
      parsed,
      parserVersion: PARSER_VERSION,
    });
  }
  const rows = row.map ? buildTurns(parsed, row.language, row.map) : [];
  const old = deleteJobTurns(tx, jobId);
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    insertJobTurns(
      tx,
      rows.slice(i, i + INSERT_CHUNK).map((r) => ({ ...r, jobId }))
    );
  }
  return {
    all: [
      ...new Set([...old, ...rows].map((r) => turnKey(jobId, r.turnIndex))),
    ],
    written: rows.length,
  };
}
