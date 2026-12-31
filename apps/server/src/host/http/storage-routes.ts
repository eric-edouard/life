import { Hono } from "hono";
import { z } from "zod";

import { changeEncryption } from "../acts/encrypt-by-his-word";
import { HEADERS, text } from "../connector/connector-http";
import { isHostWindowLink } from "../connector/mac-link";
import { requireOwnerRoute, type Admitted } from "./auth";
import { isHisPhone, signInBodyLimit, signInJsonOf } from "./sign-in-routes";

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
      signInBodyLimit(),
      async (c) => {
        const approval = isHisPhone(c) ? "phone" : "mac";
        if (approval === "mac" && !isHostWindowLink(c.env, c.req.raw))
          return text("Not approved", 403);
        const body = await signInJsonOf(c);
        const deletion = remove.safeParse(body);
        const start = (
          approval === "phone" ? phone : z.strictObject({})
        ).safeParse(body);
        if (!deletion.success && !start.success)
          return text("Not approved", 400);
        try {
          const result = await change(
            approval,
            start.success && "password" in start.data
              ? start.data.password
              : undefined,
            deletion.data?.deleteOriginal
          );
          return Response.json(result, { headers: HEADERS });
        } catch {
          return text("Not approved", 409);
        }
      }
    );
