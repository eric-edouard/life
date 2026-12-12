// Client for the speech service (apps/identity): speaker embeddings for recognition, and a block's
// speaker turns, languages and words for transcription. Audio is forwarded from memory and never
// stored; only what comes back is kept, with its provenance.
import { z } from "zod";
import type { Switches } from "../store/index";
import { switches } from "../store/index";
import type { IdentityConfig, TranscriptionConfig } from "./config";
import type { Priority } from "./scribe-slots";

export const EMBEDDING_DIMENSIONS = 192;

// Why a call can't be answered now.
export type Unanswered =
  | { error: "identity_busy"; retryAfter: string }
  | { error: "invalid_audio" | "identity_unavailable"; message: string };

const Ranges = z.object({
  embeddings: z.array(
    z
      .object({
        durationSeconds: z.number().positive(),
        embedding: z.array(z.number()).length(EMBEDDING_DIMENSIONS),
      })
      .nullable()
  ),
  modelId: z.string().min(1),
  modelRevision: z.string().min(1),
});

type Embedding = NonNullable<z.infer<typeof Ranges>["embeddings"][number]> &
  Omit<z.infer<typeof Ranges>, "embeddings">;

// A block as the speech service heard it, in seconds of its audio: Nemotron's speaker turns (in
// order, apart), VoxLingua107's top language and its probabilities of English, French and Thai for
// each turn of a second or more, Parakeet Ultra's words.
export const Heard = z.object({
  durationSeconds: z.number().nonnegative(),
  models: z.record(z.string(), z.string()),
  turns: z.array(
    z.object({
      end: z.number(),
      language: z.string().nullable(),
      scores: z
        .object({ en: z.number(), fr: z.number(), th: z.number() })
        .nullable(),
      speaker: z.string(),
      start: z.number(),
    })
  ),
  words: z.array(
    z.object({ end: z.number(), start: z.number(), text: z.string() })
  ),
});
export type Heard = z.infer<typeof Heard>;

// The speech service is set up: its address and the secret it shares, both or neither.
export const speechServiceSet = (
  config: IdentityConfig
): config is IdentityConfig & {
  IDENTITY_SECRET: string;
  IDENTITY_URL: string;
} => Boolean(config.IDENTITY_URL && config.IDENTITY_SECRET);

/** Whether audio stays on the local speech service (`local` switch, or no ElevenLabs key configured). */
export const isLocalOnly = (config: TranscriptionConfig) =>
  speechServiceSet(config) &&
  (switches().transcriber === "local" || !config.ELEVENLABS_API_KEY);

/** Effective transcriber mode for this config: `"local"` whenever audio must stay local, else the switch value. */
export const effectiveTranscriber = (
  config: TranscriptionConfig
): Switches["transcriber"] =>
  isLocalOnly(config) ? "local" : switches().transcriber;

/** Why ElevenLabs Scribe cannot be called now, or null when allowed. */
export function scribeDisallowed(config: TranscriptionConfig): string | null {
  if (!switches().transcription) {
    return "transcription is switched off";
  }
  if (!config.ELEVENLABS_API_KEY) {
    return "ElevenLabs API key is not set";
  }
  if (isLocalOnly(config)) {
    return "transcriber is local: audio stays on the Mac";
  }
  return null;
}

// One POST of an Ogg Opus file to the service, and what its answer means. Busy while transcription
// is switched off (the caller tries again later).
async function post<T>(
  config: IdentityConfig,
  path: string,
  ogg: Uint8Array,
  schema: z.ZodType<T>,
  {
    headers = {},
    signal,
  }: { headers?: Record<string, string>; signal?: AbortSignal } = {}
): Promise<{ answer: T } | Unanswered> {
  if (!switches().transcription) {
    return { error: "identity_busy", retryAfter: "3600" };
  }
  if (!speechServiceSet(config)) {
    return {
      error: "identity_unavailable",
      message: "IDENTITY_URL or IDENTITY_SECRET is not set",
    };
  }
  let res: Response;
  try {
    res = await fetch(new URL(path, config.IDENTITY_URL), {
      body: ogg as BodyInit,
      headers: {
        "Content-Type": "audio/ogg",
        "X-Identity-Secret": config.IDENTITY_SECRET,
        ...headers,
      },
      method: "POST",
      // A caller that left closes the connection: the service drops its work before it runs.
      signal: AbortSignal.any([
        AbortSignal.timeout(130_000),
        ...(signal ? [signal] : []),
      ]),
    });
  } catch (error) {
    return { error: "identity_unavailable", message: String(error) };
  }
  return parseSpeechServiceAnswer(res, schema);
}

// What the service's response means.
async function parseSpeechServiceAnswer<T>(
  res: Response,
  schema: z.ZodType<T>
): Promise<{ answer: T } | Unanswered> {
  if (res.status === 503) {
    return {
      error: "identity_busy",
      retryAfter: res.headers.get("Retry-After") ?? "5",
    };
  }
  // A body cut off or not JSON reads as no answer.
  if (res.status === 400 || res.status === 413) {
    return {
      error: "invalid_audio",
      message: await res.text().catch(() => "unreadable"),
    };
  }
  const parsed = schema.safeParse(
    res.ok ? await res.json().catch(() => null) : null
  );
  return parsed.success
    ? { answer: parsed.data }
    : {
        error: "identity_unavailable",
        message: `the speech service answered ${res.status}`,
      };
}

// The ranges one call carries: the speaker model takes up to 4 s for a 30 s clip (0.7 s for a usual
// one, measured on the Mac, 11 Nov 2026), and a call must end within the service's 120 s.
const RANGES_PER_CALL = 25;

// One embedding per `[start, end]` range (seconds) of an Ogg Opus file, in order; null for a range
// the service could not use (past the end of the audio, or under half a second). `isHeld` is asked
// before each call, as the audio leaves: null when it held one back.
export async function embedRanges(
  config: IdentityConfig,
  ogg: Uint8Array,
  ranges: [number, number][],
  isHeld: () => boolean
): Promise<{ embeddings: (Embedding | null)[] } | Unanswered | null> {
  const embeddings: (Embedding | null)[] = [];
  for (let i = 0; i < ranges.length; i += RANGES_PER_CALL) {
    if (isHeld()) {
      return null;
    }
    // biome-ignore lint/performance/noAwaitInLoops: the service has one worker
    const said = await post(config, "/embed-ranges", ogg, Ranges, {
      headers: {
        "X-Ranges": JSON.stringify(ranges.slice(i, i + RANGES_PER_CALL)),
      },
    });
    if (!("answer" in said)) {
      return said;
    }
    const { embeddings: some, ...model } = said.answer;
    embeddings.push(...some.map((e) => e && { ...e, ...model }));
  }
  return { embeddings };
}

// A block's turns, languages and words (route-turns.ts decides what goes to Scribe). `signal`: its
// caller left.
export async function transcribeBlock(
  config: TranscriptionConfig,
  ogg: Uint8Array,
  signal?: AbortSignal,
  priority: Priority = "ordinary"
): Promise<{ heard: Heard } | Unanswered> {
  const said = await post(config, "/transcribe", ogg, Heard, {
    // The owner waiting at a field: the service's own waiting place, ahead of every other request.
    headers: priority === "interactive" ? { "X-Priority": "interactive" } : {},
    signal,
  });
  return "answer" in said ? { heard: said.answer } : said;
}
