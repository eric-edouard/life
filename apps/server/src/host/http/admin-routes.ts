import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import type { AdminOptions } from "../acts/admin-by-his-word";
import { runAdminByHisWord } from "../acts/admin-by-his-word";
import { HEADERS, text } from "../connector/connector-http";
import { isOverMacLink } from "../connector/mac-link";
import type { Admitted } from "./auth";
import {
  isHisPhone,
  signInBodyLimit,
  signInJsonOf,
  signInRefusalOf,
} from "./sign-in-routes";

// His approval of an admin command (the Vault plan's section 4): `POST /admin/run`, his phone's app only (the `phone`
// claim) and only over the Mac link, both checked before the body is read. Privacy: his computer's password comes from
// his phone here and goes to sudo alone (`host/acts/run-admin-command.ts`): never logged, echoed or stored.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const MAX_FIELD = 512;

const Body = z
  .object({
    cardVersion: z.string().min(1).max(MAX_FIELD),
    password: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
  })
  .strict();

/** `POST /admin/run`. */
export const adminRoutes = (options: AdminOptions = {}): Hono<Admitted> =>
  new Hono<Admitted>().post(
    "/admin/run",
    async (c: Context<Admitted>, next) => {
      if (!isHisPhone(c)) {
        return text("his phone's app only", FORBIDDEN);
      }
      if (!isOverMacLink(c.env, c.req.raw)) {
        return text("only over the link to your computer", FORBIDDEN);
      }
      return await next();
    },
    signInBodyLimit(),
    async (c: Context<Admitted>) => {
      const body = Body.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not an approval", BAD_REQUEST);
      }
      try {
        return Response.json(await runAdminByHisWord(body.data, options), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error, body.data.password);
      }
    }
  );
