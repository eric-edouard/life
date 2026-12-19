// Privacy: selected Ogg audio and vocabulary go to Microsoft Azure through OpenRouter.
// Set voice.transcriber to local to disable; a Hey Life wake clip only, voice.heyLifeTranscriber to local.
// Never retry a possibly billed POST.
import type {
  ParsedTranscript,
  TranscriptionSettings,
  Turn,
  Word,
} from "@voice/db/schema";
import { z } from "zod";

import type { TranscriptionConfig } from "./config";
import { MAI_MODEL } from "./mai-pricing";
import type { MaiUse } from "./speech-service";
import { maiDisallowed, remoteDictationDisallowed } from "./speech-service";

export const PARSER_VERSION = 3;
const SEND_TIMEOUT_MS = 90_000;
const QUICK_TIMEOUT_MS = 60_000;
// Bound the in-memory copy before base64 encoding.
const MAX_AUDIO_BYTES = 25_000_000;
const NEVER_SENT = new Set([
  "ConnectionRefused",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
]);
const WAIT = new Set([401, 402, 403, 429]);

export type SubmitOutcome =
  | { kind: "completed"; raw: unknown; billableSeconds: number }
  | { kind: "later"; error: string }
  | { kind: "refused"; error: string }
  | { kind: "unknown"; error: string };

export function submit(
  config: TranscriptionConfig,
  job: { settings: TranscriptionSettings },
  audio: Blob,
  heldBack?: () => string | null
): Promise<SubmitOutcome> {
  const { languageCode, numSpeakers, keyterms } = job.settings;
  if ([languageCode, numSpeakers].some(Boolean)) {
    return Promise.resolve({
      kind: "refused",
      error: "MAI detects language and speaker count automatically",
    });
  }
  return post(config, audio, keyterms, {
    heldBack,
    timeoutMs: SEND_TIMEOUT_MS,
    required: "mai",
  });
}

interface SendChecks {
  heldBack?: () => string | null;
  required: MaiUse | MaiUse[];
  // Shorter than the quick send's own (a wake clip alone, whose local words are ready).
  timeoutMs?: number;
}

const ComposerAnswer = z.object({
  text: z.string(),
  usage: z.object({ seconds: z.number().nonnegative() }).optional(),
});

const parseComposerResponse = async (
  response: Response
): Promise<
  | { kind: "done"; text: string; billableSeconds: number }
  | { maybeBilled: boolean; error: string; kind: "failed"; later: boolean }
> => {
  if (response.status !== HTTP_OK) {
    const refused = refusalOf(response.status);
    return {
      kind: "failed",
      later: refused.kind === "later",
      maybeBilled: refused.kind === "unknown",
      error: refused.error,
    };
  }
  const parsed = ComposerAnswer.safeParse(await response.json());
  if (!parsed.success) {
    return {
      kind: "failed",
      later: false,
      maybeBilled: true,
      error: "Invalid MAI composer response, possibly billed",
    };
  }
  return {
    kind: "done",
    text: parsed.data.text.trim(),
    billableSeconds: parsed.data.usage?.seconds ?? 0,
  };
};

const HTTP_OK = 200;
const MAX_KEYTERMS = 1000;

const maiHeaders = (config: TranscriptionConfig): Record<string, string> => ({
  Authorization: `Bearer ${config.OPENROUTER_API_KEY}`,
  "Content-Type": "application/json",
});

const maiRequestBody = (
  data: string,
  keyterms: string[],
  isDiarized: boolean
): string =>
  JSON.stringify({
    diarize: isDiarized,
    input_audio: {
      data,
      format: "ogg",
    },
    ...(keyterms.length > 0 ? { keyterms } : {}),
    model: MAI_MODEL,
    provider: { only: ["azure"], zdr: true, data_collection: "deny" },
    response_format: isDiarized ? "verbose_json" : "json",
    ...(isDiarized ? { timestamp_granularities: ["word", "segment"] } : {}),
  });

