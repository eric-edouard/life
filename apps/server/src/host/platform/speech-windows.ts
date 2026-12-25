import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { HOUR, iso, MIN, realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { releasePath, takeOwned } from "../../core/lock";
import { errorOf } from "../../core/log-line";
import { UV_MANAGED_PYTHON_ENV } from "../../core/pinned";
import { APP_MACHINE_DIR } from "../../core/platform";
import { exec } from "../../core/proc";
import { settings, usesLocalSpeech } from "../../core/settings";
import type { SpeechMode } from "./computer-facts";
import {
  bytesUnder,
  clearSpeechRecord,
  downloadLineOf,
  recordInstallFailed,
  recordInstalling,
  SPEAKER_BYTES,
  tickingWhile,
} from "./speech-install";

// This receipt belongs to the installed models on this computer, separate from the
// owner's transcription consent. A different service or lock requires a new check.
type Model = "ultra" | "v3";
export const isSpeechModel = (value: unknown): value is Model =>
  value === "ultra" || value === "v3";

/** What can be installed here: local transcription with one Parakeet, which recognizes voices too, or recognition alone. */
export type Choice = Model | "recognition";
const isChoice = (value: unknown): value is Choice =>
  value === "recognition" || isSpeechModel(value);
/** Pinned Parakeet folders under `model/`, matching `apps/voice-identity/app.py` `PARAKEET_ONNX`. */
export const PARAKEET_FOLDERS: Record<Model, string> = {
  ultra: "parakeet-ultra-b21e41758e4fdcfeb90a7a9020db8728aa3a9b6d",
  v3: "parakeet-v3-12905fe4f1766394867ef901b8ef4673a1f4fe2b",
};
const normalizeModelPath = (file: string) => file.replaceAll("\\", "/");
/** The two Parakeets share the folder with the models both use. */
const isShared = (file: string) =>
  !normalizeModelPath(file).startsWith("parakeet-");

export function speechPaths(
  root = dirname(process.execPath),
  home = join(APP_MACHINE_DIR, "voice", "identity")
) {
  const project = join(root, "resources", "identity");
  const version = readJson<{ build?: string; runtime?: string }>(
    join(project, "version.json")
  );
  const valid = (id: unknown): id is string =>
    typeof id === "string" && /^[a-f0-9]{16}$/.test(id);
  const build =
    valid(version?.build) && valid(version?.runtime)
      ? version.build
      : undefined;
  // Service and fixture updates need a new test but share the same locked Python environment.
  const venv = join(
    home,
    build === undefined ? "unavailable" : `venv-${version?.runtime}`
  );
  return {
    active: join(home, "active.json"),
    app: join(project, "app.py"),
    build,
    home,
    project,
    python: join(venv, "Scripts", "python.exe"),
    // Recognition's own receipt: a Parakeet's says what he chose to transcribe with, and this one never does.
    recognition: join(home, "recognition.json"),
    uv: join(root, "uv.exe"),
    venv,
  };
}
type Paths = ReturnType<typeof speechPaths>;

export const hasSpeechBundle = (at = speechPaths()) =>
  at.build !== undefined &&
  at.build !== "" &&
  [
    at.uv,
    at.app,
    join(at.project, "uv.lock"),
    join(at.project, "pyproject.toml"),
    join(at.project, "fixtures", "two-voices.ogg"),
  ].every(existsSync);

/** The files a receipt names, all there at their size, for this build's service. */
function isInstalledAs(
  saved: { build?: string; files?: unknown } | undefined,
  at: Paths
) {
  if (
    !saved ||
    saved.build !== at.build ||
    !hasSpeechBundle(at) ||
    !existsSync(at.python) ||
    !Array.isArray(saved.files) ||
    saved.files.length === 0
  ) {
    return false;
  }
  try {
    return saved.files.every(
      ([file, size]) =>
        typeof file === "string" &&
        !file.includes("..") &&
        !file.includes(":") &&
        size > 0 &&
        statSync(join(at.home, "model", file)).size === size
    );
  } catch {
    // Removed or incomplete model. Setup can repair it.
    return false;
  }
}

export function readSpeechModel(at = speechPaths()): Model | undefined {
  const saved = readJson<{ build?: string; model?: unknown; files?: unknown }>(
    at.active
  );
  return isSpeechModel(saved?.model) && isInstalledAs(saved, at)
    ? saved.model
    : undefined;
}

/** What recognition alone can run on: its own install, or a Parakeet's, which holds the same speaker model. */
export const isRecognitionInstalled = (at = speechPaths()) =>
  isInstalledAs(readJson(at.recognition), at) ||
  readSpeechModel(at) !== undefined;

/** A remembered choice is a hint for setup, never permission to start an unchecked model. */
export function speechToRecheck(at = speechPaths()) {
  const model = readJson<{ model?: unknown }>(at.active)?.model;
  return isSpeechModel(model) && hasSpeechBundle(at) && !readSpeechModel(at)
    ? model
    : undefined;
}

/** Once installed, uv's own copies of the packages serve nothing (`UV_LINK_MODE`): 0.9 GB. */
function removePackageCache(at: Paths) {
  try {
    rmSync(join(at.home, "cache"), { recursive: true, force: true });
  } catch {
    // A file still held open. The install stands, and the next one tries again.
  }
}

function removeSupersededEnvironments(at: Paths) {
  try {
    for (const entry of readdirSync(at.home, { withFileTypes: true })) {
      if (!(entry.isDirectory() && /^venv-[a-f0-9]{16}$/.test(entry.name))) {
        continue;
      }
      const path = join(at.home, entry.name);
      if (path !== at.venv && existsSync(join(path, "pyvenv.cfg"))) {
        rmSync(path, { recursive: true, force: true });
      }
    }
  } catch {
    // An older helper may still hold the previous environment open. Retry at the next activation.
  }
}

function removeSupersededParakeetFolders(root: string, choice: Choice) {
  if (choice === "recognition") {
    return;
  }
  const active = PARAKEET_FOLDERS[choice];
  const prefix = `parakeet-${choice}-`;
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        entry.name.startsWith(prefix) &&
        entry.name !== active
      ) {
        rmSync(join(root, entry.name), { recursive: true, force: true });
      }
    }
  } catch {
    // An older helper may still hold a previous revision open. Retry at the next activation.
  }
}

