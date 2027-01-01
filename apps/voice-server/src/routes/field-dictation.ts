import { createRoute, z } from "@hono/zod-openapi";
import { wakeAnchoredTextOf } from "@life/server/src/core/wake-words";

import {
  hearPress,
  hearVerifiedHeyLife,
  NOT_VERIFIED,
  prepareVerifiedHeyLife,
  PRESS_WHO,
} from "../naming/index";
import type { Services } from "../services";
import { OffsetInstant } from "../shared/index";
import { quietIn, reportError, switches } from "../store/index";
import type { HeardWord, Said } from "../transcribe/index";
import { composerDictation, heldRecordings } from "../transcribe/index";
import {
  ApiError,
  invalidShortOgg,
  json,
  router,
  ShortOggBody,
  shortOggLimit,
  shortOggRefusals,
  shortOggSecondsOf,
} from "./common";

const NOT_KEPT = { "Cache-Control": "no-store" };
const STATUS = {
  held: 503,
  transcription_off: 503,
  identity_busy: 503,
  invalid_audio: 400,
  transcription_failed: 502,
} as const;

const COMPOSER_DESCRIPTION =
  "A dictation the phone doubted (Ogg Opus, at most 10 minutes), heard ahead of all other work. What it sends while " +
  "he speaks (`X-Preview: 1`) is heard by loopback Parakeet Ultra alone, never the cloud. A final stays on it too, " +
  "heard on from the last preview, unless `voice.transcriber` and `LIFE_CLOUD_SPEECH_SCOPE` both say `hybrid` and a " +
  "stretch is in a language Parakeet doesn't have (MAI through OpenRouter on Azure, zero data retention requested and " +
  "data collection denied, hears only identified nonlocal turns of at least one second), or both say `mai` (MAI hears " +
  "it whole). `unsure`: Parakeet kept a stretch in a language it can't write, so some words may be wrong; all of it in one, and there are no words. 503 when " +
  "nothing was billed, 502 when MAI failed or left a turn without words. No audio or words are kept past the retry. " +
  "Device token only. A request may carry only what is new: with `X-Recording` (an id for one recording), " +
  "`X-Kept` (how many of its first bytes this computer holds) and `X-Sha256` (of the whole recording so far), " +
  "the body is the bytes after those. A preview's `held` says how many are now kept, in memory, until the " +
  "final or a minute of silence. 409 `send_whole` when what is kept doesn't match: nothing was heard, send it all.";

const HEY_LIFE_DESCRIPTION =
  "A \"Hey Life\" ask's live words while he speaks: the pendant's Ogg Opus from `from` to `to` (trimmed to the " +
  "wake pre-roll through the newest frame), heard as a preview by the Mac's local Parakeet, never MAI. Any text " +
  "before the matched greeting is stripped, and an absent or bare greeting withholds text (returns empty " +
  "`text`). The real ask still comes the normal way; these words are only shown on his phone. Held (503 `held`) " +
  "while a stretch to leave out touches it (a quiet range), and refused (503 `transcription_off`) while Hey Life or transcription is off. Nothing is kept. " +
  "`words` are the pieces `text` is made of, each with its `start` and `end` in seconds from the start of this " +
  "request's audio: from the greeting on, or all of them with `continuation=1`. " +
  "Device token only.";

// The longest stretch one preview names: the 10 minutes a short Ogg holds.
const MAX_SPAN_MS = 10 * 60_000;
// A pendant press clip is at most 30 s, with a 2 s tolerance for one packet page.
const MAX_PRESS_SECONDS = 32;
const MAX_PRESS_SPAN_MS = MAX_PRESS_SECONDS * 1000;
// How much longer than `from`..`to` its audio may run (Opus framing, clock rounding) before the
// stamps can't be trusted to bound it.
const SPAN_SLACK_MS = 1000;

