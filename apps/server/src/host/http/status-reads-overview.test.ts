import { expect, test } from "bun:test";

import { z } from "zod";

import { keyRefusal } from "../connector/local-key";
import { createStatusReads } from "./status-reads";

const PORT = 4193;
const KEY = "test-mac-overview-key";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

test("status-reads-shared-overview: serves shared /overview assets on loopback and enforces Host, Origin, and local key", async () => {
  const app = createStatusReads(keyRefusal(KEY), PORT);

  // Static overview assets are served on exact loopback Host with strict CSP.
  for (const path of [
    "/overview",
    "/overview.js",
    "/overview.css",
    "/tokens.css",
    "/life-l.svg",
    "/page-clock.js",
    "/DMSans.ttf",
    "/marks/networks/whatsapp.png",
  ]) {
    const res = await app.fetch(
      new Request(`${ORIGIN}${path}`, { headers: { host: HOST } })
    );
    expect(res.status, path).toBe(200);
    expect(res.headers.get("content-security-policy"), path).toContain(
      "frame-ancestors 'none'"
    );
  }

  // Non-loopback Host (DNS rebinding) is rejected even for static assets.
  const rebind = await app.fetch(
    new Request(`${ORIGIN}/overview`, { headers: { host: "evil.example" } })
  );
  expect(rebind.status).toBe(403);

  // /overview/key-unsaved requires local key and rejects foreign Origin.
  const noKey = await app.fetch(
    new Request(`${ORIGIN}/overview/key-unsaved`, { headers: { host: HOST } })
  );
  expect(noKey.status).toBe(401);

  const foreignOrigin = await app.fetch(
    new Request(`${ORIGIN}/overview/key-unsaved`, {
      headers: {
        authorization: `Bearer ${KEY}`,
        host: HOST,
        origin: "https://evil.example",
      },
    })
  );
  expect(foreignOrigin.status).toBe(403);

  const ownOrigin = await app.fetch(
    new Request(`${ORIGIN}/overview/key-unsaved`, {
      headers: {
        authorization: `Bearer ${KEY}`,
        host: HOST,
        origin: ORIGIN,
      },
    })
  );
  expect(ownOrigin.status).toBe(200);
  const body = z
    .object({ isKeyUnsaved: z.boolean() })
    .parse(await ownOrigin.json());
  expect(typeof body.isKeyUnsaved).toBe("boolean");

  // Non-overview routes still reject any browser Origin header (strict localAdmission preserved).
  const strictRoute = await app.fetch(
    new Request(`${ORIGIN}/status/migration`, {
      headers: {
        authorization: `Bearer ${KEY}`,
        host: HOST,
        origin: ORIGIN,
      },
    })
  );
  expect(strictRoute.status).toBe(403);
});
