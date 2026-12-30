import { Hono } from "hono";

import { notificationSoundPathOf } from "../../core/notification-sounds";
import { text } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";

// `GET /notification-sounds/<id>`: a notification sound's wav, for his phone or Mac app alone, which keeps it on the device
// so iOS or Android can play it. An id names its bytes for good, so a copy never goes stale.

export const notificationSoundRoutes = () =>
  new Hono<Admitted>().get(
    "/notification-sounds/:id",
    requireOwnerRoute("phoneOrMac"),
    (c) => {
      const path = notificationSoundPathOf(c.req.param("id"));
      return path === undefined
        ? text("not found", 404)
        : new Response(Bun.file(path), {
            headers: {
              "cache-control": "private, max-age=31536000, immutable",
              "content-type": "audio/wav",
              "x-content-type-options": "nosniff",
            },
          });
    }
  );
