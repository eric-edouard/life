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
import { HOUR, MIN, realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { releasePath, takeOwned } from "../../core/lock";
import { UV_MANAGED_PYTHON_ENV } from "../../core/pinned";
import { APP_MACHINE_DIR } from "../../core/platform";
import { exec } from "../../core/proc";

// This receipt belongs to the installed models on this computer, separate from the
// owner's transcription consent. A different service or lock requires a new check.
type Model = "ultra" | "v3";
export const isSpeechModel = (value: unknown): value is Model =>
  value === "ultra" || value === "v3";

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
    uv: join(root, "uv.exe"),
    venv,
  };
}
type Paths = ReturnType<typeof speechPaths>;

export const hasSpeechBundle = (at = speechPaths()) =>
  !!at.build &&
  [
    at.uv,
    at.app,
    join(at.project, "uv.lock"),
    join(at.project, "pyproject.toml"),
    join(at.project, "fixtures", "two-voices.ogg"),
  ].every(existsSync);

export function readSpeechModel(at = speechPaths()): Model | undefined {
  const saved = readJson<{ build?: string; model?: unknown; files?: unknown }>(
    at.active
  );
  if (
    !saved ||
    saved.build !== at.build ||
    !isSpeechModel(saved.model) ||
    !hasSpeechBundle(at) ||
    !existsSync(at.python)
  ) {
    return undefined;
  }
  if (!Array.isArray(saved.files) || saved.files.length === 0) {
    return undefined;
  }
  try {
    if (
      saved.files.every(
        ([file, size]) =>
          typeof file === "string" &&
          !file.includes("..") &&
          !file.includes(":") &&
          size > 0 &&
          statSync(join(at.home, "model", file)).size === size
      )
    ) {
      return saved.model;
    }
  } catch {
    // Removed or incomplete model. Setup can repair it.
  }
  return undefined;
}

