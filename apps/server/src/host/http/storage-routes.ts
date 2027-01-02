import { Hono } from "hono";
import { z } from "zod";

import { changeEncryption } from "../acts/encrypt-by-his-word";
import { HEADERS, text } from "../connector/connector-http";
import { isHostWindowLink } from "../connector/mac-link";
import { requireOwnerRoute, type Admitted } from "./auth";
import { isHisPhone, jsonBodyLimit, readJsonBody } from "./owner-route-helpers";

const phone = z.strictObject({ password: z.string().min(1).max(255) });
const remove = z.strictObject({ deleteOriginal: z.number().int().positive() });
export const storageRoutes = (change = changeEncryption) =>
  new Hono<Admitted>()
    .get(
      "/storage/encryption",
      requireOwnerRoute("phoneOrMac", { macLink: true }),
      (c) =>
        Response.json(!isHisPhone(c) && isHostWindowLink(c.env, c.req.raw), {
          headers: HEADERS,
        })
    )
    .post(
      "/storage/encryption",
      requireOwnerRoute("phoneOrMac", { macLink: true }),
      jsonBodyLimit(),
      async (c) => {
        const isPhone = isHisPhone(c);
        if (!isPhone && !isHostWindowLink(c.env, c.req.raw))
          return text("Not approved", 403);
        const body = await readJsonBody(c);
        const deletion = remove.safeParse(body);
        // macOS 27 refuses the approval from a window on the Mac itself: only the phone starts the move.
        const start = isPhone ? phone.safeParse(body).data : undefined;
        if (!deletion.success && !start) return text("Not approved", 400);
        try {
          const result = await change(
            start?.password,
            deletion.data?.deleteOriginal
          );
          return Response.json(result, { headers: HEADERS });
        } catch {
          return text("Not approved", 409);
        }
      }
    );