export function speechEnvironment(
  at: Paths,
  choice: Choice,
  offline: boolean
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [
    "SystemRoot",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMP",
    "PATH",
    "COMSPEC",
    "PATHEXT",
    "PROGRAMDATA",
    "WINDIR",
  ]) {
    const value = process.env[key];
    if (value !== undefined && value !== "") {
      env[key] = value;
    }
  }
  return {
    ...env,
    ...UV_MANAGED_PYTHON_ENV,
    HF_HOME: join(at.home, "hf"),
    HF_HUB_DISABLE_IMPLICIT_TOKEN: "1",
    HF_HUB_DISABLE_TELEMETRY: "1",
    HF_HUB_DOWNLOAD_TIMEOUT: "120",
    ...(choice === "recognition"
      ? { LIFE_SPEECH_MODE: choice }
      : { LIFE_SPEECH_MODEL: choice }),
    MODEL_DIR: join(at.home, "model"),
    PYTHONNOUSERSITE: "1",
    PYTHONUTF8: "1",
    SPEECH_RUNTIME: "onnx",
    UV_CACHE_DIR: join(at.home, "cache"),
    UV_LINK_MODE: "copy",
    UV_NO_CONFIG: "1",
    UV_NO_PROGRESS: "1",
    UV_PROJECT_ENVIRONMENT: at.venv,
    UV_PYTHON_INSTALL_DIR: join(at.home, "python"),
    ...(offline && {
      HF_HUB_OFFLINE: "1",
      TRANSFORMERS_OFFLINE: "1",
      UV_OFFLINE: "1",
    }),
  };
}

/** How the service starts in `mode`, once what it needs is installed. */
export function installedSpeech(mode: SpeechMode, at = speechPaths()) {
  const choice =
    mode === "full"
      ? readSpeechModel(at)
      : isRecognitionInstalled(at)
        ? "recognition"
        : undefined;
  return choice
    ? { binary: at.python, env: speechEnvironment(at, choice, true) }
    : undefined;
}

/** What `app.py download` fetches for each choice, in bytes, from the pinned revisions: the Parakeet, the speaker,
 * language and diarization models, or the speaker model alone. The release's speech check reads `ultra`'s line. */
