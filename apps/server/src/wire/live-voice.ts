import { z } from "zod";

import { IntegrationAppearanceSchema } from "./integration";
import { MainSessionScreen } from "./main-session-wire";

// Wire contracts for live voice conversations (`GET /live-voice*`, `POST /live-voice/*`)
// and the plugin summary in `read_settings`. Pure schemas and bounds only.

export const LIVE_VOICE_MIN_SPEED = 0.7;
export const LIVE_VOICE_MAX_SPEED = 1.5;
/** The rate of every sound in the stream: 16-bit mono PCM. */
export const LIVE_VOICE_SAMPLE_RATE_HZ = 24_000;
export const LIVE_VOICE_MAX_PCM_BYTES = 64 * 1024;
/** Base64 length upper bound for `LIVE_VOICE_MAX_PCM_BYTES` decoded bytes. */
export const LIVE_VOICE_MAX_PCM_BASE64_CHARS =
  Math.ceil(LIVE_VOICE_MAX_PCM_BYTES / 3) * 4;

/** Validates base64-encoded 16-bit mono PCM bounded to `maxBytes` decoded bytes. */
export function isValidPcmBase64(
  value: unknown,
  maxBytes = LIVE_VOICE_MAX_PCM_BYTES
): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > LIVE_VOICE_MAX_PCM_BASE64_CHARS
  ) {
    return false;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    return false;
  }
  const bytes = Buffer.from(value, "base64").byteLength;
  return bytes > 0 && bytes <= maxBytes && bytes % 2 === 0;
}

export const LIVE_VOICE_END_REASONS = [
  "owner",
  "goodbye",
  "quiet",
  "replaced",
  "off",
  "provider",
  "failed",
] as const;

export const LiveVoiceEndReason = z.enum(LIVE_VOICE_END_REASONS);
export type LiveVoiceEndReason = z.infer<typeof LiveVoiceEndReason>;

const LiveVoiceProviderId = z.enum(["openai", "gemini"]);

/** `GET /live-voice` (200 when a live voice is on; 204 otherwise). */
export const LiveVoiceInfo = z.strictObject({
  appearance: IntegrationAppearanceSchema.optional(),
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
});
export type LiveVoiceInfo = z.infer<typeof LiveVoiceInfo>;

/** One newline-delimited JSON event streamed by `GET /live-voice/conversation`. */
export const LiveVoiceEvent = z.discriminatedUnion("kind", [
  z.strictObject({
    conversation: z.string().min(1).max(64),
    kind: z.literal("ready"),
    speed: z.number().min(LIVE_VOICE_MIN_SPEED).max(LIVE_VOICE_MAX_SPEED),
  }),
  z.strictObject({
    kind: z.literal("alive"),
  }),
  z.strictObject({
    kind: z.literal("heard"),
    text: z.string().max(8000),
  }),
  z.strictObject({
    kind: z.literal("said"),
    text: z.string().max(8000),
  }),
  z.strictObject({
    kind: z.literal("sound"),
    pcm: z.string().min(1).max(LIVE_VOICE_MAX_PCM_BASE64_CHARS),
  }),
  z.strictObject({
    kind: z.literal("interrupted"),
  }),
  z.strictObject({
    ask: z.number().int().min(1),
    kind: z.literal("asked"),
    words: z.string().min(1).max(8000),
  }),
  z.strictObject({
    ask: z.number().int().min(1),
    kind: z.literal("step"),
    text: z.string().min(1).max(400),
  }),
  z.strictObject({
    ask: z.number().int().min(1),
    kind: z.literal("answered"),
  }),
  z.strictObject({
    kind: z.literal("ended"),
    message: z.string().min(1).max(1000).optional(),
    provider: LiveVoiceProviderId.optional(),
    reason: LiveVoiceEndReason,
    setup: z.enum(["off", "missing_key", "refused_key", "unpaired"]).optional(),
  }),
]);
export type LiveVoiceEvent = z.infer<typeof LiveVoiceEvent>;

/** `POST /live-voice/input` body: numbered PCM chunk, typed text, or empty mute heartbeat. */
export const LiveVoiceInputRequest = z.strictObject({
  conversation: z.string().min(1).max(64),
  n: z.number().int().min(1),
  pcm: z.string().min(1).max(LIVE_VOICE_MAX_PCM_BASE64_CHARS).optional(),
  text: z.string().trim().min(1).max(8000).optional(),
});
export type LiveVoiceInputRequest = z.infer<typeof LiveVoiceInputRequest>;

