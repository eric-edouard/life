import { createRoute, z } from "@hono/zod-openapi";

import type { Services } from "../services";
import { ownerVoiceSetup } from "../speakers/index";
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
        )
          return c.json({ state: "retry" as const }, 200);
        return c.json({ state: await setup(c.req.raw.signal, bytes) }, 200);
      }
    );
}