// Why a live clip of the pendant's `from`..`to` may not reach the speech service now, or null: the pipeline's own
// rule, so no quiet range is heard.
// Audio longer than `from`..`to` is held too: its stamps would not bound what it holds.
function dictationClipHeld(
  db: Services["db"],
  [from, to]: [number, number],
  seconds: number | null,
  { requireHeyLife }: { requireHeyLife: boolean }
): { error: "held" | "transcription_off"; message: string } | null {
  const { heyLife, transcription } = switches();
  if (!transcription || (requireHeyLife && !heyLife)) {
    return {
      error: "transcription_off",
      message: requireHeyLife ? "Hey Life is off" : "Transcription is off",
    };
  }
  if (seconds !== null && seconds * 1000 > to - from + SPAN_SLACK_MS) {
    return { error: "held", message: "its audio runs past from..to" };
  }
  return quietIn(db, [from - SPAN_SLACK_MS, to]).length
    ? { error: "held", message: "a stretch to leave out touches it" }
    : null;
}

const heyLifePreviewHeld = (
  db: Services["db"],
  span: [number, number],
  seconds: number | null
) => dictationClipHeld(db, span, seconds, { requireHeyLife: true });

const PRESS_DESCRIPTION =
  "A pendant press's live clip (Ogg Opus, at most 30 s with one packet page of slack), bounded by `from`..`to`. " +
  "Heard once on this computer's local speech service at interactive priority, never MAI. One clean sample per " +
  "speaker is compared against his voice profile: `owner` only when confirmed his, `other` when clearly not his, " +
  "and `unsure` for everything else (short, overlapping, unplaced, or no profile). Neighbouring turns of the same " +
  "`who` are joined; silence returns `turns: []`. Held (503 `held`) when a quiet range touches it before or during " +
  "hearing or audio runs past `from`..`to`; refused (503 `transcription_off`) while transcription is off; recording " +
  "choices in force over the clip drop disallowed turns. Nothing is kept: only numbers are logged in `press.heard`. " +
  "Device token only.";

const PressDictationTurns = z
  .object({
    turns: z.array(
      z.object({
        text: z.string(),
        who: z.enum(PRESS_WHO),
      })
    ),
  })
  .openapi("PressDictationTurns");

const DictationWords = z
  .object({
    held: z.number().int().optional(),
    text: z.string(),
    unsure: z.literal(true).optional(),
  })
  .openapi("DictationWords");

const HEY_LIFE_VERIFIED_DESCRIPTION =
  "A \"Hey Life\" ask's words verified as his, for his phone to send by itself at his speech end: the pendant's Ogg " +
  "Opus from `from` (the wake, with any opening tail) to `to`, held like the preview (a stretch to leave out, Hey " +
  "Life or transcription off). The Mac's local speech service hears its speaker turns and words, never MAI. Under " +
  '`heyLifeCheck` = `wake` (the default), `text` starts at the first "Hey Life" whose voice is confirmed his ' +
  "(clean >=1.5 s stretch of its turn, or a later turn of the same speaker label), cuts clearly non-owner speakers " +
  "after it, and sets `isPartlyUnconfirmed: true` when any kept word is not in a turn confirmed his. " +
  "In either mode, a phone wake recovered from a close opening sound-alike requires its own confirmed turn and " +
  "always sets `isPartlyUnconfirmed: true` so outgoing messages wait for a tap. Under " +
  "`everything` (and for continuations), every kept word must be in a clean >=1.5 s turn confirmed his, and an " +
  "unsure or too short post-wake turn gives none; else `text` is null with `why`, and the pendant's ask stays his " +
  "ask. Nothing is kept: the server logs a reason, counts and times, never words. Device token only.";

const HeyLifeVerifiedWords = z
  .object({
    isPartlyUnconfirmed: z.literal(true).optional(),
    text: z.string().nullable(),
    why: z.enum(NOT_VERIFIED).optional(),
  })
  .openapi("HeyLifeVerifiedWords");

