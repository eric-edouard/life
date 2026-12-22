// Client for the speech service (apps/identity): speaker embeddings for recognition, and a block's
// speaker turns, languages and words for transcription. Audio is forwarded from memory and never
// stored; only what comes back is kept, with its provenance.
import { z } from "zod";

import type { Switches } from "../store/index";
import { switches } from "../store/index";
import type {
  CloudSpeechScope,
  IdentityConfig,
  TranscriptionConfig,
} from "./config";
import type { Priority } from "./mai-slots";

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

export type Embedding = NonNullable<
  z.infer<typeof Ranges>["embeddings"][number]
> &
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

// Fast composer dictation answer from POST /dictate: Parakeet Ultra words, plus clip-level language on finals.
export const Dictated = z.object({
  durationSeconds: z.number().nonnegative(),
  language: z.string().nullish(),
  models: z.record(z.string(), z.string()),
  words: z.array(
    z.object({ end: z.number(), start: z.number(), text: z.string() })
  ),
});
export type Dictated = z.infer<typeof Dictated>;

// Interactive composer dictation priority lease: holds off ordinary (never a wake's) /transcribe and
// /embed-ranges dispatches while live composer dictation is in flight plus a short tail across consecutive streaming ticks.
const DICTATION_PRIORITY_TAIL_MS = 3000;
let dictationInFlight = 0;
let dictationHoldUntil = 0;

export const isDictationPriorityActive = (): boolean =>
  dictationInFlight > 0 || performance.now() < dictationHoldUntil;

export const withDictationPriority = async <T>(
  work: () => Promise<T>,
  tailMs = DICTATION_PRIORITY_TAIL_MS
): Promise<T> => {
  dictationInFlight += 1;
  try {
    return await work();
  } finally {
    dictationInFlight -= 1;
    dictationHoldUntil = Math.max(
      dictationHoldUntil,
      performance.now() + tailMs
    );
  }
};

// The speech service is set up: its address and the secret it shares, both or neither.
export const speechServiceSet = (
  config: IdentityConfig
): config is IdentityConfig & {
  IDENTITY_SECRET: string;
  IDENTITY_URL: string;
} =>
  config.IDENTITY_URL !== undefined &&
  config.IDENTITY_URL !== "" &&
  config.IDENTITY_SECRET !== undefined &&
  config.IDENTITY_SECRET !== "";

/** The speech service also hears words. One that only recognizes voices refuses `/transcribe` and `/dictate`. */
export const isSpeechServiceTranscribing = (
  config: IdentityConfig
): config is IdentityConfig & {
  IDENTITY_SECRET: string;
  IDENTITY_URL: string;
} => speechServiceSet(config) && config.IDENTITY_TRANSCRIPTION !== "off";

const isCloudChoice = (mode: string): mode is "hybrid" | "mai" =>
  mode === "hybrid" || mode === "mai";

const isCloudGranted = (config: TranscriptionConfig, mode: "hybrid" | "mai") =>
  Boolean(config.OPENROUTER_API_KEY) && config.LIFE_CLOUD_SPEECH_SCOPE === mode;

/** Effective transcriber mode for this config: `"local"` unless the DB switch, API key, and host grant all match `"hybrid"` or `"mai"`. */
export const effectiveTranscriber = (
  config: TranscriptionConfig
): Switches["transcriber"] => {
  const mode = switches().transcriber;
  return isCloudChoice(mode) && isCloudGranted(config, mode) ? mode : "local";
};

/** What a MAI send is for: the transcriber's `hybrid` turns or `mai` whole recording, or a `wake` clip. */
export type MaiUse = CloudSpeechScope | "wake";

/**
 * Why MAI cannot be called now for every use in `required`, or null when each is explicitly authorized: by switch,
 * host ceiling and key for the transcriber's; by `wakeClipDisallowed` for a wake clip.
 */
export function maiDisallowed(
  config: TranscriptionConfig,
  required?: MaiUse | MaiUse[]
): string | null {
  const uses = Array.isArray(required) ? required : [required];
  if (uses.length === 0) {
    return "no MAI use is named";
  }
  for (const use of uses) {
    const why =
      use === "wake"
        ? wakeClipDisallowed(config)
        : transcriberDisallowed(config, use);
    if (why !== null) {
      return why;
    }
  }
  return null;
}

/**
 * Why a marked job's wake clip cannot go to MAI now: his `heyLife` and `heyLifeTranscriber` (`mai`) switches, and
 * the host's own grant (`LIFE_WAKE_CLIP_GRANTED`, given only for that choice) with the key. Null when all hold.
 */
export function wakeClipDisallowed(config: TranscriptionConfig): string | null {
  if (!switches().transcription) {
    return "transcription is switched off";
  }
  if (!switches().heyLife) {
    return "Hey Life is off";
  }
  if (switches().heyLifeTranscriber !== "mai") {
    return "Hey Life transcriber is local: audio stays on the Mac";
  }
  if (config.wakeClipGranted !== true) {
    return "the wake clip's cloud send is not granted";
  }
  if (
    config.OPENROUTER_API_KEY === undefined ||
    config.OPENROUTER_API_KEY === ""
  ) {
    return "OpenRouter API key is not set";
  }
  return null;
}

