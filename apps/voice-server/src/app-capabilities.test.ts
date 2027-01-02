import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import {
  VOICE_SERVER_READS,
  voiceRoutePattern,
} from "@life/server/src/voice-server/voice-server-call";
import { z } from "zod";

import { testConfig, testDb } from "../test-support/testing";
import { createApp, DEVICE } from "./app";
import { services } from "./services";

const template = (s: string) => s.replaceAll(/\{[^}]+\}/g, "{}");
const missingRights = (routes: readonly string[], calls: string[]) =>
  calls.filter((r) => !new Set(routes.map(template)).has(template(r)));

test("voice-reader-route-contract: explicit DEVICE rights cover the real phone and OpenAPI methods", () => {
  const spec = z
    .object({
      paths: z.record(z.string(), z.record(z.string(), z.unknown())),
    })
    .parse(
      JSON.parse(
        readFileSync(join(import.meta.dir, "../openapi.json"), "utf-8")
      )
    );
  const methods = new Set(["get", "post", "put", "patch", "delete"]);
  const protectedRoutes = Object.entries(spec.paths)
    .flatMap(([path, verbs]) =>
      Object.keys(verbs)
        .filter((v) => methods.has(v))
        .map((v) => `${v.toUpperCase()} ${path}`)
    )
    .filter(
      (r) =>
        r !== "GET /owner-voice/clip" &&
        // Life's settings gate alone sets it.
        r !== "GET /recording-choice" &&
        r !== "PUT /recording-choice" &&
        r !== "POST /notifications" &&
        r !== "POST /notifications/live-activity" &&
        r !== "PUT /notifications/live-activity-token" &&
        r !== "DELETE /notifications/live-activity-tokens" &&
        r !== "DELETE /notifications/push-tokens"
    );
  expect(missingRights(DEVICE, protectedRoutes)).toEqual([]);
  const folder = join(import.meta.dir, "../../ios/Kit/Sources/ServerAPI");
  const swift = readdirSync(folder)
    .filter((f) => f.endsWith(".swift"))
    .map((f) => readFileSync(join(folder, f), "utf-8"))
    .join("\n");
  const calls = [
    ...swift.matchAll(
      /(?:request|send)\("([^"\n]+)"(?:, method: "([A-Z]+)")?/g
    ),
  ].map(
    ([, path, method]) =>
      `${method ?? "GET"} /${path?.replaceAll(/\\\((?:[^()]|\([^()]*\))*\)/g, "{}")}`
  );
  const outbox = [
    ...swift.matchAll(/[=] \("(GET|POST|PUT|PATCH|DELETE)", "([^"\n]+)"/g),
  ].map(([, method, path]) => `${method} /${path}`);
  expect(calls.length).toBeGreaterThan(12);
  expect(missingRights(DEVICE, [...calls, ...outbox])).toEqual([]);
  expect(
    missingRights(
      DEVICE.filter((r) => r !== "PUT /notifications/push-token"),
      ["PUT /notifications/push-token"]
    )
  ).toEqual(["PUT /notifications/push-token"]);
  // Setup's clip is the paired computer's read alone.
  expect(DEVICE).not.toContain("GET /owner-voice/clip");
  expect(DEVICE).not.toContain("PUT /recording-choice");
  expect(DEVICE).not.toContain("POST /notifications");
  expect(DEVICE).not.toContain("POST /notifications/live-activity");
  expect(DEVICE).not.toContain("PUT /notifications/live-activity-token");
  expect(DEVICE).not.toContain("DELETE /notifications/live-activity-tokens");
  expect(DEVICE).not.toContain("DELETE /notifications/push-tokens");
});

test("voice-token-hash-boundary: each explicit capability is independently revoked", async () => {
  const env = testDb();
  const clients = [
    ["DEVICE_TOKEN_HASH", "device", "/changes?since=0&wait=0"],
    ["LIFE_TOKEN_HASH", "life", "/switches"],
    ["READ_TOKEN_HASH", "read", "/changes?since=0&wait=0"],
    ["CORRECTIONS_TOKEN_HASH", "corrections", "/changes?since=0&wait=0"],
    ["MAP_TOKEN_HASH", "map", "/speakers/map"],
  ] as const;
  const hashes = Object.fromEntries(
    clients.map(([key, token]) => [key, sha256Hex(token)])
  );
  try {
    for (const [revoked] of clients) {
      const app = createApp(
        services(
          testConfig("http://localhost:1", {
            ...hashes,
            [revoked]: sha256Hex("revoked-token"),
          }),
          env.db,
          {
            intelligence: null,
            queue: { items: () => [], likeness: () => [], map: () => null },
            search: null,
          }
        )
      );
      for (const [key, token, path] of clients) {
        const response = await app.request(path, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(key === revoked ? [401] : [200, 202]).toContain(response.status);
      }
    }
    const app = createApp(
      services(testConfig("http://localhost:1", hashes), env.db, {
        intelligence: null,
        queue: { items: () => [], likeness: () => [], map: () => null },
        search: null,
      })
    );
    expect(
      (
        await app.request("/notifications", {
          headers: { Authorization: "Bearer device" },
          method: "POST",
        })
      ).status
    ).toBe(403);
    // Map token requires the job's audio to be on the cached map (403 when map is absent or off-map).
    expect(
      (
        await app.request(
          "/transcripts/00000000-0000-4000-8000-000000000001/audio",
          { headers: { Authorization: "Bearer map" } }
        )
      ).status
    ).toBe(403);
    // Device token still gets 404 for a job with no audio.
    expect(
      (
        await app.request(
          "/transcripts/00000000-0000-4000-8000-000000000001/audio",
          { headers: { Authorization: "Bearer device" } }
        )
      ).status
    ).toBe(404);
  } finally {
    env.drop();
  }
});

test("voice-reader-route-contract: Life's real route matcher and the server's rights agree on template segments", async () => {
  const fixture = testDb();
  try {
    const app = createApp(
      services(
        testConfig("http://localhost:1", {
          CORRECTIONS_TOKEN_HASH: sha256Hex("corrections-template"),
          LIFE_TOKEN_HASH: sha256Hex("life-template"),
        }),
        fixture.db,
        {
          intelligence: null,
          queue: { items: () => [], likeness: () => [], map: () => null },
          search: null,
        }
      )
    );
    for (const [route, scope] of Object.entries(VOICE_SERVER_READS)) {
      const [method = "", path = ""] = route.split(" ");
      const concrete = path.replaceAll(
        /\{[^}]+\}/g,
        "00000000-0000-4000-8000-000000000001"
      );
      expect(voiceRoutePattern(route).test(`${method} ${concrete}`)).toBe(true);
      expect(voiceRoutePattern(route).test(`${method} ${concrete}/extra`)).toBe(
        false
      );
      const token =
        scope === "corrections" ? "corrections-template" : "life-template";
      // Malformed bodies/absent rows may fail validation; auth must recognize the same route.
      const response = await app.request(concrete, {
        headers: { Authorization: `Bearer ${token}` },
        method,
      });
      expect([401, 403], route).not.toContain(response.status);
    }
  } finally {
    fixture.drop();
  }
});