const HeyLifeLiveWords = z
  .object({
    text: z.string(),
    words: z.array(
      z.object({ end: z.number(), start: z.number(), text: z.string() })
    ),
  })
  .openapi("HeyLifeLiveWords");

/**
 * The words `text` is made of, `text` being the end of what `words` say: those before it are left out, and the one it
 * starts inside keeps only its part.
 */
function wordsEnding(text: string, words: readonly HeardWord[]): HeardWord[] {
  let left =
    words
      .map((w) => w.text)
      .join(" ")
      .trimEnd().length - text.length;
  return words.flatMap((w) => {
    const said = w.text.slice(Math.max(0, left)).trim();
    left -= w.text.length + 1;
    return said && text ? [{ end: w.end, start: w.start, text: said }] : [];
  });
}

type DictationResponses = typeof shortOggRefusals & {
  200: ReturnType<typeof json<typeof DictationWords>>;
  502: ReturnType<typeof json<typeof ApiError>>;
  503: ReturnType<typeof json<typeof ApiError>>;
};

const DICTATION_RESPONSES: DictationResponses = {
  200: json(DictationWords, "Its words; empty when nothing was heard"),
  ...shortOggRefusals,
  502: json(ApiError, "Some of its words are missing: say it again"),
  503: json(ApiError, "Not now, nothing charged: say it again"),
};

type DictationHearOnce = ReturnType<typeof composerDictation>;

const HTTP_OK = 200;

interface DictationHeaders {
  isPreview: boolean;
  isResumable: boolean;
  received?: { bytes: number; bodyMs: number };
  signal: AbortSignal;
}

const handleDictation = async (
  hearOnce: DictationHearOnce,
  bytes: Uint8Array,
  { isPreview, isResumable, received, signal }: DictationHeaders
): Promise<Said> => {
  const since = performance.now();
  const seconds = shortOggSecondsOf(bytes);
  return seconds === null
    ? invalidShortOgg
    : await hearOnce(bytes, seconds, since, {
        isPreview,
        isResumable,
        received,
        signal,
      });
};

// The composer's request as the whole recording it stands for (the body itself without `X-Recording`), or null when
// the earlier part it counts on isn't held here.
const composerRecording = (
  held: ReturnType<typeof heldRecordings>,
  header: (name: string) => string | undefined,
  body: Uint8Array
): Uint8Array | null => {
  const id = header("x-recording");
  if (id === undefined) {
    return body;
  }
  const bytes = held.whole(
    id,
    Number(header("x-kept")),
    header("x-sha256") ?? "",
    body
  );
  if (header("x-preview") !== "1") {
    held.finish(id);
  }
  return bytes;
};

