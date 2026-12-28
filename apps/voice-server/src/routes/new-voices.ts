// Conversations the owner may not have been in, before they are deleted (keeping/held-voices.ts): heard, kept or deleted now
// from his own phone, and nothing of them stored by asking.
import { createRoute, z } from "@hono/zod-openapi";

import type { Services } from "../services";
import { ApiError, IdParam, json, notFound, router } from "./common";

const NewVoices = z
  .object({
    voices: z.array(
      z.object({
        deletedAt: z.iso.datetime().describe("When it goes unless he keeps it"),
        endedAt: z.iso.datetime(),
        id: z.uuid(),
        isUnheard: z
          .boolean()
          .describe("Nobody could tell yet whose voices these are"),
        startedAt: z.iso.datetime(),
      })
    ),
  })
  .openapi("NewVoices");
const Clip = z
  .object({
    audio: z.base64().describe("Ogg Opus, at most 10 seconds"),
    words: z
      .string()
      .nullable()
      .describe("What is said in it; null when it couldn't be read now"),
  })
  .openapi("NewVoiceClip");
const gone = {
  error: "not_found" as const,
  message: "it waits no more",
};
const iso = (ms: number) => new Date(ms).toISOString();

export const newVoiceRoutes = ({ held }: Pick<Services, "held">) => {
  const routes = router();
  routes.use("/new-voices/*", (c, next) => {
    c.header("Cache-Control", "no-store");
    return next();
  });
  return routes
    .openapi(
      createRoute({
        method: "get",
        path: "/new-voices",
        responses: {
          200: json(
            NewVoices,
            "What waits to be deleted, newest first; none when no choice ever kept only some voices"
          ),
        },
      }),
      (c) =>
        c.json(
          {
            voices: held
              .strangers()
              .map(({ end, goesAt, id, isUnheard, start }) => ({
                deletedAt: iso(goesAt),
                endedAt: iso(end),
                id,
                isUnheard,
                startedAt: iso(start),
              })),
          },
          200
        )
    )
    .openapi(
      createRoute({
        description:
          "A few seconds of one, and their words: read on this computer when asked, and never stored.",
        method: "get",
        path: "/new-voices/{id}/clip",
        request: { params: IdParam },
        responses: {
          200: json(Clip, "Its clip"),
          404: json(ApiError, "It waits no more, or its audio can't be read"),
        },
      }),
      async (c) => {
        const clip = await held.listen(c.req.valid("param").id);
        return clip
          ? c.json(
              {
                audio: Buffer.from(clip.audio).toString("base64"),
                words: clip.words,
              },
              200
            )
          : c.json(gone, 404);
      }
    )
    .openapi(
      createRoute({
        description:
          "Keeps the whole conversation, as one he spoke in: it enters the archive, what comes later of it too.",
        method: "post",
        path: "/new-voices/{id}/keep",
        request: { params: IdParam },
        responses: { 204: { description: "Kept" }, 404: notFound },
      }),
      async (c) =>
        (await held.answer(c.req.valid("param").id, true))
          ? c.body(null, 204)
          : c.json(gone, 404)
    )
    .openapi(
      createRoute({
        description: "Deletes the conversation now instead of later.",
        method: "delete",
        path: "/new-voices/{id}",
        request: { params: IdParam },
        responses: { 204: { description: "Deleted" }, 404: notFound },
      }),
      async (c) =>
        (await held.answer(c.req.valid("param").id, false))
          ? c.body(null, 204)
          : c.json(gone, 404)
    );
};
