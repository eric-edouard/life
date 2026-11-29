import { Hono } from "hono";
import { integrationsNow } from "../integrations";
import { HEADERS } from "./http";

// The app's status reads (`/status/` on the local port, behind its key): the integrations (`host/integrations.ts`), as JSON
// for Life.app's setup window and menu. Read-only: it changes nothing, sends nothing.

/** The reads behind `refusal` (`keyRefusal`: the local key the app holds). */
export function createStatusReads(
  refusal: (req: Request) => Promise<Response | null>
) {
  return new Hono()
    .get("/status/*", async (c, next) => {
      const refused = await refusal(c.req.raw);
      if (refused) {
        return refused;
      }
      await next();
    })
    .get("/status/integrations", async () =>
      Response.json(await integrationsNow(), { headers: HEADERS })
    );
}