/** Single-speaker composer dictation via OpenRouter MAI (Azure ZDR, no diarization, gated by LIFE_REMOTE_DICTATION_GRANTED). */
export const transcribeComposerRemote = async (
  config: TranscriptionConfig,
  audio: Blob,
  keyterms: string[],
  { signal }: { signal?: AbortSignal } = {}
): Promise<
  | { kind: "done"; text: string; billableSeconds: number }
  | { maybeBilled: boolean; error: string; kind: "failed"; later: boolean }
> => {
  if (
    audio.size === 0 ||
    audio.size > MAX_AUDIO_BYTES ||
    keyterms.length > MAX_KEYTERMS
  ) {
    return {
      kind: "failed",
      later: false,
      maybeBilled: false,
      error: "Invalid audio size or too many keyterms for MAI",
    };
  }
  try {
    const data = Buffer.from(await audio.arrayBuffer()).toString("base64");
    const denied = remoteDictationDisallowed(config);
    if (typeof denied === "string") {
      return { kind: "failed", later: true, maybeBilled: false, error: denied };
    }
    const response = await fetch(`${config.mai.baseUrl}/audio/transcriptions`, {
      body: maiRequestBody(data, keyterms, false),
      headers: maiHeaders(config),
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(QUICK_TIMEOUT_MS),
        ...(signal ? [signal] : []),
      ]),
    });
    return await parseComposerResponse(response);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    const isNeverSent = NEVER_SENT.has(code);
    return {
      kind: "failed",
      later: isNeverSent,
      maybeBilled: !isNeverSent,
      error: isNeverSent
        ? "OpenRouter connection unavailable"
        : "MAI response unavailable, possibly billed",
    };
  }
};

export async function transcribeNow(
  config: TranscriptionConfig,
  audio: Blob,
  keyterms: string[],
  checks: SendChecks
): Promise<
  | { kind: "done"; transcript: ParsedTranscript; billableSeconds: number }
  | { maybeBilled: boolean; error: string; kind: "failed"; later: boolean }
> {
  const answer = await post(config, audio, keyterms, {
    ...checks,
    timeoutMs: checks.timeoutMs ?? QUICK_TIMEOUT_MS,
  });
  return answer.kind === "completed"
    ? {
        kind: "done",
        transcript: parseTranscript(answer.raw).transcript,
        billableSeconds: answer.billableSeconds,
      }
    : {
        maybeBilled: answer.kind === "unknown",
        error: answer.error,
        kind: "failed",
        later: answer.kind === "later",
      };
}

