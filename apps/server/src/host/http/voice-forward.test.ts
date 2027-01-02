import { afterAll, expect, it, spyOn } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { connect } from "node:net";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { Hono } from "hono";
import { decodeJwt, importJWK, SignJWT } from "jose";
import { z } from "zod";

import { setSettings, settings } from "../../core/settings";
import { pairedAccessTokenOf } from "../../test-data/connector/paired-token";
import { VOICE_URL } from "../../voice-server/voice-server-call";
import { readOAuthState, revokePairedApp } from "../connector/oauth-store";
import { publicPortRoutes, voiceAddressOf } from "./server";

const pendant = {
  batteryPercent: 47,
  charging: null,
  connection: "ready",
  knownAt: "2026-01-03T11:00:00Z",
  linkedPlatform: "ios",
  recording: "recording",
  recordingKnownAt: "2026-01-03T10:59:00Z",
};
const live = {
  pendant: { ...pendant, isAskingPhone: false, extra: true },
  phones: ["phone"],
  phoneHeartbeats: [{ pendant }],
  backup: {},
  identity: {},
  mac: {},
  pipeline: {},
  switches: {},
  transcription: {},
};
const speaker = {
  isMedia: false,
  isOwner: true,
  name: null,
  state: "recognized",
  voice: "one",
};
const wordless = {
  blockedBy: null,
  gatheringSeconds: 0,
  gaveUpSeconds: 0,
  queuedSeconds: 3,
  waitingSince: null,
  writingSeconds: 0,
};
const passage = {
  jobId: "11111111-2222-4333-8444-555555555555",
  startAt: pendant.knownAt,
  durationSeconds: 5,
  voices: "done",
};
const turn = { text: "Made up words", turnIndex: 0 };
const latest = {
  passages: [
    {
      ...passage,
      turns: [{ ...turn, speaker: { ...speaker, match: 0.9, extra: true } }],
    },
  ],
  wordless,
  extra: true,
};
const reads = ["/voice/status/live", "/voice/turns/latest"] as const;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

// A made-up voice server: echoes what reached it, a gzipped answer, a long wait, and its map page.
const seen: {
  method: string;
  path: string;
  auth: string | null;
  sha: string;
}[] = [];
const voice = Bun.serve({
  async fetch(req) {
    const { pathname, search } = new URL(req.url);
    const body = new Uint8Array(await req.arrayBuffer());
    seen.push({
      method: req.method,
      auth: req.headers.get("authorization"),
      path: `${pathname}${search}`,
      sha: createHash("sha256").update(body).digest("hex"),
    });
    if (pathname === "/status/live" || pathname === "/turns/latest") {
      return Response.json(pathname === "/status/live" ? live : latest, {
        headers: { etag: "fixture-proxy" },
      });
    }
    if (pathname === "/refused")
      return new Response("fixture-proxy", { status: 401 });
    if (pathname === "/missing") return new Response(null, { status: 404 });
    if (pathname === "/gzip") {
      return new Response(gzipSync("made-up words"), {
        headers: {
          "content-encoding": "gzip",
          authorization: "Bearer fixture-proxy",
        },
      });
    }
    if (pathname === "/changes" && search === "?wait=4") {
      await Bun.sleep(4000);
    }
    return new Response("ok");
  },
  hostname: "127.0.0.1",
  idleTimeout: 60,
  maxRequestBodySize: 65 * 1024 * 1024,
  port: 0,
});
const lifeAt = (voiceAt: string) =>
  Bun.serve({
    development: false,
    fetch: publicPortRoutes(
      voiceAt,
      undefined,
      undefined,
      () => "fixture-proxy"
    ).fetch,
    hostname: "127.0.0.1",
    // Life's listener as it serves, but an idle limit of 1 s, so the long poll's test is quick.
    idleTimeout: 1,
    port: 0,
  });
