import { Hono } from "hono";

import { HEADERS, liftIdleLimit } from "../connector/connector-http";
import {
  handCommands,
  keepResult,
  RESULT_HEADER,
} from "../connector/second-mac";
import type { Admitted } from "./auth";

// The second Mac's half of the files queue (`connector/second-mac.ts`), its `satellite` token only (`auth.ts`): it asks
// for commands and sends each one's output, of any size, so this comes before the 256 KiB cap.

export function secondMacRoutes() {
  return new Hono<Admitted>()
    .get("/satellite/commands", async (c) =>
      c.json(
        await handCommands(
          c.get("auth").clientId,
          (c.req.query("running") ?? "").split(","),
          { signal: c.req.raw.signal }
        ),
        200,
        HEADERS
      )
    )
    .post("/satellite/commands/:id", async (c) => {
      liftIdleLimit(c);
      const length = Number(c.req.header("content-length") ?? Number.NaN);
      const error = await keepResult(
        c.get("auth").clientId,
        c.req.param("id"),
        {
          body: c.req.raw.body,
          header: c.req.header(RESULT_HEADER),
          length: Number.isNaN(length) ? undefined : length,
        }
      );
      return error === undefined
        ? c.json({ ok: true }, 200, HEADERS)
        : c.json({ error }, 409, HEADERS);
    });
}
