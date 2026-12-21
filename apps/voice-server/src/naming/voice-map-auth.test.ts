import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";

import { mintToken } from "../../scripts/mint-token";
import { createApp, openApiDocument, READS } from "../app";
import { loadConfig, services } from "../services";
import {
  OWNER_TOKEN,
  seedTranscript,
  testConfig,
  testDb,
} from "../test-support/testing";
import { namingQueue } from "./naming-queue";

let env: ReturnType<typeof testDb>;
beforeAll(() => {
  env = testDb();
});
beforeEach(() => {
  env.reset();
});
afterAll(() => {
  env.drop();
});
const mapToken = mintToken("map");
const config = () =>
  testConfig("http://localhost:1", {
    CORRECTIONS_TOKEN_HASH: sha256Hex("corrector"),
    MAC_TOKEN_HASH: sha256Hex("helper"),
    MAP_TOKEN_HASH: mapToken.hash,
    READ_TOKEN_HASH: sha256Hex("reader"),
  });
const app = () => {
  const queue = namingQueue(env.db);
  const map = queue.projection();
  return createApp(
    services(config(), env.db, {
      intelligence: null,
      queue: {
        items: () => queue.items(),
        likeness: () => [],
        map: () => map,
      },
    })
  );
};
const headers = (token = mapToken.token) => ({
  Authorization: `Bearer ${token}`,
  "Content-Type": "application/json",
});

test("map token kind mints only its own hash and config validates it", () => {
  expect(mapToken.variable).toBe("MAP_TOKEN_HASH");
  expect(mapToken.hash).toBe(sha256Hex(mapToken.token));
  expect(mintToken("map").token).not.toBe(mapToken.token);
  expect(config().MAP_TOKEN_HASH).toBe(mapToken.hash);
  expect(() => loadConfig({ MAP_TOKEN_HASH: "bad" })).toThrow();
  expect(() => mintToken("not-a-kind")).toThrow();
  for (const kind of ["device", "mac", "read", "corrections"]) {
    const variable: string = mintToken(kind).variable;
    expect(variable).toBe(`${kind.toUpperCase()}_TOKEN_HASH`);
  }
});

test("map token opens exactly the map, existing clip audio and queue answer", async () => {
  const server = app();
  const status = async (path: string, method = "GET", token = mapToken.token) =>
    (
      await server.request(path, {
        body: method === "GET" ? null : "{}",
        headers: headers(token),
        method,
      })
    ).status;
  expect(await status("/speakers/map")).toBe(200);
  // Off-map audio is refused with 403 for map tokens (device token still sees 404).
  expect(
    await status("/transcripts/00000000-0000-0000-0000-000000000000/audio")
  ).toBe(403);
  expect(
    await status(
      "/transcripts/00000000-0000-0000-0000-000000000000/audio",
      "GET",
      OWNER_TOKEN
    )
  ).toBe(404);
  expect(
    await status(`/transcripts/${randomUUID()}/speakers/voice`, "PUT")
  ).toBe(400);
  expect(await status("/naming-queue/answer", "POST")).toBe(400);
  for (const [method, path] of [
    ["GET", "/changes"],
    ["GET", "/naming-queue"],
    ["GET", "/status"],
    ["GET", "/openapi.json"],
    ["GET", "/switches"],
    ["POST", "/search"],
    ["PATCH", `/people/${randomUUID()}`],
    ["POST", "/speakers/map"],
    ["POST", `/transcripts/${randomUUID()}/audio`],
    ["GET", "/naming-queue/answer"],
    ["GET", `/transcripts/${randomUUID()}/audio/extra`],
  ]) {
    expect(await status(path ?? "", method)).toBe(403);
  }
  for (const token of ["reader", "corrector"]) {
    expect(await status("/speakers/map", "GET", token)).toBe(403);
  }
  expect(await status("/speakers/map", "GET", "nobody")).toBe(401);
  expect(await status("/speakers/map", "GET", "helper")).toBe(401);
  expect((await server.request("/speakers/map")).status).toBe(401);
  expect(await status("/speakers/map", "GET", OWNER_TOKEN)).toBe(200);
});

test("map token refuses a turn outside the current map without writing", async () => {
  const jobId = seedTranscript(env.db, [
    { end: 10, speakerId: "a", start: 0, text: "Outside the map" },
  ]);
  const server = app();
  const before = env.db.$client.serialize();
  for (const turnIndex of [0, undefined]) {
    const response = await server.request(`/transcripts/${jobId}/speakers/a`, {
      body: JSON.stringify({ target: { kind: "unknown" }, turnIndex }),
      headers: headers(),
      method: "PUT",
    });
    expect(response.status).toBe(403);
  }
  // Several people must all exist, like any person a correction names.
  const several = await server.request(`/transcripts/${jobId}/speakers/a`, {
    body: JSON.stringify({
      target: { kind: "several", people: [randomUUID()], unknown: false },
    }),
    headers: headers(OWNER_TOKEN),
    method: "PUT",
  });
  expect(several.status).toBe(404);
  expect(env.db.$client.serialize()).toEqual(before);
});

test("voice-reader-route-contract: OpenAPI marks exactly the routes opened by a reader token", () => {
  const document = openApiDocument(app(), config());
  const marked = Object.entries(document.paths ?? {}).flatMap(
    ([path, methods]) =>
      Object.entries(methods).flatMap(
        ([method, operation]: [string, unknown]) =>
          operation !== null &&
          typeof operation === "object" &&
          "x-scope" in operation &&
          operation["x-scope"] === "reader"
            ? [`${method.toUpperCase()} ${path}`]
            : []
      )
  );
  expect(marked.sort()).toEqual([...READS].sort());
});
