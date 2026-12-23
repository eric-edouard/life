import { createRoute, z } from "@hono/zod-openapi";
import { wakeAnchoredTextOf } from "@life/server/src/core/wake-words";

import {
  hearVerifiedHeyLife,
  NOT_VERIFIED,
  prepareVerifiedHeyLife,
} from "../naming/index";
import type { Services } from "../services";
import { OffsetInstant } from "../shared/index";
import { quietIn, reportError, switches } from "../store/index";
import type { HeardWord, Said } from "../transcribe/index";
import {
  composerDictation,
  composerRemoteDictation,
  fieldDictation,
  heldRecordings,
} from "../transcribe/index";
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

const FIELD_DESCRIPTION =
  "A field's dictation from the phone (Ogg Opus, at most 10 minutes): its words, heard ahead of " +
  "all other work. In `local` or `hybrid` mode the local speech service hears the dictation, and " +
  "in `hybrid` mode MAI through OpenRouter on Azure hears identified nonlocal turns of at least " +
  "one second; whole recordings go to MAI only when explicitly set to `mai`. The voice server " +
  "keeps no audio and no words, only operational events (its length, route, billable seconds, " +
  "turns left unheard and MAI's outcome). Requests to OpenRouter pin Microsoft MAI on Azure with " +
  "zero data retention requested and data collection denied. The words are whole or not given. " +
  "503 when the speech service is busy or unavailable, transcription is off, or MAI takes nothing " +
  "now or no slot frees: nothing was billed. 502 when MAI failed or left any routed turn without " +
  "words: the owner says it again. The device token only.";

const COMPOSER_LOCAL_DESCRIPTION =
  "Life composer (Mac host mode). Streaming previews (`X-Preview: 1`) always use loopback " +
  "Parakeet Ultra with full voice-pipeline priority and no cloud fallback. Finals stay " +
  "on it too, heard on from the last preview; only one with a stretch in a language Parakeet doesn't have " +
  "follows the `hybrid` boundary when both `voice.transcriber` and `LIFE_CLOUD_SPEECH_SCOPE` are `hybrid` " +
  "(MAI via OpenRouter on Azure only for identified nonlocal turns of at least one second). " +
  "Device token only. A request may carry only what is new: with `X-Recording` (an id for one recording), " +
  "`X-Kept` (how many of its first bytes this computer holds) and `X-Sha256` (of the whole recording so far), " +
  "the body is the bytes after those. A preview's `held` says how many are now kept, in memory, until the " +
  "final or a minute of silence. 409 `send_whole` when what is kept doesn't match: nothing was heard, send it all.";

const COMPOSER_REMOTE_DESCRIPTION =
  "Life composer (Remote Microsoft MAI via OpenRouter on Azure, zero data retention, data collection " +
  "denied, no redirects). Authorized only when LIFE_REMOTE_DICTATION_GRANTED=1 and OPENROUTER_API_KEY " +
  "are set, independent of Pendant cloud transcription. Shares MAI slots at interactive priority. " +
  "Final recording only (no live preview). Device token only.";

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
// How much longer than `from`..`to` its audio may run (Opus framing, clock rounding) before the
// stamps can't be trusted to bound it.
const SPAN_SLACK_MS = 1000;

// Why a preview of the pendant's `from`..`to` may not reach the speech service now, or null: the pipeline's own
// rule, so no quiet range is heard.
// Audio longer than `from`..`to` is held too: its stamps would not bound what it holds.
function heyLifePreviewHeld(
  db: Services["db"],
  [from, to]: [number, number],
  seconds: number | null
): { error: "held" | "transcription_off"; message: string } | null {
  const { heyLife, transcription } = switches();
  if (!(heyLife && transcription)) {
    return { error: "transcription_off", message: "Hey Life is off" };
  }
  if (seconds !== null && seconds * 1000 > to - from + SPAN_SLACK_MS) {
    return { error: "held", message: "its audio runs past from..to" };
  }
  return quietIn(db, [from - SPAN_SLACK_MS, to]).length
    ? { error: "held", message: "a stretch to leave out touches it" }
    : null;
}

const DictationWords = z
  .object({ held: z.number().int().optional(), text: z.string() })
  .openapi("DictationWords");

const HEY_LIFE_VERIFIED_DESCRIPTION =
  "A \"Hey Life\" ask's words verified as his, for his phone to send by itself at his speech end: the pendant's Ogg " +
  "Opus from `from` (the wake, with any opening tail) to `to`, held like the preview (a stretch to leave out, Hey " +
  "Life or transcription off). The Mac's local speech service hears its speaker turns and words, never MAI; every turn " +
  "holding words in the submitted audio (including any preamble) is embedded on the Mac (quiet ranges checked " +
  "again first) and judged by the spoken path's owner rule. `text` returns only from the single anchored Life wake by " +
  "name onward when words follow it, from turns that are clean samples of his voice: after the greeting a turn clearly " +
  "someone else's is left out, and an unsure or too short one gives none; else `text` is null " +
  "with `why`, and the pendant's ask stays his ask. Nothing is kept: the server logs a reason, counts and times, never " +
  "words. Device token only.";

