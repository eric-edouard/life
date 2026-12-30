import { expect, test } from "bun:test";

import { z } from "zod";

import { pairedAccessTokenOf } from "../../test-data/connector/paired-token";
import { keyRefusal } from "../connector/local-key";
import { readOAuthState, updateOAuthState } from "../connector/oauth-store";
import { publicPortRoutes } from "./server";
import { createStatusReads } from "./status-reads";

const PORT = 4193;
const KEY = "test-mac-overview-key";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

test("status-reads-shared-overview: serves shared /overview assets on loopback and enforces Host, Origin, and local key", async () => {
  const app = createStatusReads(keyRefusal(KEY), { port: PORT });

  // Static overview assets are served on exact loopback Host with strict CSP.
  for (const path of [
    "/overview",
    "/overview.js",
    "/overview.css",
    "/tokens.css",
    "/life-l.svg",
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

// The link gives a Mac app's full powers, so only the overview page this computer serves may ask for it.
test("satellite-app-link: only this computer's own page gets the link, never another token or site", async () => {
  const before = readOAuthState();
  const gateway = publicPortRoutes();
  const ask = (given: { host?: string; key?: string; origin?: string }) =>
    createStatusReads(keyRefusal(KEY), { port: PORT }).fetch(
      new Request(`${ORIGIN}/overview/satellite/app-link`, {
        body: "{}",
        headers: {
          ...(given.key !== undefined && {
            authorization: `Bearer ${given.key}`,
          }),
          host: given.host ?? HOST,
          ...(given.origin !== undefined && { origin: given.origin }),
        },
        method: "POST",
      })
    );
  try {
    const answer = await ask({ key: KEY, origin: ORIGIN });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const { link } = z.object({ link: z.string() }).parse(await answer.json());
    expect(link).toStartWith("life://pair?");
    expect([...new URL(link).searchParams.keys()].sort()).toEqual([
      "code",
      "life",
      "mac",
      "macAppProof",
      "relay",
    ]);

    const at = (path: string, init?: RequestInit) =>
      gateway.request(`https://life.example.test${path}`, init);
    const helper = await pairedAccessTokenOf(at, "satellite");
    const agent = await pairedAccessTokenOf(at, "agent");
    const pending = readOAuthState().pairing;
    for (const [given, status] of [
      [{ origin: ORIGIN }, 401],
      [{ key: helper, origin: ORIGIN }, 401],
      [{ key: agent, origin: ORIGIN }, 401],
      [{ key: KEY }, 403],
      [{ key: KEY, origin: "https://evil.example" }, 403],
      [{ host: "evil.example", key: KEY, origin: ORIGIN }, 403],
    ] as const) {
      expect((await ask(given)).status, JSON.stringify(status)).toBe(status);
    }
    // On the port other devices reach, the route doesn't exist, whoever asks.
    for (const token of [helper, agent]) {
      const refused = await at("/overview/satellite/app-link", {
        headers: { authorization: `Bearer ${token}` },
        method: "POST",
      });
      expect(refused.status).toBe(404);
    }
    // The helper's own token still opens nothing of his: his overview is refused.
    const overview = await at("/status/overview", {
      headers: { authorization: `Bearer ${helper}` },
    });
    expect(overview.status).toBe(403);
    expect(readOAuthState().pairing).toEqual(pending);
  } finally {
    updateOAuthState(() => before);
  }
});
