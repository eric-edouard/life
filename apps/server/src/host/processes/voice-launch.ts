import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { isMeasuredCopy } from "../../core/clock";
import { EMBEDDER_URL } from "../../core/embedder";
import { isThere } from "../../core/files";
import { digest, sha256Hex } from "../../core/hash";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { LIFE_CODE_DIR, LIFE_STATE_DIR, TEST } from "../../core/paths";
import { resticBinaryPath } from "../../core/platform";
import type { RecordingChoice, VoiceTranscriber } from "../../core/settings";
import { secretOf, VOICE_URL } from "../../voice-server/voice-server-call";
import { LOCAL_PORT } from "../connector/connector-http";
import {
  effectiveVoiceTranscriberOf,
  isCloudVoiceAuthorized,
} from "../platform/computer";
import type { SpeechMode } from "../platform/computer-facts";
import { speechModeOf } from "../platform/computer-facts";
import { hostPlatformFor } from "../platform/host-platform";
import { IDENTITY_URL, identityEnvOf } from "../platform/speech-install";
import { hasInstalledSpeechModels } from "./speech-install-mac";

export const VOICE_CHILDREN = ["server", "identity", "embedder"] as const;
export type VoiceChild = (typeof VOICE_CHILDREN)[number];

/** Where voice's files are: its programs in Life.app (beside the helper), its data and logs on the Mac. */
export interface VoicePaths {
  helpers: string;
  resources: string;
  serverEnv: string;
  support: string;
}

/** What a child's launch is worked out from. */
export interface VoiceInputs {
  at: VoicePaths;
  /** Life's backup target (`backup`), read only when `backups` (Life's `backup` is set): voice snapshots into the same repository. */
  backup?: { password: string; repository: string };
  backups: boolean;
  /** Which Life.app build this is (`readVoiceBuild`), naming the server's error reports. */
  build: string;
  /** Whether this computer supports local Parakeet speech (`hostPlatform.isCapableHere()`). */
  capable: boolean;
  /** Verified local path of the on-demand semantic search model (`host/processes/embedder-model.ts`), undefined when absent/corrupt/disabled. */
  embedderModelPath?: string;
  /** The owner's own server keys voice doesn't manage (APNs…): `server.env`. */
  extra: Record<string, string | undefined>;
  /** His `voice.heyLifeTranscriber` choice: `mai` grants the wake clip's MAI send (`LIFE_WAKE_CLIP_GRANTED`). */
  heyLifeTranscriber?: "local" | "mai";
  /** Configured OpenRouter key (`readOpenRouterKey`), passed to voice ONLY with explicit cloud authorization. */
  openRouterKey?: string;
  /** The address the phone reaches the server at: Life's origin and `/voice`, else this Mac alone. */
  publicUrl: string;
  /** Whether this computer can recognize a voice (`hostPlatform.canRecognizeHere()`), even one that can't transcribe. */
  recognizes: boolean;
  /** Life's copy of what he keeps of what the pendant hears (`voice.recordingChoice`): the server takes it before any recording. */
  recordingChoice?: RecordingChoice;
  secrets: Record<string, unknown>;
  /** His `voice.speakers` choice: recognition on unless he turned it off. */
  speakers: boolean;
  /** Owner agreed to download Mac local speech models (`voice.speechModelsConsent`). */
  speechModelsConsent?: boolean;
  /** Explicit stored `voice.transcriber` choice (`local`, `hybrid`, or `mai`), undefined when unset or legacy. */
  transcriber?: VoiceTranscriber;
  /** Whether this is the Windows host, where the supervisor keeps voice (server, speaker recognition and embedder) instead of launchd. */
  windows: boolean;
}

/** A child's program, arguments and environment (its own; `PASSED` is added at the run). */
export interface VoiceLaunch {
  args: string[];
  binary: string;
  env: Record<string, string>;
}

const defined = (o: Record<string, string | undefined>) =>
  Object.fromEntries(
    Object.entries(o).filter((e): e is [string, string] => e[1] !== undefined)
  );

