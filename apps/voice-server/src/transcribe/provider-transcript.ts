// The stored form of a transcript, whoever heard it (the speech service, MAI, older providers), and its one parser.
import type { ParsedTranscript, Turn, Word } from "@voice/db/schema";
import { z } from "zod";

export const PARSER_VERSION = 3;

// Stored spacing events can omit both timestamps. Older word records may contain explicit nulls.
const optionalNumber = z.number().nullish();
const ProviderToken = z.object({
  end: optionalNumber,
  logprob: optionalNumber,
  speaker_id: z.string().nullish(),
  start: optionalNumber,
  text: z.string(),
  type: z.enum(["word", "spacing", "audio_event"]),
});
export type ProviderToken = z.infer<typeof ProviderToken>;

const ProviderTranscript = z.object({
  language_code: z.string(),
  language_probability: z.number(),
  transcription_id: z.string().nullish(),
  words: z.array(ProviderToken),
});

// Words keep prepared-audio seconds; turns split on every speaker change and after a
// pause before a spaced word, so a turn never carries minutes of other sound (playback,
// voice samples) and a Thai word is never cut in two. Spacing
// tokens are concatenated rather than synthesised, which keeps Thai and punctuation intact:
// Older transcripts store Thai one letter cluster per token with no spacing token between them. Each
// word keeps the spacing before it, so any text rebuilt from words matches the provider's.
const TURN_PAUSE_SECONDS = 2;

export function parseTranscript(raw: unknown): {
  transcript: ParsedTranscript;
  transcriptionId: string | null;
} {
  const transcript = ProviderTranscript.parse(raw);
  const words: Word[] = [];
  const turns: Turn[] = [];
  let spacing = "";
  for (const token of transcript.words) {
    const turn = turns.at(-1);
    if (token.type === "spacing") {
      spacing += token.text;
      if (turn) {
        turn.text += token.text;
      }
      continue;
    }
    const word = toWord(token, spacing);
    if (!word) {
      continue;
    }
    spacing = "";
    words.push(word);
    if (
      turn?.speakerId === word.speakerId &&
      (word.start - turn.end <= TURN_PAUSE_SECONDS || word.spacing === "")
    ) {
      turn.text += word.text;
      turn.end = word.end;
    } else {
      const { end, speakerId, start, text } = word;
      turns.push({ end, speakerId, start, text });
    }
  }
  for (const each of turns) {
    each.text = each.text.trim();
  }
  return {
    transcript: {
      languageCode: transcript.language_code,
      languageProbability: transcript.language_probability,
      turns,
      words,
    },
    transcriptionId: transcript.transcription_id ?? null,
  };
}

// Words back into text with the provider's own spacing: never add a space Thai doesn't have.
export const textOf = (words: Pick<Word, "spacing" | "text">[]) =>
  words.map((w, i) => (i === 0 ? w.text : w.spacing + w.text)).join("");

// ponytail: audio events and untimed words are dropped; keep them if the UI needs them.
function toWord(token: ProviderToken, spacing: string): Word | null {
  const { end, start } = token;
  if (
    token.type !== "word" ||
    typeof start !== "number" ||
    typeof end !== "number" ||
    end < start
  ) {
    return null;
  }
  return {
    end,
    logprob: token.logprob ?? null,
    spacing,
    speakerId: token.speaker_id ?? null,
    start,
    text: token.text,
  };
}

export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
