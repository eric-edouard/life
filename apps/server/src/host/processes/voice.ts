import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";

import { isMeasuredCopy } from "../../core/clock";
import { checkCodexHome, memoryCodexHome } from "../../core/codex-login";
import { EMBEDDER_URL } from "../../core/embedder";
import { isThere } from "../../core/files";
import { digest, sha256Hex, sha256Of } from "../../core/hash";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  TEST,
} from "../../core/paths";
import {
  APP_MACHINE_DIR,
  isMac,
  isMoveSuppressedOnDisk,
  isOwnLife,
  MOVE_PARKED_FILE,
  resticBinaryPath,
} from "../../core/platform";
import { readOpenRouterKey, SECRETS, writeSecret } from "../../core/secret";
import type { RecordingChoice, VoiceTranscriber } from "../../core/settings";
import { settings } from "../../core/settings";
import {
  readOwnerOnly,
  readVoiceSecrets,
  secretOf,
  VOICE_URL,
} from "../../voice-server/voice-server-call";
import type { MacLinkAddress } from "../connector/connector-http";
import { connectorOrigin, LOCAL_PORT } from "../connector/connector-http";
import { supervisedJob } from "../health/job-status";
import { readBackupTarget } from "../platform/backup-target";
import {
  effectiveVoiceTranscriberOf,
  isCloudVoiceAuthorized,
} from "../platform/computer";
import type { SpeechMode } from "../platform/computer-facts";
import { speechModeOf } from "../platform/computer-facts";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { nonHostRole } from "../platform/host-role";
import {
  IDENTITY_URL,
  identityEnvOf,
  recordStarting,
} from "../platform/speech-install";
import {
  isEmbedderModelDisabled,
  readVerifiedEmbedderModelPath,
} from "./embedder-model";
import {
  hasInstalledSpeechModels,
  installSpeechOnMac,
} from "./speech-install-mac";

const { isLoaded, keepRunning, logOf, plistOf, stopRunning } =
  hostPlatform.launchd;

// Voice: the pendant pipeline's processes on this Mac (its server, speaker recognition, the embedder),
// each a launchd job Life's helper installs (`voiceStart`), so a Life crash or quit never stops them: the server
// holds the only copy of the pendant's audio. An update from the phone stops them until Life next starts. Each job runs `life voice run <child>`, which becomes the child (`execve`)
// with its environment worked out here: the one table of what each runs. On Windows the supervisor keeps the server,
// speaker recognition and the embedder (`voice run embedder`, bundled `llama-server.exe`) instead of launchd. Where the cloud transcribes (MAI via OpenRouter on Azure
// ZDR, only when explicitly chosen) and this computer can't, recognition runs alone (`speechModeOf`).

export const VOICE_CHILDREN = ["server", "identity", "embedder"] as const;
export type VoiceChild = (typeof VOICE_CHILDREN)[number];
/** The secrets voice mints when missing: the connector's loopback token, Life's own token, speaker recognition's, and the loopback paired-phone check token. */
const MINTED = [
  "voiceProxyToken",
  "lifeToken",
  "identitySecret",
  "pairedPhoneCheckToken",
];
/** What a child is given of the environment it is started in; the rest is its own (`CLI.environment`). */
const PASSED = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "SystemRoot",
  "WINDIR",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "COMSPEC",
  "PATHEXT",
];

/** Where voice's files are: its programs in Life.app (beside the helper), its data and logs on the Mac. */
export interface VoicePaths {
  helpers: string;
  resources: string;
  serverEnv: string;
  support: string;
}

/**
 * The paths of the Life.app this helper runs from (`Contents/Helpers/life`): on Windows, `life.exe` in the app's folder,
 * its resources beside it (`core/paths.ts`'s `LIFE_CODE_DIR`), not the Mac's `../Resources`.
 */
