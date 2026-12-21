import { afterAll, expect, it } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { connect } from "node:net";
import { gzipSync } from "node:zlib";

import { Hono } from "hono";

import {
  isOwnerAnsweredTurn,
  OWNER_SPEAKER_ANSWERS,
} from "../../sources/voice-server/owner-speaker-answers";
import { VOICE_URL } from "../../sources/voice-server/voice-server-call";
import { pairedAccessTokenOf } from "../../test-data/connector/paired-token";
import { publicPortRoutes, voiceAddressOf } from "./server";

// A made-up voice server: echoes what reached it, a gzipped answer, a long wait, and its map page.
const seen: { path: string; auth: string | null; sha: string }[] = [];
const voice = Bun.serve({
  async fetch(req) {
    const { pathname, search } = new URL(req.url);
    const body = new Uint8Array(await req.arrayBuffer());
    seen.push({
      auth: req.headers.get("authorization"),
      path: `${pathname}${search}`,
      sha: createHash("sha256").update(body).digest("hex"),
    });
    if (pathname === "/gzip") {
      return new Response(gzipSync("made-up words"), {
        headers: { "content-encoding": "gzip" },
      });
    }
    if (pathname === "/changes") {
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
    fetch: publicPortRoutes(voiceAt).fetch,
    hostname: "127.0.0.1",
    // Life's listener as it serves, but an idle limit of 1 s, so the long poll's test is quick.
    idleTimeout: 1,
    port: 0,
  });
const life = lifeAt(`http://127.0.0.1:${voice.port}`);
const at = (path: string) => `http://127.0.0.1:${life.port}${path}`;
afterAll(() => {
  life.stop(true);
  voice.stop(true);
});

it("/voice/… reaches the voice server without its prefix, with its query and token, its body whole", async () => {
  const body = randomBytes(20 * 1024 * 1024);
  const res = await fetch(at("/voice/backup/pack?since=5"), {
    body,
    headers: { authorization: "Bearer made-up" },
    method: "PUT",
  });
  expect(res.status).toBe(200);
  expect(seen.at(-1)).toEqual({
    auth: "Bearer made-up",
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
  const res = await fetch(at("/voice/gzip"), { decompress: false });
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(
    new Uint8Array(gzipSync("made-up words"))
  );
});

it("a long poll outlasts the listener's idle limit", async () => {
  // Bun checks idle limits every few seconds: 4 s is past a 1 s limit for sure.
  expect((await fetch(at("/voice/changes?wait=4"))).status).toBe(200);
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
      const res = await fetch(at(path));
      return [path, res.status, await res.text()] as const;
    })
  );
  expect(results).toEqual(blocked.map((path) => [path, 404, "not found"]));
  expect(seen.length).toBe(before);
  const off = lifeAt("http://127.0.0.1:1");
  expect(
    (await fetch(`http://127.0.0.1:${off.port}/voice/health`)).status
  ).toBe(502);
  off.stop(true);
});

const rawGet = (port: number, rawPath: string) =>
  new Promise<{ body: string; status: string }>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port }, () => {
      socket.write(
        `GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`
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
    if (!port) {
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
    gateway.stop(true);
    mapVoice.stop(true);
  }
});

it("legitimate percent-encoded voice paths still forward intact", async () => {
  const before = seen.length;
  const cases = [
    ["/voice/sources/import%3Aabc/pages", "/sources/import%3Aabc/pages"],
    ["/voice/backup/pack%251", "/backup/pack%251"],
  ] as const;
  const statuses = await Promise.all(
    cases.map(async ([reqPath]) => (await fetch(at(reqPath))).status)
  );
  expect(statuses).toEqual([200, 200]);
  expect(
    seen
      .slice(before)
      .map((entry) => entry.path)
      .toSorted()
  ).toEqual(cases.map(([, expected]) => expected).toSorted());
});

it("with no voice server set, Life has no /voice", async () => {
  const res = await publicPortRoutes("").request("/voice/health");
  expect(res.status).toBe(404);
});

it("/voice forwards to the setting, else voice's own address on his own Life only", () => {
  const set = "http://127.0.0.1:9";
  expect(voiceAddressOf({ own: false, set })).toBe(set);
  expect(voiceAddressOf({ own: true, set: undefined })).toBe(VOICE_URL);
  expect(voiceAddressOf({ own: false, set: undefined })).toBeUndefined();
});

it("forwarding owner confirmation or speaker assignment arms the host-side finality guard", async () => {
  rmSync(OWNER_SPEAKER_ANSWERS, { force: true });
  try {
    const confirm = await fetch(at("/voice/owner-voice/confirm"), {
      body: JSON.stringify({ jobId: "job-confirm-1", turnIndex: 2 }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(confirm.status).toBe(200);
    expect(
      isOwnerAnsweredTurn("job-confirm-1:2@2026-12-21T10:00:00.000Z")
    ).toBe(true);
    expect(
      isOwnerAnsweredTurn("job-confirm-1:1@2026-12-21T10:00:00.000Z")
    ).toBe(false);

    const assign = await fetch(
      at("/voice/transcripts/job-assign-1/speakers/SPEAKER_01"),
      {
        body: JSON.stringify({
          target: { kind: "person", personId: "p-me" },
          turnIndex: 0,
        }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      }
    );
    expect(assign.status).toBe(200);
    expect(isOwnerAnsweredTurn("job-assign-1:0@2026-12-21T10:00:00.000Z")).toBe(
      true
    );
  } finally {
    rmSync(OWNER_SPEAKER_ANSWERS, { force: true });
  }
});
