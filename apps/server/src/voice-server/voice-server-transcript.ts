import { z } from "zod";

import { call } from "./voice-server-call";

/** The voice server's `TimedWords`: each word's [start, end] in ms and its UTF-16 length in the text, with the spacing before it. */
export const TimedWords = z.array(z.tuple([z.int(), z.int(), z.int()]));

const TranscriptTurn = z.object({
  captureTiming: z
    .object({
      at: z.string(),
      text: z.string(),
      words: TimedWords,
    })
    .nullish(),
  speakerId: z.string().nullable().default(null),
  text: z.string(),
});
export type TranscriptTurn = z.infer<typeof TranscriptTurn>;
export const Transcript = z.object({ turns: z.array(TranscriptTurn) });

/** A recording's transcript in turn-index order. Request capture timings only for a recording cut. */
export async function readTranscript(jobId: string, captureTiming = false) {
  const path = `/transcription-jobs/${encodeURIComponent(jobId)}/transcript`;
  return Transcript.parse(
    await call(captureTiming ? `${path}?captureTiming=true` : path)
  ).turns;
}
