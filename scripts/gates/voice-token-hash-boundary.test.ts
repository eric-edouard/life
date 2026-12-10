import { expect, test } from "bun:test";
import { serverEnvOf } from "../../apps/server/src/host/processes/voice";
import { createApp } from "../../apps/voice/apps/server/src/app";
import { services } from "../../apps/voice/apps/server/src/services";
import {
  testConfig,
  testDb,
} from "../../apps/voice/apps/server/src/test-support/testing";

test("voice-token-hash-boundary: the voice server authenticates the host's device token hash", async () => {
  const token = "fixture-host-device-token";
  const host = serverEnvOf({
    at: {
      codex: "/fixture/codex",
      helpers: "/fixture/helpers",
      resources: "/fixture/resources",
      serverEnv: "/fixture/server.env",
      support: "/fixture/support",
    },
    backups: false,
    build: "fixture",
    extra: {},
    hasTunnel: false,
    publicUrl: "http://localhost:1",
    secrets: { deviceToken: token },
    speakers: false,
    windows: false,
  });
  const env = testDb();
  try {
    const app = createApp(
      services(
        testConfig("http://localhost:1", {
          DEVICE_TOKEN_HASH: host.DEVICE_TOKEN_HASH,
        }),
        env.db,
        { intelligence: null, search: null }
      )
    );
    const request = (bearer: string) =>
      app.request("/changes?since=0&wait=0", {
        headers: { Authorization: `Bearer ${bearer}` },
      });
    expect((await request(token)).status).toBe(200);
    expect((await request("wrong-token")).status).toBe(401);
  } finally {
    env.drop();
  }
});