async function post(
  config: TranscriptionConfig,
  audio: Blob,
  keyterms: string[],
  { timeoutMs, required, heldBack }: SendChecks & { timeoutMs: number }
): Promise<SubmitOutcome> {
  if (
    audio.size === 0 ||
    audio.size > MAX_AUDIO_BYTES ||
    keyterms.length > 1000
  ) {
    return {
      kind: "refused",
      error: "Invalid audio size or too many keyterms for MAI",
    };
  }
  try {
    const data = Buffer.from(await audio.arrayBuffer()).toString("base64");
    // Reading the blob yields. Recheck scope, quiet ranges and the Mac watermark without yielding again.
    const denied = maiDisallowed(config, required) ?? heldBack?.();
    if (typeof denied === "string") {
      return { kind: "later", error: denied };
    }
    const response = await fetch(`${config.mai.baseUrl}/audio/transcriptions`, {
      body: maiRequestBody(data, keyterms, true),
      headers: maiHeaders(config),
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.status === 200
      ? answerOf(await response.json())
      : refusalOf(response.status);
  } catch (cause) {
    const code = String((cause as { code?: unknown } | null)?.code ?? "");
    return NEVER_SENT.has(code)
      ? { error: "OpenRouter connection unavailable", kind: "later" }
      : { error: "MAI response unavailable, possibly billed", kind: "unknown" };
  }
}

function refusalOf(status: number): {
  kind: "later" | "refused" | "unknown";
  error: string;
} {
  const error = `OpenRouter transcription HTTP ${status}`;
  if (WAIT.has(status)) {
    return { kind: "later", error };
  }
  return {
    kind:
      status >= 400 && status < 500 && status !== 408 ? "refused" : "unknown",
    error,
  };
}

const Usage = z.object({ seconds: z.number().nonnegative() });
const Answer = z.object({
  language: z.string().trim().min(1),
  text: z.string(),
  usage: Usage,
  words: z.array(
    z.object({
      word: z.string().trim().min(1),
      start: z.number().nonnegative(),
      end: z.number().nonnegative(),
      speaker: z.number().int().nonnegative(),
    })
  ),
});

// For silence MAI can omit both language and words and return one empty, full-duration segment.
const Silence = z
  .object({
    duration: z.number().positive(),
    language: z.never().optional(),
    words: z.never().optional(),
    text: z.literal(""),
    segments: z.tuple([
      z.object({ start: z.literal(0), end: z.number(), text: z.literal("") }),
    ]),
    usage: Usage,
  })
  .refine((s) => s.segments[0].end === s.duration)
  .transform(({ usage }) => ({ language: "und", text: "", words: [], usage }));
const TimedAnswer = Answer.or(Silence);
const LETTER = /\p{L}/u;

const Segments = z.object({
  segments: z.array(z.object({ text: z.string() })),
});

// Timed words and segments can mask letters that MAI leaves in the full text.
// Accept only a character-for-character mask, still requiring exact alignment with the words.
const maskedText = (body: unknown, text: string): string | undefined => {
  const parsed = Segments.safeParse(body);
  if (!parsed.success) {
    return undefined;
  }
  const masked = parsed.data.segments.map((s) => s.text.trim()).join("\n");
  if (masked.length !== text.length) {
    return undefined;
  }
  for (let i = 0; i < text.length; i += 1) {
    if (
      masked[i] !== text[i] &&
      !(masked[i] === "*" && LETTER.test(text.charAt(i)))
    ) {
      return undefined;
    }
  }
  return masked;
};

// Match every word in order, including punctuation, keeping MAI's spacing.
// An incomplete alignment or missing metadata is an uncertain paid result, never a retry.
function answerOf(body: unknown): SubmitOutcome {
  const invalid = {
    kind: "unknown",
    error: "Invalid timed MAI response, possibly billed",
  } as const;
  const answer = TimedAnswer.safeParse(body);
  if (!answer.success) {
    return invalid;
  }
  const { language, text, words, usage } = answer.data;
  const full = text.trim();
  const tokens =
    alignedTokens(words, full) ?? alignedTokens(words, maskedText(body, full));
  if (tokens === undefined) {
    return invalid;
  }
  // The storage format requires a number. MAI reports no language confidence.
  return {
    kind: "completed",
    billableSeconds: usage.seconds,
    raw: { language_code: language, language_probability: 0, words: tokens },
  };
}

const alignedTokens = (
  words: z.infer<typeof Answer>["words"],
  text: string | undefined
): z.infer<typeof ProviderToken>[] | undefined => {
  if (text === undefined) {
    return undefined;
  }
  const tokens: z.infer<typeof ProviderToken>[] = [];
  let rest = text;
  let previous = 0;
  for (const { word, start, end, speaker } of words) {
    const next = rest.trimStart();
    if (start < previous || end < start || !next.startsWith(word)) {
      return undefined;
    }
    if (next.length !== rest.length) {
      tokens.push({
        type: "spacing",
        text: rest.slice(0, rest.length - next.length),
      });
    }
    tokens.push({
      type: "word",
      text: word,
      speaker_id: `speaker_${speaker}`,
      start,
      end,
    });
    previous = start;
    rest = next.slice(word.length);
  }
  return rest.length === 0 ? tokens : undefined;
};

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
function toWord(
  token: z.infer<typeof ProviderToken>,
  spacing: string
): Word | null {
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
