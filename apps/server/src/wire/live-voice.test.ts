import { expect, test } from "bun:test";

import { expectWire } from "../test-data/connector/wire-fixture";
import {
  LIVE_VOICE_END_REASONS,
  LiveVoiceEndRequest,
  LiveVoiceEvent,
  LiveVoiceInfo,
  LiveVoiceInputRequest,
  LiveVoiceInputResponse,
  LiveVoiceVoicesResponse,
  SettingsPlugin,
} from "./live-voice";

const ACCENT = ["#", "8A", "B4", "F8"].join("");

test("live-voice wire schemas match the phone fixtures", () => {
  const info = LiveVoiceInfo.parse({
    appearance: { accent: ACCENT, symbol: "wave" },
    id: "gemini",
    name: "Gemini Live",
  });
  expectWire("live_voice", info);

  const events = [
    { conversation: "lv_1", kind: "ready", speed: 1.15 },
    { kind: "alive" },
    { kind: "heard", text: "Did Nora answer" },
    { kind: "said", text: "Let me look." },
    { kind: "sound", pcm: "AAA=" },
    { kind: "interrupted" },
    { ask: 1, kind: "asked", words: "Did Nora answer about dinner?" },
    { ask: 1, kind: "step", text: "Reading your messages" },
    { ask: 1, kind: "answered" },
    {
      kind: "ended",
      message: "Ended.",
      reason: "goodbye",
    },
  ].map((e) => LiveVoiceEvent.parse(e));
  expectWire("live_voice_conversation", events);

  expect(
    LiveVoiceInputRequest.parse({
      conversation: "lv_1",
      n: 1,
      pcm: "AAA=",
    })
  ).toEqual({ conversation: "lv_1", n: 1, pcm: "AAA=" });
  expect(
    LiveVoiceInputRequest.parse({
      conversation: "lv_1",
      n: 2,
      text: "Nguyen, with a y",
    })
  ).toEqual({ conversation: "lv_1", n: 2, text: "Nguyen, with a y" });
  expect(LiveVoiceInputRequest.parse({ conversation: "lv_1", n: 3 })).toEqual({
    conversation: "lv_1",
    n: 3,
  });

  const taken = LiveVoiceInputResponse.parse({ taken: "taken" });
  expectWire("live_voice_input", taken);

  expect(LiveVoiceEndRequest.parse({ conversation: "lv_1" })).toEqual({
    conversation: "lv_1",
  });
  expect(
    LiveVoiceEndRequest.safeParse({ by: "someone", conversation: "lv_1" })
      .success
  ).toBe(false);

  const voices = LiveVoiceVoicesResponse.parse({
    voices: [
      {
        detail: "Light and relaxed",
        id: "aoede",
        name: "Aoede",
      },
    ],
  });
  expectWire("live_voice_voices", voices);

  const plugin = SettingsPlugin.parse({
    appearance: { accent: ACCENT, symbol: "wave" },
    description: "Shows the tides near you.",
    id: "tide-times",
    isEnabled: true,
    isPendingApproval: false,
    name: "Tide times",
  });
  expectWire("settings_plugin", plugin);
});

test("live-voice wire schemas enforce speed, end reasons and strict bounds", () => {
  expect(
    LiveVoiceEvent.safeParse({
      conversation: "lv_1",
      kind: "ready",
      speed: 0.69,
    }).success
  ).toBe(false);
  expect(
    LiveVoiceEvent.safeParse({
      conversation: "lv_1",
      kind: "ready",
      speed: 1.51,
    }).success
  ).toBe(false);
  for (const reason of LIVE_VOICE_END_REASONS) {
    expect(LiveVoiceEvent.safeParse({ kind: "ended", reason }).success).toBe(
      true
    );
  }
  expect(
    LiveVoiceEvent.safeParse({ kind: "ended", reason: "unknown" }).success
  ).toBe(false);
  for (const field of [{ provider: "unknown" }, { setup: "blocked" }]) {
    expect(
      LiveVoiceEvent.safeParse({ kind: "ended", reason: "failed", ...field })
        .success
    ).toBe(false);
  }
  expect(
    LiveVoiceInputRequest.safeParse({ conversation: "lv_1", n: 0 }).success
  ).toBe(false);
});