const life = lifeAt(`http://127.0.0.1:${voice.port}`);
const at = (path: string) => `http://127.0.0.1:${life.port}${path}`;
const call = (path: string, init?: RequestInit) => fetch(at(path), init);
const headers = {
  authorization: `Bearer ${await pairedAccessTokenOf(call, "phone")}`,
};
it("only current phones can read voice health and upstream auth failures stay local", async () => {
  const request = (token: string) =>
    fetch(at("/voice/health"), {
      headers: { authorization: `Bearer ${token}` },
    });
  const first = await pairedAccessTokenOf(call, "phone");
  expect((await request(first)).status).toBe(200);
  revokePairedApp(String(decodeJwt(first).client_id), "fixture", "tap");
  expect((await request(first)).status).toBe(401);
  expect((await request("previous")).status).toBe(401);
  expect((await fetch(at("/voice/health"), { headers })).status).toBe(200);
  for (const kind of ["external", "agent", "satellite", "macApp"] as const) {
    expect((await request(await pairedAccessTokenOf(call, kind))).status).toBe(
      403
    );
  }
  const response = await fetch(at("/voice/refused"), { headers });
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("fixture-proxy");
});
it("withholds the host key from a configured destination and fails closed without it", async () => {
  const count = seen.length;
  const url = `http://127.0.0.1:${voice.port}`;
  for (const app of [
    publicPortRoutes(url),
    publicPortRoutes(url, undefined, undefined, () => undefined),
  ]) {
    expect((await app.request("/voice/health", { headers })).status).toBe(502);
  }
  expect(seen).toHaveLength(count);
});
afterAll(async () => {
  await life.stop(true);
  await voice.stop(true);
});

it("/voice/… reaches the voice server without its prefix, with its query and token, its body whole", async () => {
  const body = randomBytes(20 * 1024 * 1024);
  const res = await fetch(at("/voice/backup/pack?since=5"), {
    body,
    headers,
    method: "PUT",
  });
  expect(res.status).toBe(200);
  expect(seen.at(-1)).toEqual({
    auth: "Bearer fixture-proxy",
    method: "PUT",
    path: "/backup/pack?since=5",
    sha: createHash("sha256").update(body).digest("hex"),
  });
});

const TOO_LARGE = 413;
const NO_TOKEN = 401;
// /mcp with a signed token keeps the cap; with none, it answers 401 before reading any body.
it("Life's own routes still refuse a body over 256 KiB, /mcp with a token too; only /voice takes more", async () => {
  const token = await pairedAccessTokenOf((path, init) =>
    fetch(at(path), init)
  );
  const oversized = (path: string, headers: Record<string, string> = {}) =>
    fetch(at(path), {
      body: randomBytes(300 * 1024),
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    });
  const answers = [
    await oversized("/auth/oauth2/token"),
    await oversized("/mcp", { authorization: `Bearer ${token}` }),
    await oversized("/mcp"),
  ];
  expect(answers.map((r) => r.status)).toStrictEqual([
    TOO_LARGE,
    TOO_LARGE,
    NO_TOKEN,
  ]);
});

it("the voice server's answer passes as it came, gzip included", async () => {
  const res = await fetch(at("/voice/gzip"), { headers, decompress: false });
  expect(res.headers.has("authorization")).toBe(false);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(
    new Uint8Array(gzipSync("made-up words"))
  );
});

it("a long poll outlasts the listener's idle limit", async () => {
  // Bun checks idle limits every few seconds: 4 s is past a 1 s limit for sure.
  expect((await fetch(at("/voice/changes?wait=4"), { headers })).status).toBe(
    200
  );
}, 20_000); // the 4 s wait itself, then a loaded Mac's slack