export function dictationRoutes({
  config,
  db,
  worker,
}: Pick<Services, "config" | "db" | "worker">) {
  const heyLifePreviewQueryBase = z.object({
    continuation: z.literal("1").optional(),
    from: OffsetInstant,
    to: OffsetInstant,
  });
  const spanValid = (q: { from: string; to: string }) =>
    Date.parse(q.from) <= Date.parse(q.to) &&
    Date.parse(q.to) - Date.parse(q.from) <= MAX_SPAN_MS;
  const spanMsg = { message: "from must be before to, at most 10 minutes" };
  const heyLifePreviewQuery = heyLifePreviewQueryBase.refine(
    spanValid,
    spanMsg
  );
  const heyLifeVerifiedQuery = heyLifePreviewQueryBase
    .extend({ partlyUnconfirmed: z.literal("1").optional() })
    .refine(spanValid, spanMsg);
  const pressQuery = z
    .object({ from: OffsetInstant, to: OffsetInstant })
    .refine(
      (q) =>
        Date.parse(q.from) <= Date.parse(q.to) &&
        Date.parse(q.to) - Date.parse(q.from) <= MAX_PRESS_SPAN_MS,
      {
        message: `from must be before to, at most ${MAX_PRESS_SECONDS} seconds`,
      }
    );
  const composer = composerDictation({ config, db, worker });
  const held = heldRecordings();
  const routes = router();
  routes.openapi(
    createRoute({
      description: HEY_LIFE_DESCRIPTION,
      method: "post",
      middleware: [shortOggLimit] as const,
      path: "/dictation/hey-life",
      request: {
        body: ShortOggBody,
        query: heyLifePreviewQuery,
      },
      responses: {
        ...DICTATION_RESPONSES,
        200: json(HeyLifeLiveWords, "Its words; empty when nothing was heard"),
        503: json(
          ApiError,
          "No words this time, nothing kept: `held` (a stretch to leave out touches it, or its audio " +
            "runs past from..to), `transcription_off`, or `identity_busy` (no local speech service)"
        ),
      },
    }),
    async (c) => {
      const { continuation, from, to } = c.req.valid("query");
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const span: [number, number] = [Date.parse(from), Date.parse(to)];
      const seconds = shortOggSecondsOf(bytes);
      const said =
        heyLifePreviewHeld(db, span, seconds) ??
        (await handleDictation(composer, bytes, {
          isPreview: true,
          isResumable: false,
          signal: c.req.raw.signal,
        }));
      if ("text" in said) {
        const text =
          continuation === "1"
            ? said.text.trim()
            : (wakeAnchoredTextOf(said.text) ?? "");
        // Only an ask of his wake: its voices are compared while he goes on.
        if (text && seconds !== null) {
          void prepareVerifiedHeyLife({ config, db }, bytes, span, seconds, {
            continuation: continuation === "1",
          }).catch((error: unknown) => reportError(db, "heyLife", error));
        }
        return c.json(
          { text, words: wordsEnding(text, said.words ?? []) },
          HTTP_OK,
          NOT_KEPT
        );
      }
      return c.json(said, STATUS[said.error], NOT_KEPT);
    }
  );
  routes.openapi(
    createRoute({
      description: HEY_LIFE_VERIFIED_DESCRIPTION,
      method: "post",
      middleware: [shortOggLimit] as const,
      path: "/dictation/hey-life/verified",
      request: { body: ShortOggBody, query: heyLifeVerifiedQuery },
      responses: {
        200: json(HeyLifeVerifiedWords, "His words, or null and why not"),
        ...shortOggRefusals,
        503: json(
          ApiError,
          "Not now, nothing kept: `held` (a stretch to leave out touches it, its audio runs past from..to, or it holds a " +
            "language local speech doesn't hear), `transcription_off`, or `identity_busy`"
        ),
      },
    }),
    async (c) => {
      const { continuation, from, partlyUnconfirmed, to } =
        c.req.valid("query");
      const span: [number, number] = [Date.parse(from), Date.parse(to)];
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const seconds = shortOggSecondsOf(bytes);
      if (seconds === null) {
        return c.json(invalidShortOgg, STATUS.invalid_audio, NOT_KEPT);
      }
      const held = heyLifePreviewHeld(db, span, seconds);
      if (held) {
        return c.json(held, STATUS[held.error], NOT_KEPT);
      }
      const said = await hearVerifiedHeyLife(
        { config, db },
        bytes,
        span,
        c.req.raw.signal,
        undefined,
        { continuation: continuation === "1" }
      );
      if ("text" in said) {
        if (said.isPartlyUnconfirmed && partlyUnconfirmed !== "1") {
          return c.json(
            { text: null, why: "unsure_voice" as const },
            HTTP_OK,
            NOT_KEPT
          );
        }
        return c.json(
          {
            ...(said.isPartlyUnconfirmed && {
              isPartlyUnconfirmed: true as const,
            }),
            text: said.text,
          },
          HTTP_OK,
          NOT_KEPT
        );
      }
      if ("why" in said) {
        return c.json({ text: null, why: said.why }, HTTP_OK, NOT_KEPT);
      }
      return said.error === "invalid_audio"
        ? c.json(
            { error: "invalid_audio" as const, message: said.message },
            STATUS.invalid_audio,
            NOT_KEPT
          )
        : c.json(
            {
              error: "identity_busy" as const,
              message: "local speech service unavailable",
            },
            STATUS.identity_busy,
            NOT_KEPT
          );
    }
  );
  routes.openapi(
    createRoute({
      description: PRESS_DESCRIPTION,
      method: "post",
      middleware: [shortOggLimit] as const,
      path: "/dictation/press",
      request: { body: ShortOggBody, query: pressQuery },
      responses: {
        200: json(PressDictationTurns, "Time-ordered turns by speaker"),
        ...shortOggRefusals,
        400: json(ApiError, "Not Ogg Opus, or longer than 30 seconds"),
        503: json(
          ApiError,
          "Not now, nothing kept: `held` (a stretch to leave out touches it, or its audio runs past from..to), " +
            "`transcription_off`, or `identity_busy`"
        ),
      },
    }),
    async (c) => {
      const { from, to } = c.req.valid("query");
      const span: [number, number] = [Date.parse(from), Date.parse(to)];
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const seconds = shortOggSecondsOf(bytes);
      if (seconds === null || seconds > MAX_PRESS_SECONDS) {
        return c.json(
          {
            error: "invalid_audio" as const,
            message: "audio must be Ogg Opus of at most 30 seconds",
          },
          STATUS.invalid_audio,
          NOT_KEPT
        );
      }
      const held = dictationClipHeld(db, span, seconds, {
        requireHeyLife: false,
      });
      if (held) {
        return c.json(held, STATUS[held.error], NOT_KEPT);
      }
      const said = await hearPress(
        { config, db },
        bytes,
        span,
        c.req.raw.signal
      );
      if ("turns" in said) {
        return c.json({ turns: said.turns }, HTTP_OK, NOT_KEPT);
      }
      if (said.error === "held" || said.error === "language") {
        return c.json(
          {
            error: "held" as const,
            message:
              said.error === "held"
                ? "a stretch to leave out touches it"
                : "it holds a language this computer's own speech doesn't hear",
          },
          STATUS.held,
          NOT_KEPT
        );
      }
      return said.error === "invalid_audio"
        ? c.json(
            { error: "invalid_audio" as const, message: said.message },
            STATUS.invalid_audio,
            NOT_KEPT
          )
        : c.json(
            {
              error: "identity_busy" as const,
              message: "local speech service unavailable",
            },
            STATUS.identity_busy,
            NOT_KEPT
          );
    }
  );
  routes.openapi(
    createRoute({
      description: COMPOSER_DESCRIPTION,
      method: "post",
      middleware: [shortOggLimit] as const,
      path: "/dictation/composer",
      request: { body: ShortOggBody },
      responses: {
        ...DICTATION_RESPONSES,
        409: json(ApiError, "`send_whole`: the earlier part isn't kept here"),
      },
    }),
    async (c) => {
      const isPreview = c.req.header("x-preview") === "1";
      const since = performance.now();
      const body = new Uint8Array(await c.req.arrayBuffer());
      const received = {
        bodyMs: Math.round(performance.now() - since),
        bytes: body.length,
      };
      const bytes = composerRecording(held, (name) => c.req.header(name), body);
      if (bytes === null) {
        return c.json(
          { error: "send_whole" as const, message: "send it all" },
          409,
          NOT_KEPT
        );
      }
      const said = await handleDictation(composer, bytes, {
        isPreview,
        isResumable: true,
        received: isPreview ? undefined : received,
        signal: c.req.raw.signal,
      });
      if ("text" in said) {
        const isHeld = isPreview && c.req.header("x-recording") !== undefined;
        return c.json(
          {
            text: said.text,
            ...(isHeld ? { held: bytes.length } : {}),
            ...(said.unsure ? { unsure: said.unsure } : {}),
          },
          HTTP_OK,
          NOT_KEPT
        );
      }
      return c.json(said, STATUS[said.error], NOT_KEPT);
    }
  );
  return routes;
}
