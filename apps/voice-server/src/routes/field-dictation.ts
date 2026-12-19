import { createRoute, z } from "@hono/zod-openapi";

import type { Services } from "../services";
import type { Said } from "../transcribe/index";
import {
  composerDictation,
  composerRemoteDictation,
  fieldDictation,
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
  "Life composer (Mac Parakeet Ultra). Uses local Parakeet Ultra with full voice-pipeline priority " +
  "(X-Preview: 1 skips language check for fast streaming; finals check clip-level language). " +
  "No cloud fallback. Device token only.";

const COMPOSER_REMOTE_DESCRIPTION =
  "Life composer (Remote Microsoft MAI via OpenRouter on Azure, zero data retention, data collection " +
  "denied, no redirects). Authorized only when LIFE_REMOTE_DICTATION_GRANTED=1 and OPENROUTER_API_KEY " +
  "are set, independent of Pendant cloud transcription. Shares MAI slots at interactive priority. " +
  "X-Preview: 1 skips retry caching for streaming chunks. Device token only.";

const DictationWords = z.object({ text: z.string() }).openapi("DictationWords");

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

const handleDictation = async (
  hearOnce: DictationHearOnce,
  bytes: Uint8Array,
  isPreview: boolean,
  signal: AbortSignal
): Promise<Said> => {
  const since = performance.now();
  const seconds = shortOggSecondsOf(bytes);
  return seconds === null
    ? invalidShortOgg
    : await hearOnce(bytes, seconds, since, { isPreview, signal });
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
        c.req.header("x-preview") === "1",
        c.req.raw.signal
      );
      if ("text" in said) {
        return c.json({ text: said.text }, HTTP_OK, NOT_KEPT);
      }
      return c.json(said, STATUS[said.error], NOT_KEPT);
    }
  );
};

export function dictationRoutes({
  config,
  db,
  worker,
}: Pick<Services, "config" | "db" | "worker">) {
  const field = fieldDictation({ config, db, worker });
  const composer = composerDictation({ config, db });
  const composerRemote = composerRemoteDictation({ config, db, worker });
  const routes = router();
  mountRemoteComposerRoute(routes, composerRemote);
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
          502: json(ApiError, "Some of its words are missing: say it again"),
          503: json(ApiError, "Not now, nothing billed: say it again"),
        },
      }),
      async (c) => {
        const said = await handleDictation(
          hearOnce,
          new Uint8Array(await c.req.arrayBuffer()),
          c.req.header("x-preview") === "1",
          c.req.raw.signal
        );
        if ("text" in said) {
          return c.json({ text: said.text }, HTTP_OK, NOT_KEPT);
        }
        return c.json(said, STATUS[said.error], NOT_KEPT);
      }
    );
  }
  return routes;
}