it("the speaker map stays off Life's origin, a look-alike path is not the voice server's, and its absence is a 502", async () => {
  const before = seen.length;
  const blocked = [
    "/voice/voices",
    "/voice/voices/x.js",
    "/voice//voices",
    "/voice///voices",
    "/voice//voices/page.js",
    "/voice///voices/page.js",
    "/voice/%76oices",
    "/voice/%2fvoices",
    "/voice/%2Fvoices/page.js",
    "/voice/%5cvoices",
    "/voice/a/../voices",
    "/voice/./voices",
    "/voice/a/%2e%2e/voices",
    "/voice/Voices",
    "/voice/%E0%A4%A",
    "/%76oice/voices",
    "/%76oice/health",
    "/voicex/health",
  ];
  const results = await Promise.all(
    blocked.map(async (path) => {
      const res = await fetch(at(path), { headers });
      return [path, res.status, await res.text()] as const;
    })
  );
  expect(results).toEqual(blocked.map((path) => [path, 404, "not found"]));
  expect(seen.length).toBe(before);
  const off = lifeAt("http://127.0.0.1:1");
  expect(
    (await fetch(`http://127.0.0.1:${off.port}/voice/health`, { headers }))
      .status
  ).toBe(502);
  await off.stop(true);
});

const rawGet = (
  port: number,
  rawPath: string,
  authorization = headers.authorization
) =>
  new Promise<{ body: string; status: string }>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port }, () => {
      socket.write(
        `GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: ${authorization}\r\nConnection: close\r\n\r\n`
      );
    });
    let out = "";
    socket.on("data", (chunk) => {
      out += chunk.toString();
    });
    socket.on("error", reject);
    socket.on("end", () => {
      const [head = "", body = ""] = out.split("\r\n\r\n");
      resolve({ body, status: head.split("\r\n")[0] ?? "" });
    });
  });

