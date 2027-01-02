import { existsSync, mkdirSync, readFileSync, statfsSync } from "node:fs";
import { join } from "node:path";

import { HOUR, MIN } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { sha256Hasher } from "../../core/hash";
import { errorOf } from "../../core/log-line";
import { exec } from "../../core/proc";
import {
  bytesUnder,
  downloadLineOf,
  recordInstallFailed,
  readSpeechRecord,
  recordInstalling,
  retryAfter,
  SPEAKER_BYTES,
  tickingWhile,
} from "../platform/speech-install";

// The speech service's install on the Mac, inside its own launchd job: skipped once the required models and matching
// install stamp are on disk, so restarts stay offline while upgrades and interrupted downloads still run. launchd
// starts a job that stopped again, which is what retries a failure; a new choice or his Try again (`retryFailedSpeech`) restarts it.

const GB = 1024 ** 3;
const STAMP_FILE = "speech-install.stamp";
const STAMP_FILES = ["uv.lock", "pyproject.toml", "state.py"] as const;
/** What `app.py download` fetches, in bytes, from the pinned revisions: the speaker model alone, or also the language,
 * speaker turn and Parakeet (MLX) models. */
export const FULL_BYTES =
  SPEAKER_BYTES + 85_241_696 + 396_956_673 + 1_254_942_657;
/** Free space asked for before a first install: Python and its packages (1.2 GB), the models, and as much again for uv. */
export const FREE_GB = { full: 6, recognition: 3 } as const;

/** Whether the Mac speech models for `isFull` are already installed on disk (so this computer never asks again). */
export const hasInstalledSpeechModels = (
  home: string,
  isFull: boolean,
  python = join(home, "venv", "bin", "python3")
): boolean =>
  existsSync(python) &&
  existsSync(join(home, "model", isFull ? "parakeet" : "mect-b2"));

/** Digest of the Mac speech mode and pinned bundle inputs; undefined when the bundle files are unreadable. */
export function speechInstallStampOf(
  project: string,
  isFull: boolean
): string | undefined {
  const hasher = sha256Hasher();
  for (const file of STAMP_FILES) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(project, file));
    } catch {
      return undefined;
    }
    hasher.update(`${file}\0${bytes.length}\0`);
    hasher.update(bytes);
  }
  return `${isFull ? "full" : "recognition"}:${hasher.digest("hex")}`;
}

const readInstallStamp = (home: string): string | undefined => {
  try {
    return readFileSync(join(home, STAMP_FILE), "utf-8").trim();
  } catch {
    return undefined;
  }
};

export async function installSpeechOnMac(
  of: {
    env: Record<string, string>;
    home: string;
    isFull: boolean;
    project: string;
    python: string;
    uv: string;
  },
  {
    every = 2000,
    freeBytes = () => {
      const { bavail, bsize } = statfsSync(of.home);
      return bavail * bsize;
    },
    run = exec,
    wait = (ms) => Bun.sleep(ms),
  }: {
    every?: number;
    freeBytes?: () => number;
    run?: (
      args: string[],
      opts: { env: Record<string, string>; timeout: number }
    ) => Promise<{ code: number; stderr?: string; timedOut?: boolean }>;
    wait?: (ms: number) => Promise<unknown>;
  } = {}
) {
  const { env, home } = of;
  const stamp = speechInstallStampOf(of.project, of.isFull);
  if (
    stamp !== undefined &&
    hasInstalledSpeechModels(home, of.isFull, of.python) &&
    readInstallStamp(home) === stamp
  ) {
    return;
  }
  const model = join(home, "model");
  const step = async (args: string[], line: () => string, problem: string) => {
    const done = await tickingWhile(
      run(args, { env, timeout: HOUR }),
      () => recordInstalling(home, line()),
      every
    );
    if (done.code !== 0 || done.timedOut === true) {
      throw new Error(problem, { cause: done.stderr?.slice(-2000) });
    }
  };
  let isShortOfSpace = false;
  try {
    mkdirSync(home, { recursive: true });
    const free = of.isFull ? FREE_GB.full : FREE_GB.recognition;
    isShortOfSpace = freeBytes() < free * GB;
    if (isShortOfSpace) {
      throw new Error(
        `Free ${free} GB on this Mac. Life then tries again by itself.`
      );
    }
    await step(
      [of.uv, "sync", "--frozen", "--project", of.project],
      () => "Preparing local speech…",
      "Life couldn’t install the speech software. Check your connection and free space, then try again."
    );
    const total = of.isFull ? FULL_BYTES : SPEAKER_BYTES;
    await step(
      [of.python, join(of.project, "app.py"), "download"],
      () =>
        downloadLineOf(
          bytesUnder(model, (file) => of.isFull || file.startsWith("mect-b2")),
          total
        ),
      "The speech download didn’t finish. Check your connection and try again."
    );
    if (stamp !== undefined) {
      writeWhole(join(home, STAMP_FILE), `${stamp}\n`);
    }
  } catch (error) {
    recordInstallFailed(home, errorOf(error).error, !isShortOfSpace);
    // Held here so the reason can be read and the next try waits: launchd starts this job again when it ends. Looking
    // at the free space again costs nothing, so space he frees is seen within a minute.
    await wait(
      isShortOfSpace ? MIN : retryAfter(readSpeechRecord(home)?.failures ?? 1)
    );
    throw error;
  }
}
