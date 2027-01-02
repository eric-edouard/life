// What every route file shares: the error shape, the 400 for invalid input, small helpers.
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";

import { oggOpusSeconds } from "../cut/index";
import { OffsetInstant } from "../shared/index";

const errorCodes = [
  "audio_hash_mismatch",
  "audio_store_unavailable",
  "held",
  "identity_busy",
  "identity_unavailable",
  "intelligence_unavailable",
  "internal_error",
  "invalid_audio",
  "invalid_request",
  "invalid_state",
  "not_found",
  "page_conflict",
  "payload_too_large",
  "search_unavailable",
  "send_whole",
  "transcription_failed",
  "transcription_off",
] as const;
export const ApiError = z
  .object({ error: z.enum(errorCodes), message: z.string() })
  .openapi("Error");

export const VOICE_CLIENT_ID_HEADER = "x-life-client-id";

export interface ApiEnv {
  Variables: { isMapToken: boolean; isProxyToken: boolean };
}

/** Verified pairing id from Life's proxy; null for any other token or an absent/invalid header. */
export const callerClientIdOf = (c: {
  get: (key: "isProxyToken") => boolean;
  req: { header: (name: string) => string | undefined };
}): string | null => {
  if (!c.get("isProxyToken")) {
    return null;
  }
  const raw = c.req.header(VOICE_CLIENT_ID_HEADER)?.trim();
  return raw !== undefined && raw !== "" && raw.length <= 500 ? raw : null;
};

// Each domain's routes, answering invalid input in the routes' error shape.
export const router = () =>
  new OpenAPIHono<ApiEnv>({
    defaultHook: (result, c) =>
      result.success
        ? undefined
        : c.json(
            {
              error: "invalid_request" as const,
              message: result.error.message,
            },
            400
          ),
  });

/** A Live Activity's ask, as its rows are keyed: Swift writes a UUID in capitals, Life in small letters. */
export const ActivityAskId = z.uuid().toLowerCase();

export const IdParam = z.object({ id: z.uuid() });
// A page batch's first index, in the path. Coerced, it would document as optional and nullable, which no client
// generator accepts for a path parameter.
export const FirstPage = z.coerce
  .number()
  .int()
  .min(0)
  .openapi({ minimum: 0, param: { required: true }, type: "integer" });
// A supported source, in routes and in audio keys (audio-store.ts): a Pendant's deviceID (no colon) or
// `import:<oldId>` (matching `ImportedRecordingId`), never `.` or `..`.
export const SourceId = z
  .string()
  .regex(/^(?!\.{1,2}$)(?:import:[A-Za-z0-9._-]{1,121}|[A-Za-z0-9._-]{1,128})$/)
  .describe("A Pendant's deviceID or import:<oldId>");
export const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { "application/json": { schema } },
  description,
});
export const notFound = json(ApiError, "No such job or transcript");
export const Stored = z.object({ stored: z.boolean() });
// A notice's answer: `sent` once Apple or Google took it for one phone, else `reason` (`no_token`: no phone has given a token,
// `not_for_android`: only Android phones have and none takes this kind, or Apple's or Google's own).
export const Notified = Stored.extend({
  reason: z.string().optional(),
  sent: z.boolean(),
});
// transcript.ts `timedWords`: what the phone lights while the words play.
export const TimedWords = z
  .array(z.tuple([z.int(), z.int(), z.int()]))
  .describe(
    "Each word: start and end in ms from the passage's start, and its UTF-16 length in the text with the spacing before it (none before the first)"
  )
  .openapi("TimedWords");

export const payloadTooLarge = (maxSize: number) => ({
  error: "payload_too_large" as const,
  message: `body over ${maxSize} bytes`,
});

// Refuses a body past `maxSize` bytes before it is read in full.
export const sizeLimit = (maxSize: number) =>
  bodyLimit({ maxSize, onError: (c) => c.json(payloadTooLarge(maxSize), 413) });

// A short recording from the phone (a field's dictation, a chat voice note): Ogg Opus of at most
// 16 MB and 10 minutes.
export const shortOggLimit = sizeLimit(16 * 1024 * 1024);
export const ShortOggBody = {
  content: {
    "audio/ogg": {
      schema: z.string().openapi({ format: "binary", type: "string" }),
    },
  },
  required: true,
};
export const shortOggRefusals = {
  400: json(ApiError, "Not Ogg Opus, or longer than 10 minutes"),
  413: json(ApiError, "Over 16 MB"),
};
export const invalidShortOgg = {
  error: "invalid_audio" as const,
  message: "audio must be Ogg Opus of at most 10 minutes",
};
// Its length in seconds, or null when it is not a short recording.
export const shortOggSecondsOf = (bytes: Uint8Array) => {
  const seconds = oggOpusSeconds(bytes);
  return seconds !== null && seconds <= 600 ? seconds : null;
};

/** Reads an Ogg Opus request body and validates optional content-type and duration bounds. */
export async function readShortOgg(
  c: {
    req: {
      arrayBuffer: () => Promise<ArrayBuffer>;
      header: (name: string) => string | undefined;
    };
  },
  {
    maxSeconds,
    minSeconds = 0,
    requireOggType = false,
  }: {
    maxSeconds?: number;
    minSeconds?: number;
    requireOggType?: boolean;
  } = {}
): Promise<{ bytes: Uint8Array<ArrayBuffer>; seconds: number } | null> {
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (
    requireOggType &&
    c.req.header("content-type")?.split(";")[0]?.trim() !== "audio/ogg"
  ) {
    return null;
  }
  const seconds = shortOggSecondsOf(bytes);
  if (
    seconds === null ||
    seconds < minSeconds ||
    (maxSeconds !== undefined && seconds > maxSeconds)
  ) {
    return null;
  }
  return { bytes, seconds };
}

const spanValid =
  (maxMs: number) =>
  (q: { from: string; to: string }): boolean => {
    const span = Date.parse(q.to) - Date.parse(q.from);
    return span >= 0 && span <= maxMs;
  };

/** Query schema for an ISO instant span `from..to` where `0 <= to - from <= maxMs`. */
export const spanQuery = (maxMs: number, message: string) =>
  z
    .object({ from: OffsetInstant, to: OffsetInstant })
    .refine(spanValid(maxMs), { message });

/** Adds the `0 <= to - from <= maxMs` span constraint to a query schema carrying `from` and `to`. */
export const withSpanLimit = <
  T extends z.ZodType<{ from: string; to: string }>,
>(
  schema: T,
  maxMs: number,
  message: string
) => schema.refine(spanValid(maxMs), { message });
