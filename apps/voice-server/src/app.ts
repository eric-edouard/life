// The server: auth and error handling, around each domain's routes (routes/).
import { OpenAPIHono } from "@hono/zod-openapi";
import { sameSecret, sha256Hex } from "@life/server/src/core/hash";
import { bearerAuth } from "hono/bearer-auth";
import { except } from "hono/combine";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";

import { MAX_SNAPSHOT_BYTES } from "./backup/index";
import type { ApiEnv } from "./routes/index";
import {
  appleHealthRoutes,
  backupRoutes,
  conversationRoutes,
  dictationRoutes,
  healthRoutes,
  latestTurnRoutes,
  ownerVoiceRoutes,
  pageRoutes,
  placeRoutes,
  searchRoutes,
  speakerRoutes,
  speechRoutes,
  spendingRoutes,
  newVoiceRoutes,
  recordingChoiceRoutes,
  switchRoutes,
  syncRoutes,
  timelineRoutes,
  transcriptionRoutes,
  voiceNoteRoutes,
  voicePageRoutes,
  wakeModelRoutes,
} from "./routes/index";
import type { Config, Services } from "./services";
import { storeServerError } from "./store/index";

const PUBLIC_PATHS = [
  "/health",
  "/voices",
  "/voices/cloud.js",
  "/voices/page.js",
  "/voices/plotly-4.0.0.min.js",
];
// Explicit client rights, kept in sync with the contract and the phone.
export const DEVICE = [
  "DELETE /new-voices/{id}",
  "GET /apple-health",
  "GET /backup/{sourceId}",
  "GET /changes",
  "GET /conversations/{id}",
  "GET /diagnostics",
  "GET /events",
  "GET /health",
  "GET /imported-recordings/{oldId}/audio",
  "GET /naming-queue",
  "GET /new-voices",
  "GET /new-voices/{id}/clip",
  "GET /owner-voice",
  "GET /owner-voice/wake-seeds",
  "GET /recorded",
  "GET /sources/{sourceId}/blocks",
  "GET /sources/{sourceId}/ingest",
  "GET /speakers/map",
  "GET /speakers/voices",
  "GET /spending",
  "GET /status",
  "GET /status/live",
  "GET /switches",
  "GET /transcription-jobs/{id}/transcript",
  "GET /transcripts/{jobId}/audio",
  "GET /turns/clip",
  "GET /turns/latest",
  "GET /visits",
  "GET /vocabulary",
  "GET /wake-model",
  "GET /where",
  "PATCH /people/{id}",
  "POST /apple-health",
  "POST /diagnostics",
  "POST /dictation/composer",
  "POST /dictation/hey-life",
  "POST /dictation/hey-life/verified",
  "POST /dictation/press",
  "POST /events",
  "POST /health/heartbeat",
  "POST /location-history",
  "POST /naming-queue/answer",
  "POST /new-voices/{id}/keep",
  "POST /owner-voice",
  "POST /owner-voice/candidates",
  "POST /owner-voice/confirm",
  "POST /owner-voice/wake-seeds",
  "POST /people/{id}/merge",
  "POST /quiet-ranges",
  "POST /search",
  "POST /sources/{sourceId}/presses",
  "POST /sources/{sourceId}/wakes",
  "POST /sources/{sourceId}/wakes/speech-end",
  "POST /voice-notes/transcript",
  "PUT /backup/packs/{sourceId}/{name}",
  "PUT /backup/source-db/{sourceId}",
  "PUT /conversations/{id}/title",
  "PUT /notifications/push-token",
  "PUT /sources/{sourceId}/pages/{firstPage}",
  "PUT /sources/{sourceId}/speech/{firstPage}",
  "PUT /sources/{sourceId}/timeline",
  "PUT /switches",
  "PUT /transcripts/{jobId}/speakers/{speakerLabel}",
  "PUT /vocabulary",
];
export const READS = [
  "GET /changes",
  "GET /conversations/{id}",
  "GET /recorded",
  "GET /speakers/voices",
  "GET /spending",
  "GET /status",
  "GET /status/live",
  "GET /transcription-jobs/{id}/transcript",
  "GET /visits",
  "GET /where",
  "POST /search",
];
const CORRECTIONS = [
  ...READS,
  "PATCH /people/{id}",
  "POST /people/{id}/merge",
  "PUT /conversations/{id}/title",
  "PUT /transcripts/{jobId}/speakers/{speakerLabel}",
  // Life's token: a chat voice note's words.
  "POST /voice-notes/transcript",
];
const MAP = [
  "PUT /transcripts/{jobId}/speakers/{speakerLabel}",
  "GET /speakers/map",
  "GET /transcripts/{jobId}/audio",
  "POST /naming-queue/answer",
];
// What Life's own token opens: its reads and explicit writes, never the phone's uploads, heartbeats, dictation or backups.
export const LIFE = [
  ...CORRECTIONS,
  "DELETE /notifications/live-activity-tokens",
  "DELETE /notifications/push-tokens",
  "GET /apple-health",
  "GET /naming-queue",
  // Teaching the owner's voice from the computer: one offered clip, never a whole block's audio.
  "GET /owner-voice",
  "GET /owner-voice/clip",
  "GET /recording-choice",
  "GET /switches",
  "GET /turns/clip",
  "GET /vocabulary",
  "POST /naming-queue/answer",
  "POST /notifications",
  "POST /notifications/live-activity",
  "POST /owner-voice/candidates",
  "POST /owner-voice/confirm",
  "PUT /notifications/live-activity-token",
  // Only through Life's settings gate, which takes it from his paired phone alone.
  "PUT /recording-choice",
  "PUT /switches",
  "PUT /vocabulary",
];
const opening = (routes: string[]) => {
  const patterns = routes.map(
    (r) => new RegExp(`^${r.replaceAll(/\{[^}]+\}/g, "[^/]+")}$`)
  );
  return (method: string, path: string) =>
    patterns.some((p) => p.test(`${method} ${path}`));
};
// Writes that change nothing searchable: no search sweep after them.
const UNSEARCHED = new Set([
  "/apple-health",
  "/owner-voice/candidates",
  "/search",
  "/health/heartbeat",
  "/events",
  "/diagnostics",
  "/notifications/live-activity",
  "/notifications/live-activity-token",
  "/notifications/live-activity-tokens",
  "/notifications/push-tokens",
  // Nothing of it is kept.
  "/dictation/composer",
  "/dictation/hey-life",
  "/dictation/hey-life/verified",
  "/dictation/press",
  "/recording-choice",
  // It sweeps itself when AI comes back on.
  "/switches",
]);