/** The recordings (their database and audio) under `support`: all that `voice-server export` and `import` need. */
export const recordingsEnvOf = (support: string) => ({
  AUDIO_DIR: join(support, "audio"),
  DATABASE_PATH: join(support, "archive.sqlite"),
});

/**
 * The server's environment: its recordings, the token hashes (never the tokens), `OPENROUTER_API_KEY` and
 * `LIFE_CLOUD_SPEECH_SCOPE` (`hybrid` or `mai`, only the chosen mode) ONLY when explicit cloud transcription is
 * authorized (`effectiveVoiceTranscriberOf`), the address the phone reaches, restic when backups are on (Life's own
 * target, `backup`), local speech and its separate recognition switch, the build, and `server.env` under them: restic's, speaker
 * recognition's, retired ElevenLabs and Resend alert keys, `OPENROUTER_API_KEY`, `LIFE_CLOUD_SPEECH_SCOPE` and the wake clip grant are stripped from
 * `server.env` so no env file override can smuggle credentials, widen scope, or re-enable retired providers.
 */
const isStrippedServerEnv = (k: string): boolean =>
  ["DEVICE_TOKEN_HASH", "LIFE_TOKEN_HASH", "VOICE_PROXY_TOKEN_HASH"].includes(
    k.toUpperCase()
  ) ||
  k.startsWith("RESTIC_") ||
  k.startsWith("IDENTITY_") ||
  k.startsWith("ELEVENLABS_") ||
  k.startsWith("ALERT_EMAIL_") ||
  k === "RESEND_API_KEY" ||
  k === "OPENROUTER_API_KEY" ||
  k === "LIFE_CLOUD_SPEECH_SCOPE" ||
  k === "LIFE_RECORDING_CHOICE" ||
  k === "LIFE_WAKE_CLIP_GRANTED";

const speechEnvOf = (v: VoiceInputs): Record<string, string | undefined> => {
  const effective = effectiveVoiceTranscriberOf(v.transcriber, v.capable);
  const cloudScope = effective === "local" ? undefined : effective;
  const hasOpenRouterKey =
    v.openRouterKey !== undefined && v.openRouterKey !== "";
  // Privacy: on his `voice.heyLifeTranscriber` `mai`, a marked job's wake clip alone goes to MAI (OpenRouter, Azure ZDR).
  // Set it to local to stop.
  const isWakeClipMai = v.heyLifeTranscriber === "mai" && hasOpenRouterKey;
  return {
    LIFE_CLOUD_SPEECH_SCOPE:
      cloudScope !== undefined && hasOpenRouterKey ? cloudScope : undefined,
    LIFE_WAKE_CLIP_GRANTED: isWakeClipMai ? "1" : undefined,
    OPENROUTER_API_KEY:
      cloudScope !== undefined || isWakeClipMai ? v.openRouterKey : undefined,
  };
};

/** What the speech service runs for these inputs, on their host. */
export const voiceSpeechModeOf = (v: VoiceInputs) =>
  speechModeOf({
    ...v,
    hearsDictation: hostPlatformFor(v.windows).hearsDictation,
  });

const backupEnvOf = (v: VoiceInputs): Record<string, string | undefined> => ({
  RESTIC_BINARY: v.backup
    ? resticBinaryPath(v.at.helpers, hostPlatformFor(v.windows).resticPlatform)
    : undefined,
  RESTIC_PASSWORD: v.backup?.password,
  RESTIC_REPOSITORY: v.backup?.repository,
});

/** Whether the speech service is allowed to download/run on this host: Windows uses explicit `install-speech`; on Mac, either already installed on disk or consented by the owner. */
export const isSpeechModelAllowed = (
  v: Pick<VoiceInputs, "at" | "speechModelsConsent" | "windows">,
  mode: SpeechMode
): boolean =>
  v.windows ||
  v.speechModelsConsent === true ||
  hasInstalledSpeechModels(identityHomeOf(v.at), mode === "full");

