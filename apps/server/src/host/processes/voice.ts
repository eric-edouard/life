import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";

import { isMeasuredCopy } from "../../core/clock";
import { EMBEDDER_URL } from "../../core/embedder";
import { isThere } from "../../core/files";
import { digest, sha256Hex, sha256Of } from "../../core/hash";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  TEST,
} from "../../core/paths";
import { UV_MANAGED_PYTHON_ENV } from "../../core/pinned";
import {
  APP_MACHINE_DIR,
  isMac,
  isOwnLife,
  MACHINE_DIR,
  resticBinaryPath,
} from "../../core/platform";
import { exec, execOk } from "../../core/proc";
import { readOpenRouterKey, SECRETS, writeSecret } from "../../core/secret";
import type { PhoneDictation, VoiceTranscriber } from "../../core/settings";
import { settings } from "../../core/settings";
import { CODEX_COMPONENT_ROOT } from "../../models/runtime-auth";
import {
  readOwnerOnly,
  readVoiceSecrets,
  secretOf,
  VOICE_URL,
} from "../../sources/voice-server/voice-server-call";
import { readBackupTarget } from "../backups/backup";
import { checkCodexHome, linkedCodexHome } from "../codex-home";
import type { MacLinkAddress } from "../connector/connector-http";
import { connectorOrigin } from "../connector/connector-http";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import {
  effectiveVoiceTranscriberOf,
  isCloudVoiceAuthorized,
} from "../setup/computer";
import { supervisedJob } from "../watcher/job-status";
import {
  isEmbedderModelDisabled,
  readVerifiedEmbedderModelPath,
} from "./embedder-model";

const { isLoaded, keepRunning, logOf, plistOf, stopRunning } =
  hostPlatform.launchd;

// Voice: the pendant pipeline's processes on this Mac (its server, the Mac helper, speaker recognition, the embedder),
// each a launchd job Life's helper installs (`voiceStart`), so a Life crash, quit or update never stops them: the server
// holds the only copy of the pendant's audio. Each job runs `life voice run <child>`, which becomes the child (`execve`)
// with its environment worked out here: the one table of what each runs. On Windows voice is the server alone
// (cloud-only MAI via OpenRouter on Azure ZDR when explicitly chosen; no Mac helper, speaker recognition or embedder),
// kept by the host rather than launchd.

/** Local speech and speaker recognition share one loopback service. */
const IDENTITY_PORT = 47_614;
export const VOICE_CHILDREN = [
  "server",
  "quiet",
  "identity",
  "embedder",
] as const;
export type VoiceChild = (typeof VOICE_CHILDREN)[number];
/** The secrets voice mints when missing: the phone's token, Life's own token, the helper's, and speaker recognition's. */
const MINTED = ["deviceToken", "lifeToken", "macToken", "identitySecret"];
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
  codexRoot?: string;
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
    codexRoot: CODEX_COMPONENT_ROOT,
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
  /** Explicit stored `phone.dictation` choice (`apple`, `host`, or `remote`). */
  phoneDictation?: PhoneDictation;
  /** The address the phone reaches the server at: Life's origin and `/voice`, else this Mac alone. */
  publicUrl: string;
  secrets: Record<string, unknown>;
  speakers: boolean;
  /** Explicit stored `voice.transcriber` choice (`local`, `hybrid`, or `mai`), undefined when unset or legacy. */
  transcriber?: VoiceTranscriber;
  /** Whether this is the Windows host, where voice is the server alone (no Mac helper, no speaker recognition, no embedder). */
  windows: boolean;
}