export function voicePathsHere(): VoicePaths {
  const helpers = dirname(process.execPath);
  const support = join(APP_MACHINE_DIR, "voice");
  return {
    helpers,
    resources: hostPlatform.resources(helpers),
    serverEnv: join(support, "server.env"),
    support,
  };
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
  /** The owner's own server keys voice doesn't manage (APNs, Resend…): `server.env`. */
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
 * recognition's, retired ElevenLabs, `OPENROUTER_API_KEY`, `LIFE_CLOUD_SPEECH_SCOPE` and the wake clip grant are stripped from
 * `server.env` so no env file override can smuggle credentials, widen scope, or re-enable retired providers.
 */
const isStrippedServerEnv = (k: string): boolean =>
  ["DEVICE_TOKEN_HASH", "LIFE_TOKEN_HASH", "VOICE_PROXY_TOKEN_HASH"].includes(
    k.toUpperCase()
  ) ||
  k.startsWith("RESTIC_") ||
  k.startsWith("IDENTITY_") ||
  k.startsWith("ELEVENLABS_") ||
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
const identityProjectOf = (at: VoicePaths) => join(at.resources, "identity");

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
    if (speech && !(service && env.IDENTITY_SECRET)) {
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

/** What every launch is worked out from, read now: the secrets as stored, `server.env` (owner-only), his settings. */
export async function readVoiceInputs(
  at: VoicePaths,
  secrets = readVoiceSecrets(),
  /** The build, worked out from the helper's binary: the status poll skips it. */
  build = readVoiceBuild,
  /** Life's backup target: the status poll passes none, so a poll never runs its password command. */
  readBackup = readBackupTarget
): Promise<VoiceInputs> {
  // The same refusal as the secrets': a server.env others can read stops the run.
  const extra = parseEnv(readOwnerOnly(at.serverEnv) ?? "");
  const origin = connectorOrigin();
  const backups = isOn("backup");
  const capable = hostPlatform.isCapableHere();
  const current = settings();
  const embedderModelPath =
    hostPlatform.runsEmbedder &&
    !isEmbedderModelDisabled(
      undefined,
      undefined,
      current.search?.semanticModel
    )
      ? await readVerifiedEmbedderModelPath({ resourcesDir: at.resources })
      : undefined;
  return {
    at,
    backup: backups ? await readBackup() : undefined,
    backups,
    build: await build(),
    capable,
    embedderModelPath,
    extra,
    openRouterKey: readOpenRouterKey(),
    heyLifeTranscriber: current.voice?.heyLifeTranscriber,
    publicUrl: origin ? `${origin}/voice` : VOICE_URL,
    recognizes: hostPlatform.canRecognizeHere(),
    recordingChoice: current.voice?.recordingChoice,
    secrets,
    speakers: current.voice?.speakers !== false,
    speechModelsConsent: current.voice?.speechModelsConsent,
    transcriber: current.voice?.transcriber,
    windows: hostPlatform.windows,
  };
}

/**
 * The secrets with what they lack minted (32 random bytes, base64url), written back only when something was: any
 * already there is kept except the retired device token, and so is every
 * key voice doesn't own. Life's only write of the file (`SECRETS.voiceSecrets`).
 */
export function mintVoiceSecrets() {
  const stored = readVoiceSecrets();
  const missing = MINTED.filter((k) => secretOf(stored, k) === undefined);
  if (missing.length === 0 && !("deviceToken" in stored)) {
    return stored;
  }
  delete stored.deviceToken;
  const secrets = {
    ...stored,
    ...Object.fromEntries(
      missing.map((k) => [k, randomBytes(32).toString("base64url")])
    ),
  };
  writeSecret("voiceSecrets", JSON.stringify(secrets));
  return secrets;
}

/** Installed helper entry: prepare before dispatch, while a mint failure is logged and leaves only voice unavailable. */
export function prepareVoiceSecrets(
  prepare = mintVoiceSecrets,
  installed = IS_COMPILED_HELPER && isOwnLife()
): void {
  if (installed) {
    try {
      prepare();
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "voice.secrets" });
    }
  }
}

/**
 * Which Life.app build this is: the start of the helper's own digest, the one thing every new build changes (its
 * Info.plist's version does not), so a new build rewrites every job and voice runs the new app's programs.
 */
export const readVoiceBuild = async () =>
  (await sha256Of(process.execPath)).slice(0, 12);

/** Only a direct phone pairing includes the independent activity enrollment proof. */
export const pairLinkOf = (
  origin: string,
  code: string,
  macLink?: MacLinkAddress,
  phoneProof?: string,
  activityProof?: string
) =>
  `life://pair?${new URLSearchParams({
    code,
    life: origin,
    ...(phoneProof && { phoneProof }),
    ...(!macLink && activityProof !== undefined && { activityProof }),
    ...macLink,
  })}`;

