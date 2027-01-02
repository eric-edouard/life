import { afterAll, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";

import { testConfig, testDb } from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { owedTokensOf } from "../store/index";

const env = testDb();
afterAll(env.drop);

const ASK = "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f";
const TOKEN = "cc".repeat(32);

test("an activity's token finds its ask whatever the id's case: Swift writes a UUID in capitals", async () => {
  const app = createApp(
    services(
      testConfig("http://localhost:1", {
        LIFE_TOKEN_HASH: sha256Hex("life-test"),
      }),
      env.db,
      { intelligence: null, search: null }
    )
  );
  const stored = await app.request("/notifications/live-activity-token", {
    body: JSON.stringify({
      askId: ASK.toUpperCase(),
      clientId: "phone-a",
      token: TOKEN,
    }),
    headers: {
      Authorization: "Bearer life-test",
      "Content-Type": "application/json",
    },
    method: "PUT",
  });
  expect(stored.status).toBe(200);
  expect(owedTokensOf(env.db, ASK, 1).map((t) => t.token)).toEqual([TOKEN]);
});
