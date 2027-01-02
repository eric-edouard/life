import { isLocalHelper, localHttp } from "@life/server/src/core/local-http";
// Client for the speech service (apps/identity): speaker embeddings for recognition, and a block's
// speaker turns, languages and words for transcription. Audio is forwarded from memory and never
// stored; only what comes back is kept, with its provenance.
import { z } from "zod";

import { EMBEDDING_DIMENSIONS } from "../shared/index";
import { switches } from "../store/index";
import type { IdentityConfig, TranscriptionConfig } from "./config";
import type { Priority } from "./mai-slots";

const isLocalHttpUrl = (base: string, path = "/"): boolean => {
  try {
    localHttp(new URL(path, base));
    return true;
  } catch {
    return false;
  }
};

// Why a call can't be answered now.
export type Unanswered =
  | { error: "identity_busy"; retryAfter: string }
  | {
      error: "invalid_audio" | "identity_unavailable";
      message: string;
      /** Nothing listened, so the service never saw this audio. */
      unreached?: true;
    };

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

const Phrase = z.object({
  language: z.string(),
  /** Its probability of each language. */
  scores: z.record(z.string(), z.number()),
  /** Whether Parakeet wrote words for it. */
  worded: z.boolean(),
});
export type Phrase = z.infer<typeof Phrase>;