const DOWNLOAD_BYTES: Record<Choice, number> = {
  recognition: SPEAKER_BYTES,
  ultra: 1_290_740_501,
  v3: 3_080_179_139,
};

/** What each choice needs: the free space asked for before a first install (Python
 * and its packages, uv's cache of them and the models) and the files that are its own. */
const NEEDS: Record<
  Choice,
  {
    freeGb: number;
    owns: (file: string) => boolean;
  }
> = {
  recognition: {
    freeGb: 4,
    owns: (file) => normalizeModelPath(file).startsWith("mect-b2"),
  },
  ultra: {
    freeGb: 12,
    owns: (file) =>
      isShared(file) ||
      normalizeModelPath(file).startsWith(`${PARAKEET_FOLDERS.ultra}/`),
  },
  v3: {
    freeGb: 12,
    owns: (file) =>
      isShared(file) ||
      normalizeModelPath(file).startsWith(`${PARAKEET_FOLDERS.v3}/`),
  },
};

/** How long the check may take: it loads the speech software, slow from a cold disk and while Life starts after an update. */
const CHECK_TIMEOUT = 5 * MIN;

type SpeechRun = (
  args: string[],
  opts: { env: Record<string, string>; timeout: number }
) => Promise<{
  code: number;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
}>;

async function verifySpeechFiles(
  at: ReturnType<typeof speechPaths>,
  choice: Choice,
  report: (step: string) => void,
  run: SpeechRun
): Promise<{ ok: boolean; problem: string }> {
  report("Checking speech files and software…");
  const r = await run([at.python, at.app, "verify"], {
    env: speechEnvironment(at, choice, true),
    timeout: CHECK_TIMEOUT,
  });
  try {
    writeFileSync(
      join(at.home, "check.log"),
      `${iso(realTime())} exit ${r.code}${r.timedOut === true ? " (timed out)" : ""}\n${r.stdout ?? ""}${r.stderr ?? ""}`
    );
  } catch {
    // A log that cannot be written never changes the test's answer.
  }
  return {
    ok: r.timedOut !== true && r.code === 0,
    problem: r.timedOut === true ? "The speech file check took too long." : "",
  };
}

function isSpeechModelCached(
  at: ReturnType<typeof speechPaths>,
  root: string,
  choice: Choice,
  damaged: boolean
): boolean {
  if (damaged || !existsSync(at.python) || !existsSync(root)) {
    return false;
  }
  const target =
    choice === "recognition" ? "mect-b2" : PARAKEET_FOLDERS[choice];
  return existsSync(join(root, target));
}

async function syncAndDownloadSpeech(
  at: ReturnType<typeof speechPaths>,
  choice: Choice,
  previous: string | undefined,
  env: Record<string, string>,
  root: string,
  report: (step: string) => void,
  run: SpeechRun,
  space: () => { bavail: number; bsize: number }
): Promise<void> {
  const { bavail, bsize } = space();
  const { freeGb, owns } = NEEDS[choice];
  if (bavail * bsize < freeGb * 1024 ** 3) {
    throw new Error(`Free ${freeGb} GB on this PC and try again.`);
  }
  if (previous === undefined) {
    report(
      choice === "recognition"
        ? "Preparing voice recognition…"
        : "Preparing local speech…"
    );
    const synced = await run(
      [
        at.uv,
        "sync",
        "--frozen",
        "--no-dev",
        "--python",
        "3.12",
        "--project",
        at.project,
      ],
      { env, timeout: HOUR }
    );
    if (synced.code !== 0) {
      throw new Error(
        "Life couldn’t install the speech software. Check your connection and free space, then try again."
      );
    }
  }
  const progress = () =>
    report(downloadLineOf(bytesUnder(root, owns), DOWNLOAD_BYTES[choice]));
  progress();
  const downloaded = await tickingWhile(
    run(
      [
        at.python,
        at.app,
        previous !== undefined ? "download-parakeet" : "download",
      ],
      {
        env,
        timeout: HOUR,
      }
    ),
    progress
  );
  if (downloaded.code !== 0) {
    throw new Error(
      "The speech download didn’t finish. Check your connection and try again."
    );
  }
  const checked = await verifySpeechFiles(at, choice, report, run);
  if (!checked.ok) {
    throw new Error(
      `${checked.problem || "Life couldn’t verify the speech files or software."} ${choice === "recognition" ? "Try again." : "Try again or choose another model."}`
    );
  }
}