it("repeated slashes, traversal and backslashes cannot reach a mounted /voices route over raw HTTP", async () => {
  // Mirrors the voice server's `.route("/", voicePageRoutes())`, where `//voices` would otherwise normalize to `/voices`.
  const pages = new Hono()
    .get("/voices", (c) => c.html("<h1>speaker map</h1>"))
    .get("/voices/page.js", (c) => c.text("console.log('map')"));
  let hits = 0;
  const mapVoice = Bun.serve({
    fetch(req) {
      hits += 1;
      return new Hono().route("/", pages).fetch(req);
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const gateway = lifeAt(`http://127.0.0.1:${mapVoice.port}`);
  try {
    const { port } = gateway;
    if (port === undefined) {
      throw new Error("gateway bound no port");
    }
    const rawPaths = [
      "/voice//voices",
      "/voice///voices/page.js",
      "/voice/a/../voices",
      "/voice/./voices",
      "/voice/\\voices",
      "/voice/%2fvoices",
    ];
    const results = await Promise.all(
      rawPaths.map(async (rawPath) => {
        const res = await rawGet(port, rawPath);
        return [rawPath, res.status, res.body] as const;
      })
    );
    expect(results).toEqual(
      rawPaths.map((rawPath) => [
        rawPath,
        "HTTP/1.1 404 Not Found",
        "not found",
      ])
    );
    expect(hits).toBe(0);
  } finally {
    await gateway.stop(true);
    await mapVoice.stop(true);
  }
});

it("legitimate percent-encoded voice paths still forward intact", async () => {
  const before = seen.length;
  const cases = [
    ["/voice/sources/import%3Aabc/pages", "/sources/import%3Aabc/pages"],
    ["/voice/backup/pack%251", "/backup/pack%251"],
  ] as const;
  const statuses = await Promise.all(
    cases.map(
      async ([reqPath]) => (await fetch(at(reqPath), { headers })).status
    )
  );
  expect(statuses).toEqual([200, 200]);
  expect(
    seen
      .slice(before)
      .map((entry) => entry.path)
      .toSorted()
  ).toEqual(cases.map(([, expected]) => expected).toSorted());
});

it("a demo without voice reports unavailable, while a missing upstream route stays 404", async () => {
  expect((await call("/voice/missing", { headers })).status).toBe(404);
  const desktop = bearer(await pairedAccessTokenOf(call, "macApp"));
  const previous = settings().voice;
  const sent = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("a demo must never reach the host's voice server")
  );
  try {
    setSettings({ voice: null });
    const app = publicPortRoutes();
    const path = "/voice/owner-voice";
    expect((await app.request(path)).status).toBe(401);
    expect((await app.request(path, { headers: desktop })).status).toBe(403);
    for (const route of [path, "/voice/health"]) {
      const res = await app.request(route, { headers });
      expect(res.status, route).toBe(503);
      expect(await res.text()).toBe("Voice unavailable");
    }
    expect(sent).not.toHaveBeenCalled();
  } finally {
    sent.mockRestore();
    setSettings({ voice: previous ?? null });
  }
});

it("/voice forwards to the setting, else voice's own address on his own Life only", () => {
  const set = "http://127.0.0.1:9";
  expect(voiceAddressOf({ own: false, set })).toBe(set);
  expect(voiceAddressOf({ own: true, set: undefined })).toBe(VOICE_URL);
  expect(voiceAddressOf({ own: false, set: undefined })).toBeUndefined();
});

it("phones keep every documented method and query, Mac apps reach only two GETs", async () => {
  const desktop = bearer(await pairedAccessTokenOf(call, "macApp"));
  expect(await (await call(reads[0], { headers })).json()).toEqual(live);
  expect(await (await call(reads[1], { headers })).json()).toEqual(latest);
  const { paths } = z
    .object({ paths: z.record(z.string(), z.record(z.string(), z.unknown())) })
    .parse(
      await Bun.file(
        join(import.meta.dir, "../../../../voice-server/openapi.json")
      ).json()
    );
  for (const [pattern, operations] of Object.entries(paths)) {
    const path = `/voice${pattern.replaceAll(/\{[^}]+\}/g, "example")}`;
    for (const verb of Object.keys(operations)) {
      const method = verb.toUpperCase();
      const query = `${path}?since=5`;
      const phone = await call(query, { headers, method });
      expect(phone.status, query).toBe(200);
      expect(seen.at(-1)).toMatchObject({
        method,
        path: query.slice("/voice".length),
      });
      if (method === "GET" && reads.some((read) => read === path)) {
        continue;
      }
      const before = seen.length;
      expect(
        (await call(path, { headers: desktop, method })).status,
        method + path
      ).toBe(403);
      expect(seen.length).toBe(before);
    }
  }
});

it("only a current Mac or phone grant reaches the two reads", async () => {
  const token = await pairedAccessTokenOf(call, "macApp");
  const jwk = z
    .looseObject({ kid: z.string(), kty: z.string() })
    .parse(readOAuthState().key);
  const key = await importJWK(jwk, "EdDSA");
  const denied = async (value: string, status: number) => {
    const before = seen.length;
    for (const path of reads)
      expect((await call(path, { headers: bearer(value) })).status).toBe(
        status
      );
    expect(seen.length).toBe(before);
  };
  for (const kind of ["external", "agent", "satellite"] as const)
    await denied(await pairedAccessTokenOf(call, kind), 403);
  const claims = decodeJwt(token);
  const signed = (extra: Record<string, unknown>) =>
    new SignJWT({ ...claims, ...extra })
      .setProtectedHeader({ alg: "EdDSA", kid: jwk.kid })
      .sign(key);
  expect(
    (await call(reads[0], { headers: bearer(await signed({})) })).status
  ).toBe(200);
  for (const extra of [
    { phone: true },
    { agent: "example" },
    { satellite: true },
  ])
    await denied(await signed(extra), 401);
  revokePairedApp(String(decodeJwt(token).client_id), "fixture", "tap");
  await denied(token, 401);
  await denied("invalid", 401);
});

it("a Mac sees only the pendant and recent words without changing phone or pendant state", async () => {
  const desktop = bearer(await pairedAccessTokenOf(call, "macApp"));
  const state = async () => [
    readOAuthState(),
    await (await call(reads[0], { headers })).text(),
  ];
  const before = await state();
  const expected = [
    { pendant },
    { passages: [{ ...passage, turns: [{ ...turn, speaker }] }], wordless },
  ];
  for (const [index, path] of reads.entries()) {
    const count = seen.length;
    const response = await call(path, { headers: desktop });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify([...response.headers])).not.toContain(
      "fixture-proxy"
    );
    expect(await response.json()).toEqual(expected[index]);
    expect(seen.slice(count)).toMatchObject([
      { path: path.slice(6), auth: "Bearer fixture-proxy" },
    ]);
  }
  expect(await state()).toEqual(before);
});

it("a Mac cannot vary the method or the URL Bun passes to admission", async () => {
  const desktop = bearer(await pairedAccessTokenOf(call, "macApp"));
  const port = life.port;
  if (port === undefined) throw new Error("gateway bound no port");
  const before = seen.length;
  for (const path of reads) {
    for (const method of ["HEAD", "OPTIONS", "POST", "PUT", "DELETE", "PATCH"])
      expect(
        (await call(path, { headers: desktop, method })).status,
        method + path
      ).toBe(403);
    for (const variant of [
      `${path}?x=1`,
      `${path}/`,
      `${path}/more`,
      path.replace("/voice/", "/voice//"),
      path.replace("/voice/", "/%76oice/"),
      path.replace("/live", "/%6cive").replace("/latest", "/%6catest"),
      path.replace("/voice/", "/voice/%2f"),
      path.replace("/voice/", "/voice/%5c"),
    ]) {
      const res = await rawGet(port, variant, desktop.authorization);
      expect(res.status, variant).toBe("HTTP/1.1 403 Forbidden");
    }
  }
  expect(seen.length).toBe(before);
  for (const path of ["/voice/./status/live", "/voice/a/%2e%2e/status/live"]) {
    const count = seen.length;
    const res = await rawGet(port, path, desktop.authorization);
    expect(res.status).toBe("HTTP/1.1 200 OK");
    expect(JSON.parse(res.body)).toEqual({ pendant });
    expect(seen.slice(count).map((r) => r.path)).toEqual(["/status/live"]);
  }
});

it("a Mac sends no client headers upstream and gets no credentials or redirects back", async () => {
  const calls: unknown[] = [];
  const replies = [
    Response.json(
      { pendant: null },
      { headers: { authorization: "Bearer fixture-proxy", etag: "private" } }
    ),
    Response.json({ pendant: { ...pendant, connection: "fixture-proxy" } }),
    new Response("fixture-proxy", { status: 500 }),
    new Response("fixture-proxy", {
      status: 302,
      headers: { location: "/health" },
    }),
    Response.json({ phones: [] }),
  ];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      calls.push([
        req.method,
        new URL(req.url).pathname,
        req.headers.get("authorization"),
        req.headers.get("x-client"),
        req.headers.get("cookie"),
      ]);
      return replies.shift() ?? new Response("unexpected");
    },
  });
  const gateway = lifeAt(upstream.url.origin);
  try {
    const desktop = bearer(await pairedAccessTokenOf(call, "macApp"));
    const request = () =>
      fetch(new URL(reads[0], gateway.url), {
        headers: { ...desktop, "x-client": "phone", cookie: "session=phone" },
        redirect: "manual",
      });
    const first = await request();
    expect(first.headers.has("etag")).toBe(false);
    expect(first.headers.has("authorization")).toBe(false);
    expect(await first.json()).toEqual({ pendant: null });
    for (let i = 0; i < 4; i++) {
      const res = await request();
      expect(res.status).toBe(502);
      expect(await res.text()).toBe("Voice unavailable");
      expect(res.headers.has("location")).toBe(false);
    }
    expect(calls).toEqual(
      Array.from({ length: 5 }, () => [
        "GET",
        "/status/live",
        "Bearer fixture-proxy",
        null,
        null,
      ])
    );
  } finally {
    await gateway.stop(true);
    await upstream.stop(true);
  }
});