export function serverEnvOf(v: VoiceInputs): Record<string, string> {
  const s = (key: string) => secretOf(v.secrets, key);
  const hash = (key: string) => {
    const t = s(key);
    return t === undefined ? undefined : sha256Hex(t);
  };
  const rawMode = voiceSpeechModeOf(v);
  const mode =
    rawMode !== undefined && isSpeechModelAllowed(v, rawMode)
      ? rawMode
      : undefined;
  const own = defined({
    BUILD_SHA: v.build,
    DEVICE_TOKEN_HASH: hash("voiceProxyToken"),
    IDENTITY_RECOGNITION: mode && !v.speakers ? "off" : undefined,
    IDENTITY_SECRET: mode ? s("identitySecret") : undefined,
    // Set before the service is installed, so the end of its download never restarts the server.
    IDENTITY_TRANSCRIPTION: mode === "recognition" ? "off" : undefined,
    IDENTITY_URL: mode ? IDENTITY_URL : undefined,
    LIFE_PAIRED_CHECK_TOKEN: s("pairedPhoneCheckToken"),
    LIFE_PAIRED_CHECK_URL:
      s("pairedPhoneCheckToken") === undefined
        ? undefined
        : `http://127.0.0.1:${LOCAL_PORT}`,
    LIFE_RECORDING_CHOICE:
      v.recordingChoice && JSON.stringify(v.recordingChoice),
    LIFE_TOKEN_HASH: hash("lifeToken"),
    LISTEN_HOST: "127.0.0.1",
    PORT: new URL(VOICE_URL).port,
    PUBLIC_BASE_URL: v.publicUrl,
    ...speechEnvOf(v),
    ...backupEnvOf(v),
  });
  const extra = Object.fromEntries(
    Object.entries(v.extra).filter(([k]) => !isStrippedServerEnv(k))
  );
  extra.LIFE_STATE_DIR = isMeasuredCopy() || TEST ? "" : LIFE_STATE_DIR;
  return { ...defined(extra), ...recordingsEnvOf(v.at.support), ...own };
}

/**
 * The embedder's arguments: `model` (a GGUF) served for embeddings only, on loopback at `EMBEDDER_URL`. Four slots of
 * 2048 tokens, the model's longest input (`core/embedder.ts`'s `EMBEDDED_BYTES`), on the GPU.
 */
export const embedderArgsOf = (model: string, windows = false) => [
  "--embedding",
  "--model",
  model,
  "--host",
  "127.0.0.1",
  "--port",
  new URL(EMBEDDER_URL).port,
  "--ctx-size",
  "8192",
  "--batch-size",
  "2048",
  "--ubatch-size",
  "2048",
  "--parallel",
  "4",
  ...(windows ? [] : ["--n-gpu-layers", "999"]),
];

export const identityHomeOf = (at: VoicePaths) => join(at.support, "identity");
export const identityProjectOf = (at: VoicePaths) =>
  join(at.resources, "identity");

/** Whether this computer can transcribe or has an existing archive to read.
 * Only serverEnvOf grants cloud access, independently of the launch decision. */
export const canTranscribeOf = (
  v: Pick<VoiceInputs, "at" | "capable" | "openRouterKey" | "transcriber">
): boolean =>
  v.capable ||
  (isCloudVoiceAuthorized(v.transcriber, v.capable) &&
    v.openRouterKey !== undefined &&
    v.openRouterKey !== "") ||
  isThere(recordingsEnvOf(v.at.support).DATABASE_PATH);

/** The voice server serves push notifications, Live Activities, heartbeats, Health, location, and dictation even when no
 * speech model is set up yet, so it runs whenever bundled. */
export const canRunVoiceServerOf = (
  _v?: Pick<VoiceInputs, "at" | "capable" | "openRouterKey" | "transcriber">
): boolean => true;

/**
 * Separate-process launch specification for the bundled voice server (`Resources/voice-server/index.js` on macOS,
 * `resources/voice-server/index.js` on Windows): runs via the bundled `bun` runtime (`Helpers/bun` / `bun.exe`),
 * falling back to `life` / `life.exe` under `BUN_BE_BUN=1` only on off-Windows cross-builds that omit `bun.exe`.
 * Isolated `--config=<bundle>/bunfig.toml --no-env-file --no-install` flags ensure hostile `.env`/`bunfig.toml`
 * files in `cwd` are never loaded.
 */
