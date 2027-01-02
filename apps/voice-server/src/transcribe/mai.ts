// Privacy: selected Ogg audio and vocabulary go to Microsoft Azure through OpenRouter.
// Set voice.transcriber to local to disable; a Hey Life wake clip only, voice.heyLifeTranscriber to local.
// Never retry a possibly billed POST.
import type { ParsedTranscript, TranscriptionSettings } from "@voice/db/schema";
import { z } from "zod";

import type { MaiUse, TranscriptionConfig } from "./config";
import { maiDisallowed } from "./config";
import { MAI_MODEL } from "./mai-pricing";
import type { ProviderToken } from "./provider-transcript";
import { parseTranscript } from "./provider-transcript";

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

const maiHeaders = (config: TranscriptionConfig): Record<string, string> => ({
  Authorization: `Bearer ${config.OPENROUTER_API_KEY}`,
  "Content-Type": "application/json",
});

const maiRequestBody = (data: string, keyterms: string[]): string =>
  JSON.stringify({
    diarize: true,
    input_audio: {
      data,
      format: "ogg",
    },
    ...(keyterms.length > 0 ? { keyterms } : {}),
    model: MAI_MODEL,
    provider: { only: ["azure"], zdr: true, data_collection: "deny" },
    response_format: "verbose_json",
    timestamp_granularities: ["word", "segment"],
  });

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
    // Reading the blob yields. Recheck scope, and quiet ranges without yielding again.
    const denied = maiDisallowed(config, required) ?? heldBack?.();
    if (typeof denied === "string") {
      return { kind: "later", error: denied };
    }
    const response = await fetch(`${config.mai.baseUrl}/audio/transcriptions`, {
      body: maiRequestBody(data, keyterms),
      headers: maiHeaders(config),
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.status === 200
      ? answerOf(await response.json())
      : refusalOf(response.status);
  } catch (cause) {
    const code =
      typeof cause === "object" &&
      cause !== null &&
      "code" in cause &&
      typeof cause.code === "string"
        ? cause.code
        : "";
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
): ProviderToken[] | undefined => {
  if (text === undefined) {
    return undefined;
  }
  const tokens: ProviderToken[] = [];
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