function transcriberDisallowed(
  config: TranscriptionConfig,
  required?: CloudSpeechScope
): string | null {
  if (!switches().transcription) {
    return "transcription is switched off";
  }
  const mode = switches().transcriber;
  if (!isCloudChoice(mode)) {
    return "transcriber is local: audio stays on the Mac";
  }
  if (
    config.OPENROUTER_API_KEY === undefined ||
    config.OPENROUTER_API_KEY === ""
  ) {
    return "OpenRouter API key is not set";
  }
  if (config.LIFE_CLOUD_SPEECH_SCOPE === undefined) {
    return "cloud speech scope is not granted";
  }
  if (config.LIFE_CLOUD_SPEECH_SCOPE !== mode) {
    return "cloud speech scope does not match transcriber";
  }
  if (required && mode !== required) {
    return "transcription choice changed";
  }
  return null;
}

/** Why remote composer dictation via MAI cannot be called now, or null when explicitly granted by the host. */
/** Why remote composer dictation via MAI cannot be called now, or undefined when explicitly granted by the host. */
export const remoteDictationDisallowed = (
  config: TranscriptionConfig
):
  | "remote dictation is not granted"
  | "OpenRouter API key is not set"
  | undefined => {
  if (config.remoteDictationGranted !== true) {
    return "remote dictation is not granted";
  }
  if (
    config.OPENROUTER_API_KEY === undefined ||
    config.OPENROUTER_API_KEY === ""
  ) {
    return "OpenRouter API key is not set";
  }
  return undefined;
};

// One POST of an Ogg Opus file to the service, and what its answer means. Busy while transcription
// is switched off (the caller tries again later).
async function post<T>(
  config: IdentityConfig,
  path: string,
  ogg: Uint8Array,
  schema: z.ZodType<T>,
  {
    headers = {},
    proxy,
    redirect,
    signal,
  }: {
    headers?: Record<string, string>;
    proxy?: false;
    redirect?: RequestRedirect;
    signal?: AbortSignal;
  } = {}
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
      ...(proxy === false ? { proxy: false } : {}),
      redirect,
      // A caller that left closes the connection: the service drops its work before it runs.
      signal: AbortSignal.any([
        AbortSignal.timeout(130_000),
        ...(signal ? [signal] : []),
      ]),
    });
  } catch (error) {
    return { error: "identity_unavailable", message: String(error) };
  }
  return await parseSpeechServiceAnswer(res, schema);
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
  isHeld: () => boolean,
  priority: Priority = "ordinary",
  {
    localOnly = false,
    signal,
  }: { localOnly?: boolean; signal?: AbortSignal } = {}
): Promise<{ embeddings: (Embedding | null)[] } | Unanswered | null> {
  if (localOnly) {
    if (!speechServiceSet(config)) {
      return {
        error: "identity_unavailable",
        message: "IDENTITY_URL or IDENTITY_SECRET is not set",
      };
    }
    const url = new URL("/embed-ranges", config.IDENTITY_URL);
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "[::1]"].includes(url.hostname)
    ) {
      return {
        error: "identity_unavailable",
        message: "No local speech service",
      };
    }
  }
  const embeddings: (Embedding | null)[] = [];
  for (let i = 0; i < ranges.length; i += RANGES_PER_CALL) {
    if (isHeld()) {
      return null;
    }
    // A wake's ranges go even under dictation: a "Hey Life" preview must not hold its own ask.
    if (priority === "ordinary" && isDictationPriorityActive()) {
      return { error: "identity_busy", retryAfter: "2" };
    }
    const said = await post(config, "/embed-ranges", ogg, Ranges, {
      headers: {
        ...(priority === "interactive" && { "X-Priority": "interactive" }),
        "X-Ranges": JSON.stringify(ranges.slice(i, i + RANGES_PER_CALL)),
      },
      proxy: false,
      redirect: "error",
      signal,
    });
    if (!("answer" in said)) {
      return said;
    }
    const { embeddings: some, ...model } = said.answer;
    embeddings.push(...some.map((e) => e && { ...e, ...model }));
  }
  return { embeddings };
}

// A block's turns, languages and words (route-turns.ts decides what goes to MAI). `signal`: its
// caller left.
export async function transcribeBlock(
  config: TranscriptionConfig,
  ogg: Uint8Array,
  signal?: AbortSignal,
  priority: Priority = "ordinary"
): Promise<{ heard: Heard } | Unanswered> {
  if (priority === "ordinary" && isDictationPriorityActive()) {
    return { error: "identity_busy", retryAfter: "2" };
  }
  const said = await post(config, "/transcribe", ogg, Heard, {
    // The owner waiting at a field: the service's own waiting place, ahead of every other request.
    headers: priority === "interactive" ? { "X-Priority": "interactive" } : {},
    signal,
  });
  return "answer" in said ? { heard: said.answer } : said;
}

export const isLocalSpeechService = (config: IdentityConfig): boolean =>
  isSpeechServiceTranscribing(config) &&
  ["127.0.0.1", "localhost", "[::1]"].includes(
    new URL(config.IDENTITY_URL).hostname
  );

// Composer recordings may only reach the speech helper on this computer, even on a redirect.
// Uses POST /dictate with full pipeline priority (Parakeet-only on previews; clip-level language on finals).
export const transcribeComposer = async (
  config: IdentityConfig,
  ogg: Uint8Array,
  {
    isPreview = false,
    signal,
  }: { isPreview?: boolean; signal?: AbortSignal } = {}
): Promise<{ answer: Dictated } | Unanswered> => {
  if (!isLocalSpeechService(config)) {
    return {
      error: "identity_unavailable",
      message: "No local speech service",
    };
  }
  const previewHeader = "X-Preview";
  return await withDictationPriority(() =>
    post(config, "/dictate", ogg, Dictated, {
      headers: {
        "X-Priority": "interactive",
        ...(isPreview ? { [previewHeader]: "1" } : {}),
      },
      redirect: "error",
      signal,
    })
  );
};