/** A remembered choice is a hint for setup, never permission to start an unchecked model. */
export function speechToRecheck(at = speechPaths()) {
  const model = readJson<{ model?: unknown }>(at.active)?.model;
  return isSpeechModel(model) && hasSpeechBundle(at) && !readSpeechModel(at)
    ? model
    : undefined;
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

export function speechEnvironment(at: Paths, model: Model, offline: boolean) {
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
    if (value) {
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
    LIFE_SPEECH_MODEL: model,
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

export function installedSpeech() {
  const at = speechPaths();
  const model = readSpeechModel(at);
  return model
    ? { binary: at.python, env: speechEnvironment(at, model, true) }
    : undefined;
}

/** What `app.py download` fetches for each model, in bytes, from the pinned revisions (the Parakeet, the speaker,
 * language and diarization models): the download's progress is the model folder's size against this. */
const DOWNLOAD_BYTES: Record<string, number> = {
  ultra: 3_077_583_961,
  v3: 3_080_179_139,
};

/** The size of what `model`'s download fills under `dir`, partial files included: the shared models and this model's
 * Parakeet, never the other model's (both share the folder); 0 when it is not there yet. */
const bytesUnder = (dir: string, model: string) => {
  let total = 0;
  try {
    for (const file of new Bun.Glob("**/*").scanSync({
      cwd: dir,
      dot: true,
      onlyFiles: true,
    })) {
      if (
        file.startsWith("parakeet-") &&
        !file.startsWith(`parakeet-${model}-`)
      ) {
        continue;
      }
      try {
        total += statSync(join(dir, file)).size;
      } catch {
        // A partial file renamed into place between the scan and the read.
      }
    }
  } catch {
    // The folder is created by the download itself.
  }
  return total;
};

const GB = 1024 ** 3;

/** A download's line: what is on disk of what is coming, and its share as a trailing `(NN%)` for the page's bar. */
export const downloadLineOf = (have: number, total: number) =>
  `Downloading speech models… ${(have / GB).toFixed(1)} of ${(total / GB).toFixed(1)} GB (${Math.min(99, Math.floor((have / total) * 100))}%)`;

/** How long the offline test may take before it gives up, and when it says this PC is slower than usual. */
const CHECK_TIMEOUT = 10 * MIN;
const CHECK_SLOW = 3 * MIN;

/** The offline test's line: its elapsed time, and past `CHECK_SLOW` that it is slow and when it stops. */
export const checkLineOf = (elapsed: number) => {
  const seconds = Math.floor(elapsed / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return elapsed < CHECK_SLOW
    ? `Testing speech offline… ${clock}`
    : `Testing speech offline… ${clock}. This PC is slower than usual; Life stops at ${CHECK_TIMEOUT / MIN} minutes.`;
};

/** `work`, with `tick` every `every` ms until it ends: the page hears something while a step is silent. */
async function ticking<T>(work: Promise<T>, tick: () => void, every = 2000) {
  const timer = setInterval(tick, every);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

// Privacy: on the local setup tap only, uv downloads Python from Astral and locked
// packages from PyPI. The service downloads pinned files from Hugging Face and
// GitHub. No recordings, account credentials or model traffic during inference.
export async function installSpeech(
  model: string,
  report: (step: string) => void,
  at = speechPaths(),
  run: (
    args: string[],
    opts: { env: Record<string, string>; timeout: number }
  ) => Promise<{
    code: number;
    stderr?: string;
    stdout?: string;
    timedOut?: boolean;
  }> = exec,
  space: () => { bavail: number; bsize: number } = () => statfsSync(at.home)
) {
  if (!(isSpeechModel(model) && hasSpeechBundle(at))) {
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
  try {
    let checkProblem = "";
    const check = async () => {
      const began = realTime();
      report(checkLineOf(0));
      const r = await ticking(
        run([at.python, at.app, "check"], {
          env: speechEnvironment(at, model, true),
          timeout: CHECK_TIMEOUT,
        }),
        () => report(checkLineOf(realTime() - began)),
        5000
      );
      // The test's own account (what loaded, how long each part took), kept for the next look at a slow PC.
      try {
        writeFileSync(
          join(at.home, "check.log"),
          `${new Date().toISOString()} exit ${r.code}${r.timedOut ? " (timed out)" : ""}\n${r.stdout ?? ""}${r.stderr ?? ""}`
        );
      } catch {
        // A log that cannot be written never changes the test's answer.
      }
      checkProblem = r.timedOut
        ? `The offline test took over ${CHECK_TIMEOUT / MIN} minutes on this PC.`
        : "";
      return r.code === 0;
    };
    const env = speechEnvironment(at, model, false);
    const root = env.MODEL_DIR;
    // A cached model must work even when offline or short on space.
    const cached =
      existsSync(at.python) &&
      existsSync(root) &&
      readdirSync(root).some((name) => name.startsWith(`parakeet-${model}-`));
    if (!(cached && (await check()))) {
      const { bavail, bsize } = space();
      if (bavail * bsize < 12 * 1024 ** 3) {
        throw new Error("Free 12 GB on this PC and try again.");
      }
      if (!readSpeechModel(at)) {
        report("Preparing local speech…");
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
      const total = DOWNLOAD_BYTES[model] ?? 0;
      report(
        total
          ? downloadLineOf(bytesUnder(root, model), total)
          : "Downloading speech models…"
      );
      const downloaded = await ticking(
        run([at.python, at.app, "download"], { env, timeout: HOUR }),
        () => {
          if (total) {
            report(downloadLineOf(bytesUnder(root, model), total));
          }
        }
      );
      if (downloaded.code !== 0) {
        throw new Error(
          "The speech download didn’t finish. Check your connection and try again."
        );
      }
      if (!(await check())) {
        throw new Error(
          `${checkProblem || "The model failed its offline test."} Try again or choose another model.`
        );
      }
    }
    const files = Array.from(
      new Bun.Glob("**/*").scanSync({ cwd: root, onlyFiles: true })
    )
      .filter(
        (file) =>
          !(file.includes("__pycache__") || file.includes(".cache")) &&
          (!file.startsWith("parakeet-") ||
            file.startsWith(`parakeet-${model}-`))
      )
      .map((file) => [file, statSync(join(root, file)).size] as const)
      .filter(([, size]) => size > 0);
    if (!files.some(([name]) => name.startsWith(`parakeet-${model}-`))) {
      throw new Error("Life couldn’t find the speech files. Try again.");
    }
    writeJson(at.active, { build: at.build, files, model });
    removeSupersededEnvironments(at);
  } finally {
    releasePath(lock, owner);
  }
}