export function voiceServerLaunchOf(
  at: VoicePaths,
  windows: boolean,
  extraArgs: string[],
  env: Record<string, string>
): VoiceLaunch {
  const bundleDir = join(at.resources, "voice-server");
  const bundleEntry = join(bundleDir, "index.js");
  const platform = hostPlatformFor(windows);
  const bunPath = join(at.helpers, platform.bunExecutable);
  const lifePath = join(at.helpers, platform.lifeExecutable);
  // Dev checkout fallback (`bun life move prepare|restore`, `bun life voice export|import`):
  // `dirname(process.execPath)` is Bun's bin dir, not `Contents/Helpers/life`.
  if (
    !IS_COMPILED_HELPER &&
    at.helpers === dirname(process.execPath) &&
    !existsSync(bundleEntry)
  ) {
    const devEntry = join(
      LIFE_CODE_DIR,
      "apps",
      "voice-server",
      "src",
      "index.ts"
    );
    if (existsSync(devEntry)) {
      return {
        args: ["run", devEntry, ...extraArgs],
        binary: process.execPath,
        env: { ...env },
      };
    }
  }
  const useLifeFallback = !isThere(bunPath) && isThere(lifePath);
  return {
    args: [
      `--config=${join(bundleDir, "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      bundleEntry,
      ...extraArgs,
    ],
    binary: useLifeFallback ? lifePath : bunPath,
    env: useLifeFallback ? { ...env, BUN_BE_BUN: "1" } : { ...env },
  };
}

/** Why speech to text can't run before he sets it up: starting it again would fail the same way. */
export const SPEECH_NEEDS_SETUP_WHY = {
  cloudChosen: "Connect OpenRouter in Life's setup to start transcribing.",
  nothingChosen:
    "Choose cloud transcription with OpenRouter in Life's setup to start transcribing.",
} as const;

/** The embedder's `llama-server` executable beside `helpers` (`llama/llama-server` on macOS, `llama/llama-server.exe` on Windows). */
export const embedderBinaryPath = (helpers: string, windows: boolean) =>
  join(helpers, "llama", windows ? "llama-server.exe" : "llama-server");

/**
 * The one table: how each child runs now, a reason it can't (a string), or nothing when the host lacks that capability.
 */
export const VOICE_LAUNCHES: Record<
  VoiceChild,
  (v: VoiceInputs) => VoiceLaunch | string | undefined
> = {
  embedder: ({ at, embedderModelPath, windows }) =>
    embedderModelPath !== undefined && embedderModelPath !== ""
      ? hostPlatformFor(windows).localVoiceLaunch(() => ({
          args: embedderArgsOf(embedderModelPath, windows),
          binary: embedderBinaryPath(at.helpers, windows),
          env: {},
        }))
      : undefined,
  identity: (v) => {
    const { at, secrets, windows } = v;
    const mode = voiceSpeechModeOf(v);
    if (!(mode && canTranscribeOf(v))) {
      return undefined;
    }
    if (!isSpeechModelAllowed(v, mode)) {
      return "speech models require owner consent";
    }
    const { speech } = hostPlatformFor(windows);
    const service = speech?.installed(mode);
    const env: Record<string, string> = {
      ...identityEnvOf(identityHomeOf(at), secrets),
      ...(mode === "recognition" && { LIFE_SPEECH_MODE: mode }),
    };
    if (
      speech &&
      !(
        service &&
        env.IDENTITY_SECRET !== undefined &&
        env.IDENTITY_SECRET !== ""
      )
    ) {
      return undefined;
    }
    return {
      args: [join(identityProjectOf(at), "app.py")],
      binary:
        service?.binary ?? join(identityHomeOf(at), "venv", "bin", "python3"),
      env: { ...env, ...service?.env },
    };
  },
  server: (v) => voiceServerLaunchOf(v.at, v.windows, [], serverEnvOf(v)),
};

/** Stable digest of a voice child's launch (binary, args, effective env including backup, origin, and keys). */
export const voiceLaunchFingerprintOf = (launch: VoiceLaunch) =>
  digest("sha256", JSON.stringify(launch), 16);
