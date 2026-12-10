import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { Command } from "commander";
import { EMBEDDER_URL } from "../../core/embedder";
import { digest, sha256Hex, sha256Of } from "../../core/hash";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { isOn } from "../../core/outputs";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "../../core/paths";
import {
  APP_MACHINE_DIR,
  CODEX,
  isOwnLife,
  resticBinaryPath,
  WINDOWS,
} from "../../core/platform";
import { exec, execOk } from "../../core/proc";
import { SECRETS, writeSecret } from "../../core/secret";
import { settings } from "../../core/settings";
import {
  readOwnerOnly,
  readVoiceSecrets,
  secretOf,
  VOICE_URL,
} from "../../sources/voice-server/voice-server-call";
import { readBackupTarget } from "../backups/backup";
import type { ExitSlot } from "../commands/cli-output";
import { runCommander, setExit } from "../commands/cli-output";
import type { MacLinkAddress } from "../connector/connector-http";
import { connector, connectorOrigin } from "../connector/connector-http";
import { isCapableHere } from "../setup/computer";
import {
  isKeptAs,
  isLoaded,
  keepRunning,
  logOf,
  plistOf,
  readJobState,
  stopRunning,
} from "./launchd";
import { reconcileVoiceSwitches } from "./voice-switches";

// Voice: the pendant pipeline's processes on this Mac (its server, the Mac helper, speaker recognition, the embedder),
// each a launchd job Life's helper installs (`voiceStart`), so a Life crash, quit or update never stops them: the server
// holds the only copy of the pendant's audio. Each job runs `life voice run <child>`, which becomes the child (`execve`)
// with its environment worked out here: the one table of what each runs. On Windows voice is the server alone
// (ElevenLabs Scribe; no Mac helper, speaker recognition or embedder), kept by the host rather than launchd.

/** Speaker recognition's port, on loopback beside it. */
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
const PASSED = ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG", "LC_ALL"];