// Fast composer dictation answer from POST /dictate: Parakeet Ultra words, plus on finals what VoxLingua107 says of each phrase.
export const Dictated = z.object({
  durationSeconds: z.number().nonnegative(),
  models: z.record(z.string(), z.string()),
  phrases: z.array(Phrase),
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
    signal,
  }: {
    headers?: Record<string, string>;
    proxy?: false;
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
    const target = new URL(path, config.IDENTITY_URL);
    res = await fetch(target, {
      body: ogg.slice(),
      headers: {
        "Content-Type": "audio/ogg",
        "X-Identity-Secret": config.IDENTITY_SECRET,
        ...headers,
      },
      method: "POST",
      ...(proxy === false || isLocalHelper(target) ? { proxy: false } : {}),
      redirect: "error",
      // A caller that left closes the connection: the service drops its work before it runs.
      signal: AbortSignal.any([
        AbortSignal.timeout(130_000),
        ...(signal ? [signal] : []),
      ]),
    });
  } catch (error) {
    return {
      error: "identity_unavailable",
      message:
        signal?.aborted === true
          ? "Speech service request aborted"
          : "Speech service connection failed",
      // Bun 1.4 names it "ConnectionRefused", 1.5 "ECONNREFUSED".
      ...(error instanceof Error &&
        "code" in error &&
        (error.code === "ConnectionRefused" ||
          error.code === "ECONNREFUSED") && { unreached: true }),
    };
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
      message: `Speech service refused audio (HTTP ${res.status})`,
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

// `early` work (a "Hey Life" heard while he still talks) waits its turn in the service as ordinary work does, but
// isn't held off by the live words of that same ask. Marked `X-Early`, its voices are kept for the check that follows
// and no language is judged.
type SpeechPriority = Priority | "early";

// One embedding per `[start, end]` range (seconds) of an Ogg Opus file, in order; null for a range
// the service could not use (past the end of the audio, or under half a second). `isHeld` is asked
// before each call, as the audio leaves: null when it held one back. `keepsPartial`: when a later call fails, the
// embeddings read before it, one for each of the first ranges.
export async function embedRanges(
  config: IdentityConfig,
  ogg: Uint8Array,
  ranges: [number, number][],
  isHeld: () => boolean,
  priority: SpeechPriority = "ordinary",
  {
    keepsPartial = false,
    localOnly = false,
    signal,
  }: { keepsPartial?: boolean; localOnly?: boolean; signal?: AbortSignal } = {}
): Promise<{ embeddings: (Embedding | null)[] } | Unanswered | null> {
  if (localOnly) {
    if (!speechServiceSet(config)) {
      return {
        error: "identity_unavailable",
        message: "IDENTITY_URL or IDENTITY_SECRET is not set",
      };
    }
    if (!isLocalHttpUrl(config.IDENTITY_URL, "/embed-ranges")) {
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
      return keepsPartial && i > 0
        ? { embeddings }
        : { error: "identity_busy", retryAfter: "2" };
    }
    const said = await post(config, "/embed-ranges", ogg, Ranges, {
      headers: {
        ...(priority === "interactive" && { "X-Priority": "interactive" }),
        ...(priority === "early" && { "X-Early": "1" }),
        "X-Ranges": JSON.stringify(ranges.slice(i, i + RANGES_PER_CALL)),
      },
      proxy: false,
      signal,
    });
    if (!("answer" in said)) {
      return keepsPartial && i > 0 ? { embeddings } : said;
    }
    const { embeddings: some, ...model } = said.answer;
    embeddings.push(...some.map((e) => e && { ...e, ...model }));
  }
  return { embeddings };
}

// A block's turns, languages and words (route-turns.ts decides what goes to MAI). `signal`: its
// caller left. `languages: false` skips VoxLingua107 when local-only mode won't route turns.
export async function transcribeBlock(
  config: TranscriptionConfig,
  ogg: Uint8Array,
  signal?: AbortSignal,
  priority: SpeechPriority = "ordinary",
  {
    languages = true,
    localOnly = false,
  }: {
    languages?: boolean;
    /** Voices his choice may not keep: they go to this computer's own speech service or nowhere. */
    localOnly?: boolean;
  } = {}
): Promise<{ heard: Heard } | Unanswered> {
  if (localOnly && !isLocalSpeechService(config)) {
    return {
      error: "identity_unavailable",
      message: "No local speech service",
    };
  }
  if (priority === "ordinary" && isDictationPriorityActive()) {
    return { error: "identity_busy", retryAfter: "2" };
  }
  const said = await post(config, "/transcribe", ogg, Heard, {
    // The owner waiting at a field: the service's own waiting place, ahead of every other request.
    headers: {
      ...(priority === "interactive" && { "X-Priority": "interactive" }),
      ...(priority === "early" && { "X-Early": "1" }),
      ...(!languages && { "X-Languages": "0" }),
    },
    signal,
  });
  return "answer" in said ? { heard: said.answer } : said;
}

// Loads the models a wake's `/transcribe` and `/embed-ranges` use, where an idle stretch unloaded them. No audio goes.
export const warmSpeechService = async (
  config: IdentityConfig
): Promise<{ answer: unknown } | Unanswered> =>
  await post(
    config,
    "/warm",
    new Uint8Array(),
    z.object({ ok: z.literal(true) })
  );

export const isLocalSpeechService = (config: IdentityConfig): boolean =>
  isSpeechServiceTranscribing(config) && isLocalHttpUrl(config.IDENTITY_URL);

// Composer recordings may only reach the speech helper on this computer, never through a proxy or a redirect.
// Uses POST /dictate with full pipeline priority (Parakeet-only on previews; languages on finals).
// `isResumable`: the composer's own recording, so the service hears only what its earlier previews had not settled.
export const transcribeComposer = async (
  config: IdentityConfig,
  ogg: Uint8Array,
  {
    isPreview = false,
    isResumable = false,
    signal,
  }: { isPreview?: boolean; isResumable?: boolean; signal?: AbortSignal } = {}
): Promise<{ answer: Dictated } | Unanswered> => {
  if (!isLocalSpeechService(config)) {
    return {
      error: "identity_unavailable",
      message: "No local speech service",
    };
  }
  const previewHeader = "X-Preview";
  const resumableHeader = "X-Resumable";
  return await withDictationPriority(() =>
    post(config, "/dictate", ogg, Dictated, {
      headers: {
        "X-Priority": "interactive",
        ...(isPreview ? { [previewHeader]: "1" } : {}),
        ...(isResumable ? { [resumableHeader]: "1" } : {}),
      },
      proxy: false,
      signal,
    })
  );
};