/** Stable digest of a voice child's launch (binary, args, effective env including backup, origin, and keys). */
export const voiceLaunchFingerprintOf = (launch: VoiceLaunch) =>
  digest("sha256", JSON.stringify(launch), 16);

/**
 * Effective launch fingerprint of a voice child (the server's `serverEnvOf` — backup repo/password/binary, origin,
 * secrets, server.env; the speech service's mode and model) so the Windows supervisor restarts it whenever they change.
 */
export async function readVoiceFingerprint(
  child: VoiceChild,
  at = voicePathsHere(),
  readInputs: () => Promise<VoiceInputs> = () =>
    readVoiceInputs(at, readVoiceSecrets(), () => Promise.resolve(""))
): Promise<string | undefined> {
  try {
    const inputs = await readInputs();
    const launch = VOICE_LAUNCHES[child](inputs);
    return typeof launch === "object"
      ? voiceLaunchFingerprintOf(launch)
      : undefined;
  } catch {
    return undefined;
  }
}

const jobOf = (child: VoiceChild) => `voice-${child}`;

/**
 * What launchd runs for `child`: this helper with Life's paths (no secret), its build and the digest of its launch, so
 * the plist changes when, and only when, a new build or what the child would run with does.
 */
export const jobArgsOf = (
  child: VoiceChild,
  launch: VoiceLaunch,
  build: string
) => [
  "/usr/bin/env",
  `LIFE_CODE_DIR=${LIFE_CODE_DIR}`,
  `LIFE_OWNER_DATA_DIR=${OWNER_DATA_DIR}`,
  `LIFE_STATE_DIR=${LIFE_STATE_DIR}`,
  process.execPath,
  "voice",
  "run",
  child,
  `--build=${build}`,
  `--launch=${voiceLaunchFingerprintOf(launch)}`,
];

interface VoiceStartOptions {
  keep: typeof keepRunning;
  loaded: typeof isLoaded;
  retryFailedSpeech?: (
    inputs: VoiceInputs,
    reload: () => Promise<void>
  ) => Promise<boolean>;
  stop: typeof stopRunning;
}

/**
 * Each child's launchd job written as it should run now: (re)started when changed, missing or explicitly retried, stopped when it is
 * not wanted or can't run. Returns what each is: `running`, `restarted`, `off` or why it can't run. On Windows nothing
 * is written or removed: the host keeps `voice run server` and a child that can run is `running`.
 */
async function prepareVoiceStart(
  at = voicePathsHere(),
  options: Partial<VoiceStartOptions> = {}
): Promise<Partial<Record<VoiceChild, string>>> {
  const o = {
    keep: keepRunning,
    loaded: isLoaded,
    stop: stopRunning,
    ...options,
  };
  await removeRetiredVoiceJob(o.stop);
  if (
    existsSync(MOVE_PARKED_FILE) ||
    isMoveSuppressedOnDisk() ||
    nonHostRole() !== undefined
  ) {
    const states: Partial<Record<VoiceChild, string>> = {};
    for (const child of VOICE_CHILDREN) {
      await hostPlatform.stopVoice(jobOf(child), o.stop);
      states[child] = "parked";
    }
    return states;
  }
  return await startVoiceChildren(
    await readVoiceInputs(at, mintVoiceSecrets()),
    o
  );
}

/** Every child from what `readVoiceInputs` read: `inputs.windows` is the system, and the one place it is decided. */
export async function startVoiceChildren(
  inputs: VoiceInputs,
  o: VoiceStartOptions
): Promise<Partial<Record<VoiceChild, string>>> {
  mkdirSync(join(inputs.at.support, "audio"), { recursive: true });
  const states: Partial<Record<VoiceChild, string>> = {};
  const platform = hostPlatformFor(inputs.windows);
  for (const child of VOICE_CHILDREN) {
    const job = jobOf(child);
    const launch = VOICE_LAUNCHES[child](inputs);
    if (typeof launch !== "object") {
      await platform.stopVoice(job, o.stop);
      states[child] = launch ?? "off";
      continue;
    }
    const args = jobArgsOf(child, launch, inputs.build);
    const dir = inputs.at.support;
    if (
      child === "identity" &&
      platform.keepsVoice === "launchd" &&
      (await o.retryFailedSpeech?.(inputs, () => o.keep(job, dir, args))) ===
        true
    ) {
      states[child] = "restarted";
      continue;
    }
    states[child] = await platform.startVoice(job, dir, args, o);
  }
  return states;
}