const HeyLifeVerifiedWords = z
  .object({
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

const REMOTE_DICTATION_RESPONSES: DictationResponses = {
  200: json(DictationWords, "Its words; empty when nothing was heard"),
  ...shortOggRefusals,
  502: json(ApiError, "Some of its words are missing: say it again"),
  503: json(ApiError, "Not now, nothing charged: say it again"),
};

type DictationHearOnce = ReturnType<typeof fieldDictation>;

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

const mountRemoteComposerRoute = (
  routes: ReturnType<typeof router>,
  composerRemote: DictationHearOnce
): void => {
  routes.openapi(
    createRoute({
      description: COMPOSER_REMOTE_DESCRIPTION,
      method: "post",
      middleware: [shortOggLimit] as const,
      path: "/dictation/composer/remote",
      request: { body: ShortOggBody },
      responses: REMOTE_DICTATION_RESPONSES,
    }),
    async (c) => {
      const said = await handleDictation(
        composerRemote,
        new Uint8Array(await c.req.arrayBuffer()),
        { isPreview: false, isResumable: false, signal: c.req.raw.signal }
      );
      if ("text" in said) {
        return c.json({ text: said.text }, HTTP_OK, NOT_KEPT);
      }
      return c.json(said, STATUS[said.error], NOT_KEPT);
    }
  );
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
  const field = fieldDictation({ config, db, worker });
  const heyLifePreviewQuery = z
    .object({
      continuation: z.literal("1").optional(),
      from: OffsetInstant,
      to: OffsetInstant,
    })
    .refine(
      (q) =>
        Date.parse(q.from) <= Date.parse(q.to) &&
        Date.parse(q.to) - Date.parse(q.from) <= MAX_SPAN_MS,
      { message: "from must be before to, at most 10 minutes" }
    );
  const composer = composerDictation({ config, db, worker });
  const held = heldRecordings();
  const composerRemote = composerRemoteDictation({ config, db, worker });
  const routes = router();
  mountRemoteComposerRoute(routes, composerRemote);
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
        ...REMOTE_DICTATION_RESPONSES,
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
      request: { body: ShortOggBody, query: heyLifePreviewQuery },
      responses: {
        200: json(HeyLifeVerifiedWords, "His words, or null and why not"),
        ...shortOggRefusals,
        503: json(
          ApiError,
          "Not now, nothing kept: `held` (a stretch to leave out touches it, or its audio runs past from..to), " +
            "`transcription_off`, or `identity_busy`"
        ),
      },
    }),
    async (c) => {
      const { continuation, from, to } = c.req.valid("query");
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
        return c.json({ text: said.text }, HTTP_OK, NOT_KEPT);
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
  const endpoints = [
    {
      description: COMPOSER_LOCAL_DESCRIPTION,
      hearOnce: composer,
      path: "/dictation/composer" as const,
    },
    {
      description: FIELD_DESCRIPTION,
      hearOnce: field,
      path: "/dictation/transcript" as const,
    },
  ];
  for (const { description, hearOnce, path } of endpoints) {
    routes.openapi(
      createRoute({
        description,
        method: "post",
        middleware: [shortOggLimit] as const,
        path,
        request: {
          body: ShortOggBody,
        },
        responses: {
          200: json(DictationWords, "Its words; empty when nothing was heard"),
          ...shortOggRefusals,
          409: json(ApiError, "`send_whole`: the earlier part isn't kept here"),
          502: json(ApiError, "Some of its words are missing: say it again"),
          503: json(ApiError, "Not now, nothing billed: say it again"),
        },
      }),
      async (c) => {
        const isPreview = c.req.header("x-preview") === "1";
        const isComposer = hearOnce === composer;
        const since = performance.now();
        const body = new Uint8Array(await c.req.arrayBuffer());
        const received = {
          bodyMs: Math.round(performance.now() - since),
          bytes: body.length,
        };
        const bytes = isComposer
          ? composerRecording(held, (name) => c.req.header(name), body)
          : body;
        if (bytes === null) {
          return c.json(
            { error: "send_whole" as const, message: "send it all" },
            409,
            NOT_KEPT
          );
        }
        const said = await handleDictation(hearOnce, bytes, {
          isPreview,
          isResumable: isComposer,
          received: isComposer && !isPreview ? received : undefined,
          signal: c.req.raw.signal,
        });
        if ("text" in said) {
          const isHeld =
            isComposer &&
            isPreview &&
            c.req.header("x-recording") !== undefined;
          return c.json(
            { text: said.text, ...(isHeld ? { held: bytes.length } : {}) },
            HTTP_OK,
            NOT_KEPT
          );
        }
        return c.json(said, STATUS[said.error], NOT_KEPT);
      }
    );
  }
  return routes;
}
