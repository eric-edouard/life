// Composer recordings and Hey Life previews reach only this computer's speech helper, whatever proxy its settings name.
import { expect, onTestFinished, spyOn, test } from "bun:test";

import {
  transcribeBlock,
  warmSpeechService,
  transcribeComposer,
} from "./speech-service";

test("a preview refuses any web proxy and any redirect", async () => {
  // The request is checked, not a real proxy, so no proxy setting outlives this test.
  const sent = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
  onTestFinished(() => sent.mockRestore());
  const config = {
    IDENTITY_SECRET: "made-up",
    IDENTITY_TRANSCRIPTION: "on",
    IDENTITY_URL: "http://127.0.0.1:9",
  } as Parameters<typeof transcribeComposer>[0];

  await transcribeComposer(config, new Uint8Array([1]), { isPreview: true });

  expect(sent.mock.calls.map(([, init]) => init)).toMatchObject([
    { proxy: false, redirect: "error" },
  ]);
});

test("interactive and wake speech bypass local proxies, preserve remote configuration and discard helper echoes", async () => {
  const sent = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("private-canary", { status: 413 })
  );
  onTestFinished(() => sent.mockRestore());
  const local = {
    IDENTITY_SECRET: "made-up",
    IDENTITY_URL: "http://127.0.0.1:9",
    mai: { baseUrl: "http://localhost:9", slots: 1 },
  };
  const bytes = new Uint8Array([1, 2]);
  expect(await transcribeBlock(local, bytes, undefined, "interactive")).toEqual(
    {
      error: "invalid_audio",
      message: "Speech service refused audio (HTTP 413)",
    }
  );
  sent.mockRejectedValue(
    Object.assign(new Error("private-canary"), { code: "ECONNREFUSED" })
  );
  expect(await transcribeBlock(local, bytes, undefined, "early")).toEqual({
    error: "identity_unavailable",
    message: "Speech service connection failed",
    unreached: true,
  });
  await warmSpeechService(local);
  expect(sent.mock.calls).toHaveLength(3);
  for (const [, init] of sent.mock.calls)
    expect(init).toMatchObject({ proxy: false, redirect: "error" });
  const remote = { ...local, IDENTITY_URL: "https://speech.invalid" };
  sent.mockClear();
  await transcribeBlock(remote, bytes, undefined, "interactive", {
    localOnly: true,
  });
  expect(sent).not.toHaveBeenCalled();
  sent.mockResolvedValue(
    new Response(null, { status: 503, headers: { "Retry-After": "17" } })
  );
  expect(
    await transcribeBlock(remote, bytes, undefined, "interactive")
  ).toEqual({ error: "identity_busy", retryAfter: "17" });
  expect(sent.mock.calls[0]?.[1]?.redirect).toBe("error");
  expect(sent.mock.calls[0]?.[1]).not.toHaveProperty("proxy");
});
