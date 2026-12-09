import { Hono } from "hono";
import { integrationsNow } from "../integrations";
import { NetworkSignIn, signInToNetwork } from "../network-sign-in";
import { HEADERS, LOCAL_PORT, text } from "./http";
import { answerSetupAsk, webAddressStatus } from "./web-address";

// The Mac app's local port (`LOCAL_PORT`, loopback only, never exposed to any tunnel or MacLink):
// - `GET /status/integrations`: the integrations (`host/integrations.ts`), as JSON for Life.app's setup window and menu.
// - `POST /network/sign-in`: one local bridge sign-in step (`host/network-sign-in.ts`), never on `/mcp`.
// - `GET /web-address`, `POST /web-address`: the web address's status and setup's asks (`web-address.ts`): only the
//   gateway holds the Mac link the relay is asked through.
// Every route checks the loopback `Host` (blocks DNS rebinding), rejects any browser `Origin` (blocks CSRF), and
// requires the local key (`keyRefusal`). Sign-in answers are never echoed in errors or logged.

const isOwnHost = (host: string | null, port: number) =>
  host === `127.0.0.1:${port}` || host === `localhost:${port}`;

/** The Mac app's local routes behind `refusal` (`keyRefusal`: the local key the app holds). */
export function createStatusReads(
  refusal: (req: Request) => Promise<Response | null>,
  port = LOCAL_PORT
) {
  return new Hono()
    .use("*", async (c, next) => {
      const host = c.req.header("host") ?? new URL(c.req.url).host;
      if (!isOwnHost(host, port) || c.req.header("origin")) {
        return text("local only", 403);
      }
      const refused = await refusal(c.req.raw);
      if (refused) {
        return refused;
      }
      await next();
    })
    .get("/status/integrations", async () =>
      Response.json(await integrationsNow(), { headers: HEADERS })
    )
    .get("/web-address", () =>
      Response.json(webAddressStatus(), { headers: HEADERS })
    )
    .post("/web-address", async (c) => {
      const raw: unknown = await c.req.json().catch(() => null);
      // A JSON line per stage as it passes, then the answer's line (or `{"error":…}`).
      const lines = new TransformStream<string, string>();
      const writer = lines.writable.getWriter();
      const line = (value: unknown) =>
        writer.write(`${JSON.stringify(value)}\n`);
      answerSetupAsk(raw, (stage) => line({ stage }))
        .then(line, (e: Error) => line({ error: e.message }))
        .finally(() => writer.close());
      return new Response(lines.readable.pipeThrough(new TextEncoderStream()), {
        headers: { ...HEADERS, "content-type": "application/x-ndjson" },
      });
    })
    .post("/network/sign-in", async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return Response.json(
          { error: "Not done: invalid sign-in request." },
          { headers: HEADERS, status: 400 }
        );
      }
      const parsed = NetworkSignIn.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: "Not done: invalid sign-in request." },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        return Response.json(await signInToNetwork(parsed.data), {
          headers: HEADERS,
        });
      } catch (e) {
        const message =
          e instanceof Error && e.message.startsWith("Not done:")
            ? e.message
            : "Not done: Life couldn't sign in right now.";
        return Response.json(
          { error: message },
          { headers: HEADERS, status: 400 }
        );
      }
    });
}