it("sets x-life-client-id from the verified OAuth client on reads, writes and Mac reads, overwriting forged values, and refuses agent and helper Mac tokens", async () => {
  const observed: {
    clientId: string | null;
    method: string;
    path: string;
  }[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      observed.push({
        clientId: req.headers.get("x-life-client-id"),
        method: req.method,
        path: new URL(req.url).pathname,
      });
      if (new URL(req.url).pathname === "/status/live") {
        return Response.json(live);
      }
      return Response.json({ stored: true });
    },
  });
  const gateway = lifeAt(upstream.url.origin);
  try {
    const phoneToken = await pairedAccessTokenOf(call, "phone");
    const phoneClientId = String(decodeJwt(phoneToken).client_id);
    const macToken = await pairedAccessTokenOf(call, "macApp");
    const macClientId = String(decodeJwt(macToken).client_id);
    const agentToken = await pairedAccessTokenOf(call, "agent");
    const satelliteToken = await pairedAccessTokenOf(call, "satellite");

    // Phone read with a forged x-life-client-id gets overwritten with its verified client_id.
    const phoneRead = await fetch(new URL("/voice/status/live", gateway.url), {
      headers: {
        ...bearer(phoneToken),
        "x-life-client-id": "forged-read-id",
      },
    });
    expect(phoneRead.status).toBe(200);

    // Phone write with a forged x-life-client-id gets overwritten with its verified client_id.
    const phoneWrite = await fetch(
      new URL("/voice/health/heartbeat", gateway.url),
      {
        body: "{}",
        headers: {
          ...bearer(phoneToken),
          "content-type": "application/json",
          "x-life-client-id": "forged-write-id",
        },
        method: "POST",
      }
    );
    expect(phoneWrite.status).toBe(200);

    // Mac read gets its verified client_id upstream, receives linkedPlatform, and has isAskingPhone stripped.
    const macRead = await fetch(new URL("/voice/status/live", gateway.url), {
      headers: {
        ...bearer(macToken),
        "x-life-client-id": "forged-mac-id",
      },
    });
    expect(macRead.status).toBe(200);
    const macBody: unknown = await macRead.json();
    expect(macBody).toEqual({ pendant });

    expect(observed).toEqual([
      { clientId: phoneClientId, method: "GET", path: "/status/live" },
      { clientId: phoneClientId, method: "POST", path: "/health/heartbeat" },
      { clientId: macClientId, method: "GET", path: "/status/live" },
    ]);

    // Agent and helper Mac (satellite) tokens cannot read or write /voice/* and never reach upstream.
    for (const token of [agentToken, satelliteToken]) {
      const r = await fetch(new URL("/voice/status/live", gateway.url), {
        headers: { ...bearer(token), "x-life-client-id": "forged" },
      });
      expect(r.status).toBe(403);
      const w = await fetch(new URL("/voice/health/heartbeat", gateway.url), {
        body: "{}",
        headers: {
          ...bearer(token),
          "content-type": "application/json",
          "x-life-client-id": "forged",
        },
        method: "POST",
      });
      expect(w.status).toBe(403);
    }
    expect(observed).toHaveLength(3);
  } finally {
    await gateway.stop(true);
    await upstream.stop(true);
  }
});

it("both paired voice paths bypass proxies and refuse redirects", async () => {
  const desktop = bearer(await pairedAccessTokenOf(call, "macApp"));
  const sent = spyOn(globalThis, "fetch");
  try {
    await fetch(at("/voice/health"), { headers });
    await fetch(at(reads[0]), { headers: desktop });
    const upstream = sent.mock.calls.filter(
      ([input]) =>
        new URL(input instanceof Request ? input.url : String(input)).port ===
        String(voice.port)
    );
    expect(upstream).toHaveLength(2);
    for (const [, init] of upstream)
      expect(init).toMatchObject({ proxy: false, redirect: "manual" });
  } finally {
    sent.mockRestore();
  }
});
