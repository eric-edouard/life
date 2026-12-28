// Composer recordings and Hey Life previews reach only this computer's speech helper, whatever proxy its settings name.
import { expect, onTestFinished, spyOn, test } from "bun:test";

import { transcribeComposer } from "./speech-service";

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