/** How the server listens; each upload route holds its own smaller limit. */
export const LISTENER = {
  // The feed holds a request up to 60 s (`wait`), and an upload from a slow phone takes a
  // while; Bun's 10 s default would cut both off.
  idleTimeout: 255,
  // Bun refuses a body over 128 MiB by default, before any route sees it.
  maxRequestBodySize: MAX_SNAPSHOT_BYTES,
};

export function createApp(s: Services) {
  const { config, db, search } = s;
  // Each token hash has its own explicit route rights.
  const tokens = [
    [config.DEVICE_TOKEN_HASH, opening(DEVICE)],
    [config.LIFE_TOKEN_HASH, opening(LIFE)],
    [config.READ_TOKEN_HASH, opening(READS)],
    [config.MAP_TOKEN_HASH, opening(MAP)],
    [config.CORRECTIONS_TOKEN_HASH, opening(CORRECTIONS)],
  ] as const;
  const app = new OpenAPIHono<ApiEnv>();
  // A route that throws: logged, kept as a `server_error` diagnostic (never the request body),
  // and answered in the routes' error shape. Hono's own refusals (401, malformed JSON) pass.
  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return error.getResponse();
    }
    // The client hung up mid-request (a pass cut short, the network gone): nothing failed here.
    if (c.req.raw.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    process.stderr.write(
      `${c.req.method} ${c.req.path}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`
    );
    storeServerError(db, error, {
      method: c.req.method,
      route: routePath(c),
    });
    return c.json(
      {
        error: "internal_error" as const,
        message: "The server failed; it was reported.",
      },
      500
    );
  });

  app.openAPIRegistry.registerComponent("securitySchemes", "Bearer", {
    description:
      "Loopback credentials only. Device scope belongs to the host proxy. Phones use Life OAuth at the connector.",
    scheme: "bearer",
    type: "http",
  });
  app.use(
    "*",
    except(
      PUBLIC_PATHS,
      bearerAuth({
        verifyToken: (token, c) => {
          const hash = Buffer.from(sha256Hex(token), "hex");
          const found = tokens.find(
            ([known]) =>
              known !== undefined && sameSecret(hash, Buffer.from(known, "hex"))
          );
          if (found?.[1] && !found[1](c.req.method, c.req.path)) {
            throw new HTTPException(403, {
              message: "This token doesn't open this route.",
            });
          }
          c.set(
            "isMapToken",
            found !== undefined && found[0] === config.MAP_TOKEN_HASH
          );
          c.set(
            "isProxyToken",
            found !== undefined && found[0] === config.DEVICE_TOKEN_HASH
          );
          return found !== undefined;
        },
      })
    )
  );
  // Whatever a write changed (a transcript, the time map, a speaker, a person's name),
  // the search index catches up in the background. A sweep reads only what is stale.
  app.use("*", async (c, proceed) => {
    await proceed();
    if (
      search &&
      c.req.method !== "GET" &&
      !UNSEARCHED.has(c.req.path) &&
      c.res.ok
    ) {
      void search.index();
    }
  });

  app
    .route("/", healthRoutes(s))
    .route("/", appleHealthRoutes(s))
    .route("/", voicePageRoutes())
    .route("/", transcriptionRoutes(s))
    .route("/", ownerVoiceRoutes(s))
    .route("/", speechRoutes(s))
    .route("/", voiceNoteRoutes(s))
    .route("/", dictationRoutes(s))
    .route("/", pageRoutes(s))
    .route("/", backupRoutes(s))
    .route("/", speakerRoutes(s))
    .route("/", syncRoutes(s))
    .route("/", latestTurnRoutes(s))
    .route("/", conversationRoutes(s))
    .route("/", placeRoutes(s))
    .route("/", searchRoutes(s))
    .route("/", switchRoutes(s))
    .route("/", newVoiceRoutes(s))
    .route("/", recordingChoiceRoutes(s))
    .route("/", spendingRoutes(s))
    .route("/", timelineRoutes(s))
    .route("/", wakeModelRoutes(config));
  app.get("/openapi.json", (c) => c.json(openApiDocument(app, config)));
  return app;
}

/** The least token scope for each operation, derived from the same lists that enforce authorization. */
const scopeOf = (route: string) => {
  if (PUBLIC_PATHS.some((path) => route.endsWith(` ${path}`))) {
    return "public";
  }
  if (READS.includes(route)) {
    return "reader";
  }
  if (CORRECTIONS.includes(route)) {
    return "corrections";
  }
  if (MAP.includes(route)) {
    return "map";
  }
  return LIFE.includes(route) ? "life" : "device";
};

export const openApiDocument = (app: OpenAPIHono<ApiEnv>, config: Config) => {
  const document = app.getOpenAPI31Document({
    info: { title: "voice", version: "1" },
    openapi: "3.1.0",
    security: [{ Bearer: [] }],
    servers: [{ url: config.PUBLIC_BASE_URL }],
  });
  for (const [path, methods] of Object.entries(document.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods)) {
      if (
        typeof operation === "object" &&
        operation !== null &&
        "responses" in operation
      ) {
        Object.assign(operation, {
          "x-scope": scopeOf(`${method.toUpperCase()} ${path}`),
        });
      }
    }
  }
  return document;
};