/** Whether any of voice's launchd jobs is written. */
export const hasVoiceJobs = () =>
  VOICE_CHILDREN.some((c) => existsSync(plistOf(jobOf(c), "", []).path));

/**
 * An upgrade's one step for the Mac helper retired on 22 December 2026 (`voice-quiet`): its launchd job stopped and
 * removed, then the files only it wrote. The folder stays: voice's secrets and its ChatGPT sign-in are in it. What
 * fails is logged and tried again at the next start, never in voice's way.
 */
export async function removeRetiredVoiceJob(
  stop = stopRunning,
  folder = dirname(SECRETS.voiceSecrets)
) {
  try {
    if (existsSync(plistOf("voice-quiet", "", []).path)) {
      await stop("voice-quiet");
    }
    for (const name of ["outbox.json", "codex-runtime", "claude-usage.json"]) {
      rmSync(join(folder, name), { force: true, recursive: true });
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "voice.retired-job" });
  }
}

/** Drop the server's launch grant without stopping the local speech services. */
export const stopVoiceServer = (): Promise<void> =>
  stopRunning(jobOf("server"));

/** Every child's job stopped and removed (nothing on Windows, where no job exists). */
export async function voiceStop(stop = stopRunning) {
  await removeRetiredVoiceJob(stop);
  for (const child of VOICE_CHILDREN) {
    await stop(jobOf(child));
  }
}

/** What a child is given of this process's environment (`PASSED`), with `own` over it. */
export const passedWith = (own: Record<string, string>) => ({
  ...Object.fromEntries(
    PASSED.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))
  ),
  ...own,
});

/**
 * Becomes `child` (launchd's job runs this): its launch worked out now, speaker recognition installed first (both
 * steps no-ops once done, offline too), then this process replaced by it, never its parent. Returns only when it
 * can't run.
 */
export async function voiceRun(
  child: VoiceChild,
  at = voicePathsHere(),
  readInputs: () => Promise<VoiceInputs> = () => readVoiceInputs(at)
) {
  if (
    existsSync(MOVE_PARKED_FILE) ||
    isMoveSuppressedOnDisk() ||
    nonHostRole() !== undefined
  ) {
    return { reason: "Life is parked for a move", state: "refused" as const };
  }
  const inputs = await readInputs();
  const launch = VOICE_LAUNCHES[child](inputs);
  if (typeof launch !== "object") {
    return { reason: launch ?? "off", state: "refused" as const };
  }
  if (child === "embedder" && !existsSync(launch.binary)) {
    return {
      reason: "embedder binary not installed",
      state: "refused" as const,
    };
  }
  const env = passedWith(launch.env);
  if (child === "server") {
    // Windows supervises `voice run server` directly without `voiceStart()`, so ensure the archive and audio folders exist.
    mkdirSync(join(inputs.at.support, "audio"), { recursive: true });
  }
  if (child === "identity") {
    if (!hostPlatformFor(inputs.windows).speech) {
      const mode = voiceSpeechModeOf(inputs);
      if (!mode || !isSpeechModelAllowed(inputs, mode)) {
        return {
          reason: "speech models require owner consent",
          state: "refused" as const,
        };
      }
      await installSpeechOnMac({
        env,
        home: identityHomeOf(at),
        isFull: mode === "full",
        project: identityProjectOf(at),
        python: launch.binary,
        uv: join(at.helpers, "uv"),
      });
    }
    recordStarting(identityHomeOf(at));
  }
  return {
    code: await hostPlatform.runChild(launch.binary, launch.args, env),
    state: "exited" as const,
  };
}

function hasVoiceCodexLogin() {
  try {
    const home = memoryCodexHome;
    if (isMac) checkCodexHome(home);
    return existsSync(join(home, "auth.json"));
  } catch {
    // Match the helper's refusal without hiding unrelated voice diagnostics.
    return false;
  }
}

/** Each child's launchd state (none when not loaded) and why it isn't meant to run (none when it is). */
export interface VoiceChildStatus {
  state: string | null;
  why: string | null;
}

