import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";

import { checkCodexHome, memoryCodexHome } from "../../core/codex-login";
import { sha256Of } from "../../core/hash";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "../../core/paths";
import {
  APP_MACHINE_DIR,
  isMac,
  isMoveSuppressedOnDisk,
  isOwnLife,
  MOVE_PARKED_FILE,
} from "../../core/platform";
import { readOpenRouterKey, SECRETS, writeSecret } from "../../core/secret";
import { settings } from "../../core/settings";
import {
  readOwnerOnly,
  readVoiceSecrets,
  secretOf,
  VOICE_URL,
} from "../../voice-server/voice-server-call";
import type { MacLinkAddress } from "../connector/connector-http";
import { connectorOrigin } from "../connector/connector-http";
import { supervisedJob } from "../health/job-status";
import { readBackupTarget } from "../platform/backup-target";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import type { HostPlatform } from "../platform/host-platform-contract";
import { nonHostRole } from "../platform/host-role";
import { recordStarting } from "../platform/speech-install";
import {
  isEmbedderModelDisabled,
  readVerifiedEmbedderModelPath,
} from "./embedder-model";
import { installSpeechOnMac } from "./speech-install-mac";
import type {
  VoiceChild,
  VoiceInputs,
  VoiceLaunch,
  VoicePaths,
} from "./voice-launch";
import {
  canTranscribeOf,
  identityHomeOf,
  identityProjectOf,
  isSpeechModelAllowed,
  SPEECH_NEEDS_SETUP_WHY,
  VOICE_CHILDREN,
  VOICE_LAUNCHES,
  voiceLaunchFingerprintOf,
  voiceSpeechModeOf,
} from "./voice-launch";

export type { VoiceInputs, VoicePaths } from "./voice-launch";
export {
  canRunVoiceServerOf,
  canTranscribeOf,
  embedderArgsOf,
  embedderBinaryPath,
  identityHomeOf,
  isSpeechModelAllowed,
  recordingsEnvOf,
  serverEnvOf,
  SPEECH_NEEDS_SETUP_WHY,
  VOICE_CHILDREN,
  VOICE_LAUNCHES,
  voiceServerLaunchOf,
  voiceSpeechModeOf,
} from "./voice-launch";

const { isLoaded, keepRunning, plistOf, stopRunning } = hostPlatform.launchd;

// Voice: the pendant pipeline's processes on this Mac (its server, speaker recognition, the embedder),
// each a launchd job Life's helper installs (`voiceStart`), so a Life crash or quit never stops them: the server
// holds the only copy of the pendant's audio. An update from the phone stops them until Life next starts. Each job runs `life voice run <child>`, which becomes the child (`execve`)
// with its environment worked out here: the one table of what each runs. On Windows the supervisor keeps the server,
// speaker recognition and the embedder (`voice run embedder`, bundled `llama-server.exe`) instead of launchd. Where the cloud transcribes (MAI via OpenRouter on Azure
// ZDR, only when explicitly chosen) and this computer can't, recognition runs alone (`speechModeOf`).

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
    publicUrl:
      origin !== undefined && origin !== "" ? `${origin}/voice` : VOICE_URL,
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
    ...(phoneProof !== undefined && phoneProof !== "" && { phoneProof }),
    ...(!macLink && activityProof !== undefined && { activityProof }),
    ...macLink,
  })}`;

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
    PASSED.flatMap((k) => {
      const value = process.env[k];
      return value !== undefined && value !== "" ? [[k, value]] : [];
    })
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
    // Runtime stays strictly offline after install so speech inference never contacts Hugging Face.
    Object.assign(env, {
      HF_DATASETS_OFFLINE: "1",
      HF_HUB_OFFLINE: "1",
      TRANSFORMERS_OFFLINE: "1",
    });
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
  answering: boolean,
  keepsVoice: HostPlatform["keepsVoice"] = "launchd"
) {
  const all = Object.entries(children);
  const why = all.find(
    ([, c]) => c.why !== null && c.why !== "" && c.why !== "off"
  )?.[1].why;
  if (why !== undefined && why !== null && why !== "") {
    return why;
  }
  if (!answering) {
    return "Not answering";
  }
  if (keepsVoice === "supervisor") {
    return "Running";
  }
  const down = all
    .filter(
      ([, c]) => (c.why === null || c.why === "") && c.state !== "running"
    )
    .map(([name]) => name);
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
export async function voiceStatus(
  at = voicePathsHere(),
  isOwn = isOwnLife(),
  platform: HostPlatform = hostPlatform
) {
  let inputs: VoiceInputs;
  try {
    inputs = await readVoiceInputs(
      at,
      readVoiceSecrets(),
      () => Promise.resolve(""),
      () => Promise.resolve(undefined)
    );
  } catch (error) {
    return { line: errorOf(error).error };
  }
  const readChildStatus = async (c: VoiceChild): Promise<VoiceChildStatus> => {
    const launch = VOICE_LAUNCHES[c](inputs);
    const why = typeof launch === "object" ? null : (launch ?? "off");
    const state =
      isOwn && platform.keepsVoice === "launchd"
        ? await platform.launchd.readJobState(jobOf(c))
        : undefined;
    return { state: state ?? null, why };
  };
  const [embedder, identity, server, answering] = await Promise.all([
    readChildStatus("embedder"),
    readChildStatus("identity"),
    readChildStatus("server"),
    isOwn ? isVoiceAnswering() : Promise.resolve(false),
  ]);
  const children: Record<VoiceChild, VoiceChildStatus> = {
    embedder,
    identity,
    server,
  };
  return {
    answering,
    /** Whether Life's own backup is set: voice's backups go there. */
    backupSet: isOn("backup"),
    backups: inputs.backups,
    chatgpt: hasVoiceCodexLogin(),
    line: voiceLineOf(children, answering, platform.keepsVoice),
    logs: Object.fromEntries(
      VOICE_CHILDREN.map((c) => [c, platform.launchd.logOf(jobOf(c))])
    ),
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