/** A child's program, arguments and environment (its own; `PASSED` is added at the run). */
export interface VoiceLaunch {
  args: string[];
  binary: string;
  env: Record<string, string>;
  /** What else it reads only at its start (the Mac helper's Claude token), as a digest: in its plist's `--launch`, never in its run. */
  readsAtStart?: string;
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
 * recognition's, retired ElevenLabs, `OPENROUTER_API_KEY`, `LIFE_CLOUD_SPEECH_SCOPE` and both grants are stripped from
 * `server.env` so no env file override can smuggle credentials, widen scope, or re-enable retired providers.
 */
const isStrippedServerEnv = (k: string): boolean =>
  k.startsWith("RESTIC_") ||
  k.startsWith("IDENTITY_") ||
  k.startsWith("ELEVENLABS_") ||
  k === "OPENROUTER_API_KEY" ||
  k === "LIFE_CLOUD_SPEECH_SCOPE" ||
  k === "LIFE_REMOTE_DICTATION_GRANTED" ||
  k === "LIFE_WAKE_CLIP_GRANTED";

export function serverEnvOf(v: VoiceInputs): Record<string, string> {
  const s = (key: string) => secretOf(v.secrets, key);
  const hash = (key: string) => {
    const t = s(key);
    return t === undefined ? undefined : sha256Hex(t);
  };
  const effective = effectiveVoiceTranscriberOf(v.transcriber, v.capable);
  const cloudScope = effective === "local" ? undefined : effective;
  const hasOpenRouterKey =
    v.openRouterKey !== undefined && v.openRouterKey !== "";
  const isRemoteDictation = v.phoneDictation === "remote" && hasOpenRouterKey;
  const remoteDictationEnv = "LIFE_REMOTE_DICTATION_GRANTED";
  // Privacy: on his `voice.heyLifeTranscriber` `mai`, a marked job's wake clip alone goes to MAI (OpenRouter, Azure ZDR).
  // Set it to local to stop.
  const isWakeClipMai = v.heyLifeTranscriber === "mai" && hasOpenRouterKey;
  const own = defined({
    BUILD_SHA: v.build,
    DEVICE_TOKEN_HASH: hash("deviceToken"),
    IDENTITY_RECOGNITION: v.capable && !v.speakers ? "off" : undefined,
    IDENTITY_SECRET: v.capable ? s("identitySecret") : undefined,
    IDENTITY_URL: v.capable ? `http://127.0.0.1:${IDENTITY_PORT}` : undefined,
    LIFE_CLOUD_SPEECH_SCOPE:
      cloudScope !== undefined && hasOpenRouterKey ? cloudScope : undefined,
    [remoteDictationEnv]: isRemoteDictation ? "1" : undefined,
    LIFE_WAKE_CLIP_GRANTED: isWakeClipMai ? "1" : undefined,
    LIFE_TOKEN_HASH: hash("lifeToken"),
    LISTEN_HOST: "127.0.0.1",
    MAC_TOKEN_HASH: hash("macToken"),
    OPENROUTER_API_KEY:
      cloudScope !== undefined || isRemoteDictation || isWakeClipMai
        ? v.openRouterKey
        : undefined,
    PORT: new URL(VOICE_URL).port,
    PUBLIC_BASE_URL: v.publicUrl,
    RESTIC_BINARY: v.backup
      ? resticBinaryPath(
          v.at.helpers,
          hostPlatformFor(v.windows).resticPlatform
        )
      : undefined,
    RESTIC_PASSWORD: v.backup?.password,
    RESTIC_REPOSITORY: v.backup?.repository,
  });
  const extra = Object.fromEntries(
    Object.entries(v.extra).filter(([k]) => !isStrippedServerEnv(k))
  );
  extra.LIFE_STATE_DIR = isMeasuredCopy() || TEST ? "" : LIFE_STATE_DIR;
  return { ...defined(extra), ...recordingsEnvOf(v.at.support), ...own };
}

/**
 * Speaker recognition's environment, for its install (`uv sync`, `app.py download`) and its run: the venv, uv's own
 * Python and the model all under `home`, never a Python of the system's that an upgrade could remove; the service on
 * loopback with the secret the server sends.
 */
export const identityEnvOf = (
  home: string,
  secrets: Record<string, unknown>
): Record<string, string> =>
  defined({
    HOST: "127.0.0.1",
    IDENTITY_SECRET: secretOf(secrets, "identitySecret"),
    MODEL_DIR: join(home, "model"),
    PORT: String(IDENTITY_PORT),
    UV_PROJECT_ENVIRONMENT: join(home, "venv"),
    UV_PYTHON_INSTALL_DIR: join(home, "python"),
    ...UV_MANAGED_PYTHON_ENV,
  });

/**
 * The embedder's arguments: `model` (a GGUF) served for embeddings only, on loopback at `EMBEDDER_URL`. Four slots of
 * 2048 tokens, the model's longest input (`core/embedder.ts`'s `EMBEDDED_BYTES`), on the GPU.
 */
export const embedderArgsOf = (model: string) => [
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
  "--n-gpu-layers",
  "999",
];

const identityHomeOf = (at: VoicePaths) => join(at.support, "identity");
const identityProjectOf = (at: VoicePaths) => join(at.resources, "identity");

/** An existing archive needs its reader even when this computer cannot transcribe.
 * Only serverEnvOf grants cloud access, independently of the launch decision. */
export const canRunVoiceServerOf = (
  v: Pick<
    VoiceInputs,
    "at" | "capable" | "openRouterKey" | "phoneDictation" | "transcriber"
  >
): boolean =>
  v.capable ||
  (isCloudVoiceAuthorized(v.transcriber, v.capable) &&
    v.openRouterKey !== undefined &&
    v.openRouterKey !== "") ||
  (v.phoneDictation === "remote" &&
    v.openRouterKey !== undefined &&
    v.openRouterKey !== "") ||
  isThere(recordingsEnvOf(v.at.support).DATABASE_PATH);

/**
 * Separate-process launch specification for the bundled voice server (`Resources/voice-server/index.js` on macOS,
 * `resources/voice-server/index.js` on Windows): runs via the shared compiled `life` executable under `BUN_BE_BUN=1`
 * with isolated `--config=<bundle>/bunfig.toml --no-env-file --no-install` flags so hostile `.env`/`bunfig.toml` files
 * in `cwd` are never loaded and neither platform ships a duplicate ~160 MiB Bun runtime.
 */
export function voiceServerLaunchOf(
  at: VoicePaths,
  windows: boolean,
  extraArgs: string[],
  env: Record<string, string>
): VoiceLaunch {
  const bundleDir = join(at.resources, "voice-server");
  return {
    args: [
      `--config=${join(bundleDir, "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      join(bundleDir, "index.js"),
      ...extraArgs,
    ],
    binary: join(at.helpers, hostPlatformFor(windows).lifeExecutable),
    env: { ...env, BUN_BE_BUN: "1" },
  };
}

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
          args: embedderArgsOf(embedderModelPath),
          binary: join(at.helpers, "llama", "llama-server"),
          env: {},
        }))
      : undefined,
  identity: ({ at, capable, secrets, windows }) => {
    if (!capable) {
      return undefined;
    }
    const service = hostPlatformFor(windows).speech?.installed();
    const env = identityEnvOf(identityHomeOf(at), secrets);
    if (windows && !(service && env.IDENTITY_SECRET)) {
      return undefined;
    }
    return {
      args: [join(identityProjectOf(at), "app.py")],
      binary:
        service?.binary ?? join(identityHomeOf(at), "venv", "bin", "python3"),
      env: { ...env, ...service?.env },
    };
  },
  quiet: ({ at, secrets, windows }) =>
    hostPlatformFor(windows).localVoiceLaunch(() => ({
      args: [],
      binary: join(at.helpers, "voice-quiet"),
      env: defined({
        VOICE_CODEX_ROOT: at.codexRoot || undefined,
        VOICE_URL,
      }),
      readsAtStart: digest(
        "sha256",
        secretOf(secrets, "claudeToken") ?? "",
        16
      ),
    })),
  server: (v) => {
    if (canRunVoiceServerOf(v)) {
      return voiceServerLaunchOf(v.at, v.windows, [], serverEnvOf(v));
    }
    return v.transcriber === "mai"
      ? "Connect OpenRouter in Life's setup to start transcribing."
      : "Choose cloud transcription with OpenRouter in Life's setup to start transcribing.";
  },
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
    !hostPlatform.windows &&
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
    phoneDictation: current.phone?.dictation,
    publicUrl: origin ? `${origin}/voice` : VOICE_URL,
    secrets,
    speakers: capable && current.voice?.speakers !== false,
    transcriber: current.voice?.transcriber,
    windows: hostPlatform.windows,
  };
}

/**
 * The secrets with what they lack minted (32 random bytes, base64url), written back only when something was: any
 * already there is kept (a new phone token would unpair the phone), and so is every
 * key voice doesn't own (the Mac helper's Claude sign-in). With `setVoiceKey`, Life's only writes of the file (`SECRETS.voiceSecrets`).
 */
export function mintVoiceSecrets() {
  const stored = readVoiceSecrets();
  const missing = MINTED.filter((k) => secretOf(stored, k) === undefined);
  if (missing.length === 0) {
    return stored;
  }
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

/** The keys the owner gives voice: the Claude token (summaries). */
export const OWNER_KEYS = ["claudeToken"];

/** One owner key set (blank removes it), every other secret kept as stored. */
export function setVoiceKey(name: string, value: string) {
  const { [name]: _, ...rest } = readVoiceSecrets();
  const secrets = value.trim() ? { ...rest, [name]: value.trim() } : rest;
  writeSecret("voiceSecrets", JSON.stringify(secrets));
}

/**
 * Which Life.app build this is: the start of the helper's own digest, the one thing every new build changes (its
 * Info.plist's version does not), so a new build rewrites every job and voice runs the new app's programs.
 */
export const readVoiceBuild = async () =>
  (await sha256Of(process.execPath)).slice(0, 12);

/**
 * The link the phone opens (`life://pair?life=<origin>&code=<code>`), with voice's address and the phone's device
 * token (`url`, `token`) when given: one QR pairs both. Its phoneProof secret is QR-only; the displayed six characters
 * authorize ordinary apps. With the Mac link's address (`mac`, `relay`), the phone
 * reaches the Mac through it from anywhere.
 */
export const pairLinkOf = (
  origin: string,
  code: string,
  token?: string,
  macLink?: MacLinkAddress,
  phoneProof?: string
) =>
  `life://pair?${new URLSearchParams({
    code,
    life: origin,
    ...(phoneProof && { phoneProof }),
    ...(token && { token, url: `${origin}/voice` }),
    ...macLink,
  })}`;

/** The phone's device token for Life's pairing link: only from his own Life's helper, never a checkout or a second Life. */
export const pairTokenOf = (compiled = IS_COMPILED_HELPER) =>
  compiled && isOwnLife()
    ? secretOf(readVoiceSecrets(), "deviceToken")
    : undefined;

/** Stable digest of a voice child's launch (binary, args, effective env including backup, origin, and keys). */
export const voiceLaunchFingerprintOf = (launch: VoiceLaunch) =>
  digest("sha256", JSON.stringify(launch), 16);

/**
 * Effective launch fingerprint of the voice server (`serverEnvOf` — backup repo/password/binary, origin, secrets,
 * server.env) so the Windows supervisor restarts the child whenever backup or voice config changes.
 */
export async function readVoiceServerFingerprint(
  at = voicePathsHere(),
  readInputs: () => Promise<VoiceInputs> = () =>
    readVoiceInputs(at, readVoiceSecrets(), () => Promise.resolve(""))
): Promise<string | undefined> {
  try {
    const inputs = await readInputs();
    const launch = VOICE_LAUNCHES.server(inputs);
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

/**
 * Each child's launchd job written as it should run now: (re)started only when its plist changed, stopped when it is
 * not wanted or can't run. Returns what each is: `running`, `restarted`, `off` or why it can't run. On Windows nothing
 * is written or removed: the host keeps `voice run server` and a child that can run is `running`.
 */
async function prepareVoiceStart(
  at = voicePathsHere(),
  o = { keep: keepRunning, loaded: isLoaded, stop: stopRunning }
): Promise<Partial<Record<VoiceChild, string>>> {
  return startVoiceChildren(await readVoiceInputs(at, mintVoiceSecrets()), o);
}

/** Every child from what `readVoiceInputs` read: `inputs.windows` is the system, and the one place it is decided. */
export async function startVoiceChildren(
  inputs: VoiceInputs,
  o: {
    keep: typeof keepRunning;
    loaded: typeof isLoaded;
    stop: typeof stopRunning;
  }
): Promise<Partial<Record<VoiceChild, string>>> {
  mkdirSync(join(inputs.at.support, "audio"), { recursive: true });
  const states: Partial<Record<VoiceChild, string>> = {};
  for (const child of VOICE_CHILDREN) {
    const launch = VOICE_LAUNCHES[child](inputs);
    if (typeof launch !== "object") {
      await hostPlatformFor(inputs.windows).stopVoice(jobOf(child), o.stop);
      states[child] = launch ?? "off";
      continue;
    }
    states[child] = await hostPlatformFor(inputs.windows).startVoice(
      jobOf(child),
      inputs.at.support,
      jobArgsOf(child, launch, inputs.build),
      o
    );
  }
  return states;
}

/** Whether any of voice's launchd jobs is written. */
export const hasVoiceJobs = () =>
  VOICE_CHILDREN.some((c) => existsSync(plistOf(jobOf(c), "", []).path));

/** Drop the server's launch grant without stopping the local speech services. */
export const stopVoiceServer = (): Promise<void> =>
  stopRunning(jobOf("server"));

/** Every child's job stopped and removed (nothing on Windows, where no job exists). */
export async function voiceStop(stop = stopRunning) {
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
export async function voiceRun(child: VoiceChild, at = voicePathsHere()) {
  const inputs = await readVoiceInputs(at);
  const launch = VOICE_LAUNCHES[child](inputs);
  if (typeof launch !== "object") {
    return { reason: launch ?? "off", state: "refused" as const };
  }
  const env = passedWith(launch.env);
  if (child === "identity" && !inputs.windows) {
    const project = identityProjectOf(at);
    await execOk(
      [join(at.helpers, "uv"), "sync", "--frozen", "--project", project],
      { env, timeout: 3_600_000 }
    );
    await execOk([launch.binary, join(project, "app.py"), "download"], {
      env,
      timeout: 3_600_000,
    });
  }
  return {
    code: await hostPlatform.runChild(launch.binary, launch.args, env),
    state: "exited" as const,
  };
}

/** The Mac helper's own ChatGPT login (`codex login`), apart from the owner's everyday Codex. */
export const voiceCodexHome = () =>
  linkedCodexHome(MACHINE_DIR, isMac && isOwnLife()) ??
  join(dirname(SECRETS.voiceSecrets), "codex");

function hasVoiceCodexLogin() {
  try {
    const home = voiceCodexHome();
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
    claudeToken: secretOf(inputs.secrets, "claudeToken") !== undefined,
    line: voiceLineOf(children, answering),
    logs: Object.fromEntries(VOICE_CHILDREN.map((c) => [c, logOf(jobOf(c))])),
    openRouterKey: inputs.openRouterKey !== undefined,
    speakers: inputs.speakers,
  };
}

/**
 * `voice-server export|import <folder>` with only the recordings' paths, as one plain line. An import stops the server
 * first (the server refuses an install that holds recordings) and starts voice again after.
 */
export async function exportRecordings(
  verb: "export" | "import",
  folder: string,
  at = voicePathsHere()
) {
  mkdirSync(join(at.support, "audio"), { recursive: true });
  if (verb === "import") {
    await stopVoiceServer();
  }
  const launch = voiceServerLaunchOf(
    at,
    hostPlatform.windows,
    [verb, folder],
    recordingsEnvOf(at.support)
  );
  const r = await exec([launch.binary, ...launch.args], {
    env: passedWith(launch.env),
    timeout: 3_600_000,
  });
  if (verb === "import") {
    await voiceStart(at);
  }
  return recordingsLineOf(verb, r.code, r.stdout);
}

/** How `voice-server export|import` ended, from its last line (`{ ok, files }` or `{ ok: false, error }`): never raw JSON. */
export function recordingsLineOf(verb: string, code: number, stdout: string) {
  const last = stdout.trim().split("\n").at(-1) ?? "";
  const stopped = `it stopped with status ${code}`;
  let result: { error?: string; files?: number; ok?: boolean };
  try {
    result = JSON.parse(last);
  } catch {
    result = { error: last || stopped };
  }
  const done = verb === "export" ? "Exported" : "Imported";
  return result.ok && code === 0
    ? { line: `${done} ${result.files ?? 0} files.`, ok: true }
    : { line: `The ${verb} failed: ${result.error ?? stopped}`, ok: false };
}

const voiceStartJob = supervisedJob({
  every: 60_000,
  name: "voice.start",
  run: prepareVoiceStart,
});
export async function voiceStart(
  ...args: Parameters<typeof prepareVoiceStart>
) {
  return (await voiceStartJob.perform(...args)) ?? {};
}