function collectSpeechFiles(
  root: string,
  choice: Choice
): (readonly [string, number])[] {
  const files = Array.from(
    new Bun.Glob("**/*").scanSync({ cwd: root, onlyFiles: true })
  )
    .filter(
      (file) =>
        !(file.includes("__pycache__") || file.includes(".cache")) &&
        NEEDS[choice].owns(file)
    )
    .map((file) => [file, statSync(join(root, file)).size] as const)
    .filter(([, size]) => size > 0);
  const own =
    choice === "recognition" ? "mect-b2" : `${PARAKEET_FOLDERS[choice]}/`;
  if (!files.some(([name]) => normalizeModelPath(name).startsWith(own))) {
    throw new Error("Life couldn’t find the speech files. Try again.");
  }
  return files;
}

/** Whether his transcription choice still wants what is being installed. */
const isStillChosen = (choice: Choice) => {
  const transcriber = settings().voice?.transcriber;
  return choice === "recognition"
    ? transcriber === "mai"
    : usesLocalSpeech(transcriber);
};

// Privacy: on his choice of a transcription alone (local, or the cloud's for recognition), uv downloads Python from
// Astral and locked packages from PyPI. The service downloads pinned files from Hugging Face and
// GitHub. No recordings, account credentials or model traffic during inference.
export async function installSpeech(
  choice: string,
  report: (step: string) => void,
  at = speechPaths(),
  run: SpeechRun = exec,
  space: () => { bavail: number; bsize: number } = () => statfsSync(at.home),
  isWanted: (choice: Choice) => boolean = isStillChosen
) {
  if (!(isChoice(choice) && hasSpeechBundle(at))) {
    throw new Error("This build has no matching local speech model.");
  }
  mkdirSync(at.home, { recursive: true });
  const lock = join(at.home, "install.lock");
  const owner = takeOwned(lock);
  if (owner === null) {
    throw new Error(
      "Life is already setting up speech. Wait a moment, then try again."
    );
  }
  let line = "";
  const tell = (step: string) => {
    line = step;
    recordInstalling(at.home, step);
    report(step);
  };
  try {
    // Between two lines too, so a step that says nothing is told apart from an install that was stopped.
    await tickingWhile(
      installLocked(choice, tell, at, run, space, isWanted),
      () => {
        if (line) {
          recordInstalling(at.home, line);
        }
      }
    );
    clearSpeechRecord(at.home);
  } catch (error) {
    recordInstallFailed(at.home, errorOf(error).error);
    throw error;
  } finally {
    releasePath(lock, owner);
  }
}

async function installLocked(
  choice: Choice,
  report: (step: string) => void,
  at: Paths,
  run: SpeechRun,
  space: () => { bavail: number; bsize: number },
  isWanted: (choice: Choice) => boolean
) {
  const previous = readSpeechModel(at);
  if (
    choice === "recognition" ? isRecognitionInstalled(at) : previous === choice
  ) {
    removePackageCache(at);
    return;
  }
  const receipt = choice === "recognition" ? at.recognition : at.active;
  const saved = readJson<{ build?: string; model?: string }>(receipt);
  const damaged = saved?.build === at.build && saved?.model === choice;
  const env = speechEnvironment(at, choice, false);
  const root = join(at.home, "model");
  // A cached model must work even when offline or short on space.
  const cached = isSpeechModelCached(at, root, choice, damaged);
  if (!(cached && (await verifySpeechFiles(at, choice, report, run)).ok)) {
    await syncAndDownloadSpeech(
      at,
      choice,
      previous,
      env,
      root,
      report,
      run,
      space
    );
  }
  const files = collectSpeechFiles(root, choice);
  if (!isWanted(choice)) {
    throw new Error(
      choice === "recognition"
        ? "Cloud transcription is no longer selected."
        : "Local transcription is no longer selected."
    );
  }
  writeJson(receipt, { build: at.build, files, model: choice });
  removeSupersededParakeetFolders(root, choice);
  removeSupersededEnvironments(at);
  removePackageCache(at);
}