/** `POST /live-voice/input` 200 response (409 once the conversation has ended). */
export const LiveVoiceInputResponse = z.strictObject({
  taken: z.enum(["taken", "repeated"]),
});
export type LiveVoiceInputResponse = z.infer<typeof LiveVoiceInputResponse>;

/** `POST /live-voice/screen` body (returns 204, 409 once the conversation has ended): what is on his screen now, for his next spoken question. Never given to the provider. */
export const LiveVoiceScreenRequest = z.strictObject({
  conversation: z.string().min(1).max(64),
  screen: MainSessionScreen,
});
export type LiveVoiceScreenRequest = z.infer<typeof LiveVoiceScreenRequest>;

/** The gateway's word to the agent service (`LIVE_VOICE_EXCHANGE_PATH`): what he said to a voice and what it answered without asking Life. */
export const LiveVoiceExchange = z.strictObject({
  heard: z.string().trim().min(1).max(8000),
  /** `live:<conversation>:said:<n>`, once each. */
  key: z.string().regex(/^live:[\w-]{1,64}:said:\d{1,6}$/),
  said: z.string().trim().min(1).max(8000),
});
export type LiveVoiceExchange = z.infer<typeof LiveVoiceExchange>;

/** `POST /live-voice/end` body (returns 204). */
export const LiveVoiceEndRequest = z.strictObject({
  /** The phone's or Mac's own sound ended it (a call came in, the headset left), not his End. For the log. */
  by: z.literal("device").optional(),
  conversation: z.string().min(1).max(64),
});
export type LiveVoiceEndRequest = z.infer<typeof LiveVoiceEndRequest>;

/** One voice he can pick. */
export const LiveVoiceVoice = z.strictObject({
  /** How old it sounds. */
  age: z.number().int().min(1).max(120).optional(),
  detail: z.string().max(200).optional(),
  gender: z.enum(["female", "male", "neutral"]).optional(),
  id: z.string().min(1).max(120),
  /** The language it is made for (BCP 47, `fr-CA`); none: it speaks any. */
  language: z
    .string()
    .regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i)
    .max(35)
    .optional(),
  /** What titles its row: its own name, or how it sounds. */
  name: z.string().min(1).max(120),
  pitch: z.enum(["low", "medium", "high"]).optional(),
  /** Where its accent is from ("Montreal"). */
  place: z.string().min(1).max(60).optional(),
});
export type LiveVoiceVoice = z.infer<typeof LiveVoiceVoice>;

/** `GET /live-voice/voices` response. */
export const LiveVoiceVoicesResponse = z.strictObject({
  voices: z.array(LiveVoiceVoice).max(5000),
});
export type LiveVoiceVoicesResponse = z.infer<typeof LiveVoiceVoicesResponse>;

/** One provider in `read_settings.liveVoice`: never its key. */
export const LiveVoiceProviderView = z.strictObject({
  accent: z.string().regex(/^#[0-9A-F]{6}$/),
  /** Who hears him and bills his key, as he knows it. */
  company: z.string().min(1).max(40),
  hasKey: z.boolean(),
  id: LiveVoiceProviderId,
  isOn: z.boolean(),
  /** Where he makes a key. */
  keyPage: z.url(),
  name: z.string().min(1).max(120),
});
export type LiveVoiceProviderView = z.infer<typeof LiveVoiceProviderView>;

/** `POST /live-voice/key` body: adds his key for a provider, or removes it (`null`). Never echoed. */
export const LiveVoiceKeyRequest = z.strictObject({
  key: z
    .string()
    .trim()
    .regex(/^[\x21-\x7E]{8,500}$/)
    .nullable(),
  provider: LiveVoiceProviderView.shape.id,
});
export type LiveVoiceKeyRequest = z.infer<typeof LiveVoiceKeyRequest>;

/** Plugin summary in `read_settings.plugins`. */
export const SettingsPlugin = z.strictObject({
  appearance: IntegrationAppearanceSchema.optional(),
  capabilities: z.array(z.string().min(1).max(40)).max(10).optional(),
  description: z.string().min(1).max(300).optional(),
  error: z.string().min(1).max(200).optional(),
  id: z.string().min(1).max(64),
  isEnabled: z.boolean(),
  isPendingApproval: z.boolean(),
  missingSecrets: z.array(z.string().min(1).max(64)).max(20).optional(),
  name: z.string().min(1).max(120),
  needsApproval: z.boolean().optional(),
  reads: z.array(z.string().min(1).max(40)).max(10).optional(),
  talksTo: z.array(z.string().min(1).max(120)).max(20).optional(),
});
export type SettingsPlugin = z.infer<typeof SettingsPlugin>;
