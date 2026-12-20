import { createRoute, z } from "@hono/zod-openapi";

import type { Services } from "../services";
import { ownerVoiceSetup } from "../speakers/index";
import {
  readWakeSeedStatus,
  saveWakeSeed,
  WAKE_SEED_CONSENT_HEADER,
  WAKE_SEED_CONSENT_VALUE,
} from "../wake/index";
import {
  ApiError,
  json,
  ShortOggBody,
  shortOggSecondsOf,
  sizeLimit,
  router,
} from "./common";

const result = json(
  z
    .object({
      state: z.enum(["ready", "needed", "unavailable", "retry", "busy"]),
    })
    .openapi("OwnerVoice"),
  "Owner evidence for the current local speaker model"
);

const wakeSeedResult = json(
  z
    .object({
      count: z.int().min(0),
      state: z.enum(["ready", "needed", "unavailable", "retry"]),
      target: z.int().min(1),
    })
    .openapi("WakeSeeds"),
  "Local wake-word personalization seed clips on this computer"
);

export function ownerVoiceRoutes({ config, db }: Services) {
  const setup = ownerVoiceSetup(db, config);
  return router()
    .openapi(
      createRoute({
        method: "get",
        path: "/owner-voice",
        responses: { 200: result },
      }),
      async (c) => c.json({ state: await setup(c.req.raw.signal) }, 200)
    )
    .openapi(
      createRoute({
        description:
          "Save the first owner reference from a confirmed Ogg Opus recording of at most 20 seconds. Audio is processed locally and discarded.",
        method: "post",
        middleware: [sizeLimit(1024 * 1024)] as const,
        path: "/owner-voice",
        request: { body: ShortOggBody },
        responses: { 200: result, 413: json(ApiError, "Over 1 MiB") },
      }),
      async (c) => {
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        const seconds = shortOggSecondsOf(bytes);
        if (
          c.req.header("content-type")?.split(";")[0] !== "audio/ogg" ||
          !seconds ||
          seconds < 8 ||
          seconds > 20
        ) {
          return c.json({ state: "retry" as const }, 200);
        }
        return c.json({ state: await setup(c.req.raw.signal, bytes) }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "Read whether local 'Hey Life' wake-word seed clips have been recorded on this computer.",
        method: "get",
        path: "/owner-voice/wake-seeds",
        responses: { 200: wakeSeedResult },
      }),
      (c) =>
        c.json(readWakeSeedStatus({ ffmpegBinary: config.FFMPEG_BINARY }), 200)
    )
    .openapi(
      createRoute({
        description:
          "Store an explicitly consented Ogg Opus recording (3–20 s) of the owner saying 'Hey Life' locally on this computer to seed wake-word personalization. Requires X-Wake-Seed-Consent: local-retain.",
        method: "post",
        middleware: [sizeLimit(1024 * 1024)] as const,
        path: "/owner-voice/wake-seeds",
        request: { body: ShortOggBody },
        responses: {
          200: wakeSeedResult,
          400: json(ApiError, "Explicit local retention consent required"),
          413: json(ApiError, "Over 1 MiB"),
        },
      }),
      async (c) => {
        if (
          c.req.header(WAKE_SEED_CONSENT_HEADER)?.trim() !==
          WAKE_SEED_CONSENT_VALUE
        ) {
          return c.json(
            {
              error: "invalid_request" as const,
              message:
                "Explicit local retention consent (X-Wake-Seed-Consent: local-retain) is required.",
            },
            400
          );
        }
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        const seconds = shortOggSecondsOf(bytes);
        if (
          c.req.header("content-type")?.split(";")[0] !== "audio/ogg" ||
          !seconds ||
          seconds < 3 ||
          seconds > 20
        ) {
          const current = readWakeSeedStatus({
            ffmpegBinary: config.FFMPEG_BINARY,
          });
          return c.json({ ...current, state: "retry" as const }, 200);
        }
        return c.json(
          await saveWakeSeed(bytes, { ffmpegBinary: config.FFMPEG_BINARY }),
          200
        );
      }
    );
}
