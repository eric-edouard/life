import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { HOUR, MIN, realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { UV_MANAGED_PYTHON_ENV } from "../../core/pinned";
import { USER_PORT_OFFSET } from "../../core/platform";
import { secretOf } from "../../voice-server/voice-server-call";

// What installing the speech service shares on both hosts: a download's line, and the small file that says how far it
// is, so any process can tell (`voice-recognition.ts`). `home` is the service's own folder (`voice/identity`).

/** Local speech and speaker recognition share one loopback service. */
const IDENTITY_PORT = 47_614 + USER_PORT_OFFSET;
export const IDENTITY_URL = `http://127.0.0.1:${IDENTITY_PORT}`;

/**
 * Speaker recognition's environment, for its install (`uv sync`, `app.py download`) and its run: the venv, uv's own
 * Python and the model all under `home`, never a Python of the system's that an upgrade could remove; the service on
 * loopback with the secret the server sends.
 */
export const identityEnvOf = (
  home: string,
  secrets: Record<string, unknown>
): Record<string, string> => {
  const secret = secretOf(secrets, "identitySecret");
  return {
    DO_NOT_TRACK: "1",
    HF_HOME: join(home, "hf"),
    HF_HUB_DISABLE_IMPLICIT_TOKEN: "1",
    HF_HUB_DISABLE_TELEMETRY: "1",
    HOST: "127.0.0.1",
    ...(secret !== undefined && { IDENTITY_SECRET: secret }),
    MODEL_DIR: join(home, "model"),
    PORT: String(IDENTITY_PORT),
    PYTHONNOUSERSITE: "1",
    UV_NO_CONFIG: "1",
    UV_PROJECT_ENVIRONMENT: join(home, "venv"),
    UV_PYTHON_INSTALL_DIR: join(home, "python"),
    ...UV_MANAGED_PYTHON_ENV,
  };
};

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** The speaker model and AntSpeaker's code, in bytes, from the pinned revisions: all that recognition alone downloads. */
export const SPEAKER_BYTES = 45_579_637 + 590_632;

/** The size of what is under `dir`, partial files included, of the paths `isCounted`; 0 when it is not there yet. */
export const bytesUnder = (
  dir: string,
  isCounted: (file: string) => boolean = () => true
) => {
  let total = 0;
  try {
    for (const file of new Bun.Glob("**/*").scanSync({
      cwd: dir,
      dot: true,
      onlyFiles: true,
    })) {
      if (!isCounted(file)) {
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

/** A download's line: what is on disk of what is coming, and its share as a trailing `(NN%)` for the page's bar. */
export const downloadLineOf = (have: number, total: number) => {
  const [unit, size, digits] =
    total < GB ? (["MB", MB, 0] as const) : (["GB", GB, 1] as const);
  return `Downloading speech models… ${(have / size).toFixed(digits)} of ${(total / size).toFixed(digits)} ${unit} (${Math.min(99, Math.floor((have / total) * 100))}%)`;
};

/** `work`, with `tick` every `every` ms until it ends: whoever watches hears something while a step is silent. */
export async function tickingWhile<T>(
  work: Promise<T>,
  tick: () => void,
  every = 2000
) {
  const timer = setInterval(tick, every);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

/** The last thing that happened to the service on this computer. */
export type SpeechServiceRecord = {
  at: number;
  /** Installs that failed in a row, those that only lacked space aside. */
  failures?: number;
  /** Its starts since `startedAt`, kept while an install runs between two of them. */
  starts?: number;
  startedAt?: number;
} & (
  | { state: "failed"; reason: string }
  | { state: "installing"; line: string }
  | { state: "starting" }
);

const recordOf = (home: string) => join(home, "state.json");
/** Starts closer together than this are one run of failures. */
export const RESTARTS_WITHIN = 10 * MIN;

export const readSpeechRecord = (home: string) =>
  readJson<SpeechServiceRecord>(recordOf(home));

/** A failed install is tried again by itself: after 5 minutes, then twice as long each time, up to 6 hours. */
export const retryAfter = (failures: number) =>
  Math.min(5 * MIN * 2 ** (failures - 1), 6 * HOUR);

/** Best effort: a state that can't be written never stops an install or a start. */
function write(
  home: string,
  change: (before?: SpeechServiceRecord) => SpeechServiceRecord
) {
  try {
    mkdirSync(home, { recursive: true });
    writeJson(recordOf(home), change(readSpeechRecord(home)));
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "voice.speech-state" });
  }
}

const countsOf = (before?: SpeechServiceRecord) => ({
  failures: before?.failures,
  startedAt: before?.startedAt,
  starts: before?.starts,
});

export const recordInstalling = (home: string, line: string) =>
  write(home, (before) => ({
    ...countsOf(before),
    at: realTime(),
    line,
    state: "installing",
  }));

export const recordInstallFailed = (
  home: string,
  reason: string,
  isCounted = true
) =>
  write(home, (before) => ({
    ...countsOf(before),
    at: realTime(),
    failures: (before?.failures ?? 0) + (isCounted ? 1 : 0),
    reason,
    state: "failed",
  }));

/** The service is about to start: the host starts it again whenever it stops, so close starts are counted. */
export const recordStarting = (home: string) =>
  write(home, (before) => {
    const now = realTime();
    const isAgain =
      before?.startedAt !== undefined &&
      now - before.startedAt < RESTARTS_WITHIN;
    return {
      at: now,
      startedAt: isAgain ? before.startedAt : now,
      starts: isAgain ? (before.starts ?? 0) + 1 : 1,
      state: "starting",
    };
  });

/** Installed: nothing to tell until it starts. */
export const clearSpeechRecord = (home: string) =>
  rmSync(recordOf(home), { force: true });