/** Where voice's files are: its programs in Life.app (beside the helper), its data and logs on the Mac. */
export interface VoicePaths {
  codex: string;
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
    codex: join(LIFE_CODE_DIR, CODEX),
    helpers,
    resources: WINDOWS
      ? join(helpers, "resources")
      : resolve(helpers, "..", "Resources"),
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
  /** The owner's own server keys voice doesn't manage (APNs, Resend…): `server.env`. */
  extra: Record<string, string>;
  /** Whether a tunnel serves Life's origin (`connector`): without one, no one can call voice's ElevenLabs webhook. */
  hasTunnel: boolean;
  /** The address the phone reaches the server at: Life's origin and `/voice`, else this Mac alone. */
  publicUrl: string;
  secrets: Record<string, unknown>;
  speakers: boolean;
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
 * The server's environment: its recordings, the token hashes (never the tokens), the owner's keys, the address the phone
 * reaches, restic when backups are on (Life's own target, `backup`), speaker recognition when it is on, the build, and
 * `server.env` under them: restic's and speaker recognition's keys are voice's, set or unset, so turning either off
 * can't be undone by it. Without a tunnel no one can call its ElevenLabs webhook, so `server.env`'s is dropped: each send
 * waits for its transcript.
 */
export function serverEnvOf(v: VoiceInputs): Record<string, string> {
  const s = (key: string) => secretOf(v.secrets, key);
  const hash = (key: string) => {
    const t = s(key);
    return t === undefined ? undefined : sha256Hex(t);
  };
  const own = defined({
    BUILD_SHA: v.build,
    DEVICE_TOKEN_HASH: hash("deviceToken"),
    ELEVENLABS_API_KEY: s("elevenLabsKey"),
    IDENTITY_SECRET: v.speakers ? s("identitySecret") : undefined,
    IDENTITY_URL: v.speakers ? `http://127.0.0.1:${IDENTITY_PORT}` : undefined,
    LIFE_TOKEN_HASH: hash("lifeToken"),
    LISTEN_HOST: "127.0.0.1",
    MAC_TOKEN_HASH: hash("macToken"),
    PORT: new URL(VOICE_URL).port,
    PUBLIC_BASE_URL: v.publicUrl,
    RESTIC_BINARY: v.backup
      ? resticBinaryPath(v.at.helpers, v.windows ? "win32" : "darwin")
      : undefined,
    RESTIC_PASSWORD: v.backup?.password,
    RESTIC_REPOSITORY: v.backup?.repository,
  });
  const extra = Object.fromEntries(
    Object.entries(v.extra).filter(
      ([k]) =>
        !(
          k.startsWith("RESTIC_") ||
          k.startsWith("IDENTITY_") ||
          (!v.hasTunnel && k.startsWith("ELEVENLABS_WEBHOOK_"))
        )
    )
  );
  return { ...extra, ...recordingsEnvOf(v.at.support), ...own };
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
    UV_PYTHON_PREFERENCE: "only-managed",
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

/** Whether voice's server has the key it transcribes with, without which it can't start. */
export const hasElevenLabsKeyOf = (secrets: Record<string, unknown>) =>
  secretOf(secrets, "elevenLabsKey") !== undefined;

/**
 * The one table: how each child runs now, a reason it can't (a string), or nothing when it isn't wanted (speaker
 * recognition turned off).
 */
export const VOICE_LAUNCHES: Record<
  VoiceChild,
  (v: VoiceInputs) => VoiceLaunch | string | undefined
> = {
  embedder: ({ at, windows }) =>
    windows
      ? undefined
      : {
          args: embedderArgsOf(join(at.resources, "embedder", "model.gguf")),
          binary: join(at.helpers, "llama", "llama-server"),
          env: {},
        },
  identity: ({ at, secrets, speakers }) =>
    speakers
      ? {
          args: [join(identityProjectOf(at), "app.py")],
          binary: join(identityHomeOf(at), "venv", "bin", "python3"),
          env: identityEnvOf(identityHomeOf(at), secrets),
        }
      : undefined,
  quiet: ({ at, secrets, windows }) =>
    windows
      ? undefined
      : {
          args: [],
          binary: join(at.helpers, "voice-quiet"),
          env: { VOICE_CODEX: at.codex, VOICE_URL },
          readsAtStart: digest(
            "sha256",
            secretOf(secrets, "claudeToken") ?? "",
            16
          ),
        },
  server: (v) =>
    hasElevenLabsKeyOf(v.secrets) || v.speakers
      ? {
          args: [],
          binary: join(
            v.at.helpers,
            v.windows ? "voice-server.exe" : "voice-server"
          ),
          env: serverEnvOf(v),
        }
      : "Add your ElevenLabs key in Life's setup to start transcribing.",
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
  const extra = parseEnv(readOwnerOnly(at.serverEnv) ?? "") as Record<
    string,
    string
  >;
  const origin = connectorOrigin();
  const backups = isOn("backup");
  return {
    at,
    backup: backups ? await readBackup() : undefined,
    backups,
    build: await build(),
    extra,
    hasTunnel: origin !== undefined && connector().hasTunnel,
    publicUrl: origin ? `${origin}/voice` : VOICE_URL,
    secrets,
    speakers:
      !WINDOWS && isCapableHere() && settings().voice?.speakers !== false,
    windows: WINDOWS,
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

/** The keys the owner gives voice: ElevenLabs' (transcription, in Life.app's setup) and the Claude token (summaries). */
const OWNER_KEYS = ["elevenLabsKey", "claudeToken"];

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
export async function voiceStart(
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
      if (!inputs.windows) {
        // biome-ignore lint/performance/noAwaitInLoops: one job at a time
        await o.stop(jobOf(child));
      }
      states[child] = launch ?? "off";
      continue;
    }
    // No launchd here: the host keeps the server itself, so a launch that can run is running.
    if (inputs.windows) {
      states[child] = "running";
      continue;
    }
    const args = jobArgsOf(child, launch, inputs.build);
    if (await isKeptAs(jobOf(child), inputs.at.support, args, o.loaded)) {
      states[child] = "running";
      continue;
    }
    await o.keep(jobOf(child), inputs.at.support, args);
    states[child] = "restarted";
  }
  return states;
}

/** Whether any of voice's launchd jobs is written. */
export const hasVoiceJobs = () =>
  VOICE_CHILDREN.some((c) => existsSync(plistOf(jobOf(c), "", []).path));

/** Every child's job stopped and removed (nothing on Windows, where no job exists). */
export async function voiceStop(stop = stopRunning) {
  for (const child of VOICE_CHILDREN) {
    // biome-ignore lint/performance/noAwaitInLoops: one job at a time
    await stop(jobOf(child));
  }
}

/** What a child is given of this process's environment (`PASSED`), with `own` over it. */
const passedWith = (own: Record<string, string>) => ({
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
    console.error(`voice ${child}: ${launch ?? "off"}`);
    return 1;
  }
  const env = passedWith(launch.env);
  if (child === "identity") {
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
  if (WINDOWS) {
    // Windows has no execve: the child runs in this process's place for as long as it lives, its output going where
    // the host's log goes, so the host stops both with one kill.
    const running = Bun.spawn([launch.binary, ...launch.args], {
      env,
      stderr: "inherit",
      stdout: "inherit",
      windowsHide: true,
    });
    return await running.exited;
  }
  // Typed optional by Node's types; Bun has it (voice.test.ts checks): a missing one throws, a run.error.
  (process.execve as NonNullable<typeof process.execve>)(
    launch.binary,
    [launch.binary, ...launch.args],
    env
  );
  return 1;
}

/** The Mac helper's own ChatGPT login (`codex login`), apart from the owner's everyday Codex. */
const CODEX_HOME = join(dirname(SECRETS.voiceSecrets), "codex");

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
  return down.length ? `Running; not running: ${down.join(", ")}` : "Running";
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
      // biome-ignore lint/performance/noAwaitInLoops: sequential health retries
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
export async function voiceStatus(at = voicePathsHere()) {
  let inputs: VoiceInputs;
  try {
    inputs = await readVoiceInputs(
      at,
      readVoiceSecrets(),
      () => Promise.resolve(""),
      async () => undefined
    );
  } catch (e) {
    return { line: (e as Error).message };
  }
  const [children, answering] = await Promise.all([
    Promise.all(
      VOICE_CHILDREN.map(async (c) => {
        const launch = VOICE_LAUNCHES[c](inputs);
        const why = typeof launch === "object" ? null : (launch ?? "off");
        return [
          c,
          { state: (await readJobState(jobOf(c))) ?? null, why },
        ] as const;
      })
    ).then(
      (entries) =>
        Object.fromEntries(entries) as Record<VoiceChild, VoiceChildStatus>
    ),
    isVoiceAnswering(),
  ]);
  return {
    answering,
    /** Whether Life's own backup is set: voice's backups go there. */
    backupSet: isOn("backup"),
    backups: inputs.backups,
    chatgpt: existsSync(join(CODEX_HOME, "auth.json")),
    claudeToken: secretOf(inputs.secrets, "claudeToken") !== undefined,
    elevenLabsKey: hasElevenLabsKeyOf(inputs.secrets),
    line: voiceLineOf(children, answering),
    logs: Object.fromEntries(VOICE_CHILDREN.map((c) => [c, logOf(jobOf(c))])),
    recorded: existsSync(recordingsEnvOf(at.support).DATABASE_PATH),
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
    await stopRunning(jobOf("server"));
  }
  const r = await exec([join(at.helpers, "voice-server"), verb, folder], {
    env: passedWith(recordingsEnvOf(at.support)),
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

const USAGE = `usage: life voice start [--refresh] | stop | status | key <${OWNER_KEYS.join("|")}> (value on stdin) | backup-password | sign-in-chatgpt | export <folder> | import <folder> | run <${VOICE_CHILDREN.join("|")}>`;

/** `voice start`; `--refresh` (Life.app's launch): only jobs already written, then reconciles voice's switches. */
async function startCommand(refresh: boolean) {
  if (refresh && !hasVoiceJobs()) {
    console.log("voice: no jobs to refresh");
    return 0;
  }
  const states = await voiceStart();
  if (states.server === "running" || states.server === "restarted") {
    await reconcileVoiceSwitches(settings(), { tries: 5, waitMs: 1000 });
  }
  console.log(JSON.stringify(states, null, 2));
  return 0;
}

const requireCompiledHelper = () => {
  if (IS_COMPILED_HELPER) {
    return true;
  }
  console.error(
    "voice runs from Life.app's helper only: its programs are in the app"
  );
  return false;
};

/** Builds `bun life voice` (`start|stop|status|key|backup-password|sign-in-chatgpt|export|import|run`). Zero options on `voice` itself. */
export function buildVoiceCommand(slot: ExitSlot): Command {
  const cmd = new Command("voice").description(
    "Voice processes, keys and recordings for Life.app"
  );
  const run = (fn: (...args: never[]) => number | Promise<number>) =>
    setExit(slot, (...args: never[]) =>
      requireCompiledHelper() ? fn(...args) : 2
    );
  const add = (
    spec: string,
    desc: string,
    fn: (...args: never[]) => number | Promise<number>
  ) => cmd.command(spec).description(desc).action(run(fn));

  cmd
    .command("start")
    .description("Start voice launchd jobs")
    .option("--refresh", "refresh plists and restart")
    .action(
      run((o: { refresh?: boolean }) => startCommand(Boolean(o.refresh)))
    );
  add("stop", "Stop voice launchd jobs", async () => {
    await voiceStop();
    return 0;
  });
  add("status", "Show voice status JSON", async () => {
    console.log(JSON.stringify(await voiceStatus()));
    return 0;
  });
  add(
    "key <name>",
    "Read an owner voice API key from stdin",
    async (name: string) => {
      if (!OWNER_KEYS.includes(name)) {
        console.error(USAGE);
        return 2;
      }
      setVoiceKey(name, await Bun.stdin.text());
      await voiceStart();
      return 0;
    }
  );
  add("backup-password", "Print the backup password for Life.app", async () => {
    const target = await readBackupTarget();
    if (!target) {
      console.error("no backup set: bun life backup start <folder>");
      return 1;
    }
    console.log(target.password);
    return 0;
  });
  add("sign-in-chatgpt", "Run codex login in the browser", () => {
    // Becomes `codex login` in the browser, so Life.app's Cancel stops it; the helper reads the login on every call.
    const { codex } = voicePathsHere();
    mkdirSync(CODEX_HOME, { mode: 0o700, recursive: true });
    (process.execve as NonNullable<typeof process.execve>)(
      codex,
      [codex, "login"],
      passedWith({ CODEX_HOME })
    );
    return 1;
  });
  for (const verb of ["export", "import"] as const) {
    add(
      `${verb} <path>`,
      `${verb} voice recordings archive`,
      async (path: string) => {
        const r = await exportRecordings(verb, path);
        console.log(r.line);
        return r.ok ? 0 : 1;
      }
    );
  }
  add("run <child>", "Run one voice launchd child process", (child: string) => {
    if (!VOICE_CHILDREN.includes(child as VoiceChild)) {
      console.error(USAGE);
      return 2;
    }
    return voiceRun(child as VoiceChild);
  });
  return cmd;
}

/** `voice …`: what Life.app and launchd run. */
export const voiceCommand = (args: string[]) =>
  runCommander(buildVoiceCommand, args);
