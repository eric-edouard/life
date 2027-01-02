import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";

import {
  hasLiveVoice,
  readLiveVoiceNow,
  readLiveVoiceProviders,
} from "../../../core/live-voice-providers";
import { SECRETS } from "../../../core/secret";
import { setSettings } from "../../../core/settings";
import { addLiveVoiceKey, removeLiveVoiceKey } from "./change-key";

afterEach(() => {
  rmSync(SECRETS.liveVoiceKeys, { force: true });
  setSettings({ liveVoice: null });
});

/** A provider that answers `status`, and what it was asked. */
const answering = (status: number) => {
  const asked: { headers: Headers; redirect?: RequestRedirect; url: string }[] =
    [];
  const ask = Object.assign(
    (url: string | URL | Request, init?: RequestInit) => {
      asked.push({
        headers: new Headers(init?.headers),
        redirect: init?.redirect,
        url: new Request(url).url,
      });
      return Promise.resolve(new Response(null, { status }));
    },
    { preconnect: () => undefined }
  );
  return { ask, asked };
};

test("a key is kept once its provider takes it, and never shown; it is the voice he talks with until he chooses", async () => {
  expect(hasLiveVoice()).toBe(false);
  const { ask, asked } = answering(200);
  await addLiveVoiceKey("gemini", "made-up-gemini", ask);
  expect(readLiveVoiceNow()).toEqual({
    apiKey: "made-up-gemini",
    choices: {
      language: "Automatic",
      softTicks: true,
      speed: "Normal",
      voice: "aoede",
    },
    provider: "gemini",
  });
  // Never in the address, which proxies and logs keep; never follow redirects with key headers.
  expect(asked[0]?.url).not.toContain("made-up-gemini");
  expect(asked[0]?.headers.get("x-goog-api-key")).toBe("made-up-gemini");
  expect(asked[0]?.redirect).toBe("error");

  await addLiveVoiceKey("openai", "made-up-openai", ask);
  expect(asked[1]?.redirect).toBe("error");
  setSettings({
    liveVoice: { openai: { voice: "cedar" }, provider: "openai" },
  });
  expect(readLiveVoiceNow()).toMatchObject({
    apiKey: "made-up-openai",
    choices: { speed: "Normal", voice: "cedar" },
    provider: "openai",
  });
  expect(JSON.stringify(readLiveVoiceProviders())).not.toContain("made-up");
  expect(readLiveVoiceProviders()).toMatchObject([
    { hasKey: true, id: "openai", isOn: true },
    { hasKey: true, id: "gemini", isOn: false },
  ]);

  // Without its key the one he chose does not answer, and the other never takes its place unasked.
  removeLiveVoiceKey("openai");
  expect(hasLiveVoice()).toBe(false);
  setSettings({ liveVoice: { provider: "off" } });
  expect(hasLiveVoice()).toBe(false);
  removeLiveVoiceKey("gemini");
  expect(existsSync(SECRETS.liveVoiceKeys)).toBe(false);
});

test("a wrong key, or a provider out of reach, keeps nothing and says which", async () => {
  await expect(
    addLiveVoiceKey("openai", "wrong-key", answering(401).ask)
  ).rejects.toThrow("OpenAI refused this key.");
  await expect(
    addLiveVoiceKey("gemini", "wrong-key", answering(400).ask)
  ).rejects.toThrow("Google refused this key.");
  await expect(
    addLiveVoiceKey("gemini", "a-key", answering(503).ask)
  ).rejects.toThrow("Google did not answer.");
  const unreachable = Object.assign(
    () => Promise.reject(new Error("no network")),
    { preconnect: () => undefined }
  );
  await expect(addLiveVoiceKey("openai", "a-key", unreachable)).rejects.toThrow(
    "OpenAI could not be reached."
  );
  expect(existsSync(SECRETS.liveVoiceKeys)).toBe(false);
  // One limited to talking may not read the list of models, and works.
  await addLiveVoiceKey("openai", "talk-only", answering(403).ask);
  expect(hasLiveVoice()).toBe(true);
});

test("keys that can't be read are never written over", async () => {
  writeFileSync(SECRETS.liveVoiceKeys, "{ cut off sk-made-up");
  expect(hasLiveVoice()).toBe(false);
  await expect(
    addLiveVoiceKey("openai", "a-key", answering(200).ask)
  ).rejects.toThrow("The live voice keys can't be read.");
});