/**
 * The status row's one line: what keeps voice from running (a missing key), else running with the wanted children
 * that aren't, else not answering.
 */
export function voiceLineOf(
  children: Record<VoiceChild, VoiceChildStatus>,
  answering: boolean
) {
  const all = Object.entries(children);
  const why = all.find(([, c]) => c.why && c.why !== "off")?.[1].why;
  if (why) {
    return why;
  }
  const down = all
    .filter(([, c]) => !c.why && c.state !== "running")
    .map(([name]) => name);
  if (!answering) {
    return "Not answering";
  }
  return down.length > 0
    ? `Running; not running: ${down.join(", ")}`
    : "Running";
}

const HEALTH_ATTEMPTS = 2;
const HEALTH_RETRY_MS = 250;
const HEALTH_TIMEOUT_MS = 3000;

/**
 * Probes `${url}/health`, retrying once after 250 ms (3 s timeout per try, ~6.25 s worst case when hung) so a single
 * slow answer under Mac load never flashes "Not answering"; a closed loopback port still fails fast (~250 ms).
 */
export async function isVoiceAnswering(
  url = VOICE_URL,
  {
    fetchHealth = (target: string, init: RequestInit) => fetch(target, init),
    sleep = (ms: number) => Bun.sleep(ms),
  } = {}
) {
  for (let attempt = 0; attempt < HEALTH_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await sleep(HEALTH_RETRY_MS);
    }
    const ok = await fetchHealth(`${url}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    }).then(
      (r) => r.ok,
      () => false
    );
    if (ok) {
      return true;
    }
  }
  return false;
}

/**
 * What Life.app's Settings shows of voice, all decided here: its line (each child's why from `VOICE_LAUNCHES`, its
 * launchd state), whether the server answers `/health` on loopback, the switches as they apply, what is set up, and
 * each job's log. Never a secret, never the build (a binary's hash on a 5-second poll). What stops it being read (a
 * secrets file or server.env others can read) is its line alone.
 */
export async function voiceStatus(at = voicePathsHere(), isOwn = isOwnLife()) {
  let inputs: VoiceInputs;
  try {
    inputs = await readVoiceInputs(
      at,
      readVoiceSecrets(),
      () => Promise.resolve(""),
      async () => undefined
    );
  } catch (error) {
    return { line: (error as Error).message };
  }
  const [children, answering] = await Promise.all([
    Promise.all(
      VOICE_CHILDREN.map(async (c) => {
        const launch = VOICE_LAUNCHES[c](inputs);
        const why = typeof launch === "object" ? null : (launch ?? "off");
        const state = isOwn
          ? await hostPlatform.launchd.readJobState(jobOf(c))
          : undefined;
        return [c, { state: state ?? null, why }] as const;
      })
    ).then(
      (entries) =>
        Object.fromEntries(entries) as Record<VoiceChild, VoiceChildStatus>
    ),
    isOwn ? isVoiceAnswering() : Promise.resolve(false),
  ]);
  return {
    answering,
    /** Whether Life's own backup is set: voice's backups go there. */
    backupSet: isOn("backup"),
    backups: inputs.backups,
    chatgpt: hasVoiceCodexLogin(),
    line: voiceLineOf(children, answering),
    logs: Object.fromEntries(VOICE_CHILDREN.map((c) => [c, logOf(jobOf(c))])),
    openRouterKey: inputs.openRouterKey !== undefined,
    speakers: voiceSpeechModeOf(inputs) !== undefined && inputs.speakers,
    ...(canTranscribeOf(inputs)
      ? {}
      : {
          speechNeedsSetup:
            inputs.transcriber === "mai"
              ? SPEECH_NEEDS_SETUP_WHY.cloudChosen
              : SPEECH_NEEDS_SETUP_WHY.nothingChosen,
        }),
  };
}

const voiceStartJob = supervisedJob({
  every: 60_000,
  name: "voice.start",
  run: prepareVoiceStart,
});
// A supervised job skips overlapping runs. A retry must get its own turn, even after another start passed identity.
const inVoiceStartTurn = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "voice-start.lock")
);
export async function voiceStart(
  ...args: Parameters<typeof prepareVoiceStart>
) {
  return await inVoiceStartTurn(
    async () => (await voiceStartJob.perform(...args)) ?? {},
    AbortSignal.timeout(voiceStartJob.timeout)
  );
}
