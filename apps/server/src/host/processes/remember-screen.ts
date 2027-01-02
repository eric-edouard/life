import { z } from "zod";

import { clock, SECOND } from "../../core/clock";
import { linesFrom } from "../../core/line-stream";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { allowlistEnv } from "../../core/proc";
import { settings } from "../../core/settings";
import { indexScreenWordRowsInBackground } from "../../memory/search/index-writer";
import type {
  ScreenLook,
  ScreenWordRow,
} from "../../sources/screen/screen-words";
import {
  appsLeftOut,
  isLeftOut,
  keepScreenWords,
} from "../../sources/screen/screen-words";
import type { MissingSetup } from "../health/job-status";
import { MissingSetupError, supervisedJob } from "../health/job-status";
import { hostPlatform } from "../platform/host-platform";
import { isScreenStreamActive } from "../remote-control/computer-screen";

// The words of the owner's screen (docs/glossary.md, "screen words"), kept so he can find them again. Off until he turns
// `screen.remembersWords` on: until then no helper starts. On, `life-screen words` (apps/mac/Sources/LifeScreen, on Windows
// apps/windows-screen) reads the front window with the computer's own text recognition each time it changed and settled,
// drops the picture, and writes the words here. The helper gets no token and no network, and never asks for a permission.
// Privacy: the words stay on this computer (`archive/screen.sqlite`) and go to an AI only inside an answer he asked for
// (SECURITY.md). Turn the setting off to stop.

/** How long a helper that ended waits before it starts again; so also how soon a permission he just gave is seen. */
const RESTART_MS = 30 * SECOND;
/** How long a helper told to leave has before it is killed. */
const LEAVES_WITHIN_MS = 3 * SECOND;
/** Coalescing delay before background-indexing newly kept rows so bursts batch cleanly without loading the CPU. */
const INDEX_COALESCE_MS = 2 * SECOND;
const INDEX_BATCH_MAX = 32;

/** `not-allowed` is a Mac's: Screen Recording is off. `no-language` and `stuck` are a PC's: no text recognition is installed, or a look took far too long, so it left. */
const HELPER_STATES = [
  "watching",
  "not-allowed",
  "no-language",
  "stuck",
] as const;
/** What a state keeps from being remembered, in the job's words. */
const STATE_TROUBLE: Partial<Record<(typeof HELPER_STATES)[number], string>> = {
  "no-language":
    "Life can't remember what is on the screen: this PC has no text recognition for its language. In Windows Settings, open Time & language, then Language & region, and in your language's options install its language features",
  "not-allowed":
    "Life can't remember what is on the screen: Screen Recording is off for Life in System Settings",
  stuck:
    "Life can't remember what is on the screen: reading the window in front took too long. Life tries again every half minute",
};

/** The states only he can end, each by its step of setup. `stuck` is none: Life tries again by itself. */
const STATE_MISSES: Partial<
  Record<(typeof HELPER_STATES)[number], MissingSetup>
> = {
  "no-language": "text_reading",
  "not-allowed": "screen_recording",
};

const HelperLine = z.union([
  z.object({ state: z.enum(HELPER_STATES) }),
  z.object({
    app: z.string(),
    appName: z.string(),
    lines: z.array(z.string()),
    title: z.string(),
  }),
]);

const remembersWords = () =>
  settings().screen?.remembersWords === true &&
  settings().screen?.source !== "satellite";

const helperCommand = () => {
  const helper = hostPlatform.screenHelper();
  if (helper === undefined) {
    throw new Error("no screen helper: this Life was not installed as an app");
  }
  return [helper, "words"];
};

interface Helper {
  /** The apps it was told to leave out: it starts again when he changes them. */
  leftOut: string;
  proc: Bun.Subprocess<"pipe", "pipe", "inherit">;
  /** Told to leave: nothing more it says is kept. */
  isOff: boolean;
}

/**
 * Shared privacy filter for satellite pre-spooling: drops password managers, Life itself, private/incognito browser
 * windows, and custom `excludedApps` before anything touches disk or network.
 */
export function isScreenLookExcluded(
  look: ScreenLook,
  leftOut: readonly string[] = appsLeftOut()
): boolean {
  return isLeftOut(look, leftOut);
}

/**
 * Single-writer seam for remote satellite screen-words ingestion: applies `keepScreenWords` (server-side privacy filter
 * + 24h dedupe) and triggers background search indexing, preserving `scripts/gates/screen-words.test.ts`.
 */
export function ingestRemoteScreenLook(
  look: ScreenLook,
  {
    at,
    dir,
    indexRows = (rows) => indexScreenWordRowsInBackground(rows),
    leftOut = appsLeftOut(settings().screen?.excludedApps ?? []),
  }: {
    at: Date;
    dir?: string;
    indexRows?: (rows: readonly ScreenWordRow[]) => Promise<void>;
    leftOut?: readonly string[];
  }
): boolean {
  let keptRow: ScreenWordRow | undefined;
  const kept = keepScreenWords(look, {
    ...(dir === undefined ? {} : { dir }),
    leftOut,
    now: at,
    onKept: (row) => {
      keptRow = row;
    },
  });
  if (kept && keptRow) {
    void indexRows([keptRow]).catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "screen_words_index" });
    });
  }
  return kept;
}

/**
 * Follows the setting every second until stopped, so Off ends the helper at once and drops what it says meanwhile. The
 * job status says what keeps words from being kept: no permission, no text recognition, no helper, a store that takes none.
 */
export function screenWords({
  command = helperCommand,
  excluded = () => settings().screen?.excludedApps ?? [],
  indexRows = (rows) => indexScreenWordRowsInBackground(rows),
  isOn = remembersWords,
  isPaused = isScreenStreamActive,
  keep,
  now = () => performance.now(),
  recordStatus = true,
}: {
  command?: () => string[];
  excluded?: () => readonly string[];
  indexRows?: (rows: readonly ScreenWordRow[]) => Promise<void>;
  isOn?: () => boolean;
  isPaused?: () => boolean;
  keep?: (look: ScreenLook, leftOut: readonly string[]) => unknown;
  now?: () => number;
  recordStatus?: boolean;
} = {}) {
  let helper: Helper | undefined;
  let endedAt = Number.NEGATIVE_INFINITY;
  let trouble: Error | undefined;
  let hasWatched = false;
  const pendingIndex: ScreenWordRow[] = [];
  let indexTimer: ReturnType<typeof setTimeout> | undefined;
  let indexing: Promise<void> | undefined;

  const drainIndex = () => {
    if (indexing || pendingIndex.length === 0 || !isOn() || isPaused()) {
      return;
    }
    const batch = pendingIndex.splice(0, INDEX_BATCH_MAX);
    indexing = indexRows(batch)
      .catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "screen_words_index" });
      })
      .finally(() => {
        indexing = undefined;
        if (pendingIndex.length > 0 && isOn() && !isPaused()) {
          scheduleIndex();
        }
      });
  };

  const scheduleIndex = () => {
    if (indexTimer !== undefined || indexing) {
      return;
    }
    indexTimer = setTimeout(() => {
      indexTimer = undefined;
      drainIndex();
    }, INDEX_COALESCE_MS);
  };

  const enqueueIndex = (row: ScreenWordRow) => {
    if (pendingIndex.length >= INDEX_BATCH_MAX * 4) {
      pendingIndex.shift();
    }
    pendingIndex.push(row);
    scheduleIndex();
  };

  const stopIndexing = () => {
    if (indexTimer !== undefined) {
      clearTimeout(indexTimer);
      indexTimer = undefined;
    }
    pendingIndex.length = 0;
  };

  const keepLook =
    keep ??
    ((look: ScreenLook, leftOut: readonly string[]) =>
      keepScreenWords(look, {
        leftOut,
        now: clock(),
        onKept: enqueueIndex,
      }));

  const failed = (error: unknown) => {
    trouble = new Error(errorOf(error).error);
  };

  const hear = async (heard: Helper) => {
    try {
      for await (const line of linesFrom(heard.proc.stdout, { tail: false })) {
        if (heard.isOff) continue;
        const said = HelperLine.parse(JSON.parse(line));
        if ("state" in said) {
          hasWatched = said.state === "watching";
          const why = STATE_TROUBLE[said.state];
          const missing = STATE_MISSES[said.state];
          trouble =
            why === undefined
              ? undefined
              : missing === undefined
                ? new Error(why)
                : new MissingSetupError(why, missing);
        } else if (isOn() && !isPaused()) {
          hasWatched = true;
          keepLook(said, appsLeftOut(excluded()));
        }
      }
    } catch (error) {
      failed(error);
      heard.proc.kill();
    }
    const code = await heard.proc.exited;
    if (code !== 0 && !heard.isOff) {
      trouble ??= new Error(`the screen helper ended (${code})`);
    }
    helper = undefined;
    // Told to leave, not failed: the next one starts at once.
    endedAt = heard.isOff ? Number.NEGATIVE_INFINITY : now();
  };

  /** Ends its input, which it leaves on, and kills it when it is still there a moment later. */
  const turnOff = (off: Helper) => {
    if (off.isOff) {
      return;
    }
    off.isOff = true;
    void off.proc.stdin.end();
    const kill = setTimeout(() => off.proc.kill("SIGKILL"), LEAVES_WITHIN_MS);
    void off.proc.exited.then(() => {
      clearTimeout(kill);
    });
  };

  const start = () => {
    hasWatched = false;
    const leftOut = appsLeftOut(excluded());
    const proc = Bun.spawn([...command(), ...leftOut], {
      env: allowlistEnv(["HOME", "SystemRoot", "TMPDIR"]),
      stderr: "inherit",
      stdin: "pipe",
      stdout: "pipe",
      windowsHide: true,
    });
    helper = { isOff: false, leftOut: JSON.stringify(leftOut), proc };
    void hear(helper);
  };

  /** One look at the settings: the helper starts, starts again or ends as they say. Settings that can't be read are Off. */
  const follow = () => {
    try {
      if (!isOn()) {
        trouble = undefined;
        hasWatched = false;
        stopIndexing();
        if (helper) {
          turnOff(helper);
        }
        return true;
      } else if (isPaused()) {
        // Live screen stream is active: pause periodic OCR and background indexing until it ends.
        stopIndexing();
        if (helper) {
          turnOff(helper);
        }
      } else if (helper) {
        if (helper.leftOut !== JSON.stringify(appsLeftOut(excluded()))) {
          turnOff(helper);
        }
      } else if (now() - endedAt >= RESTART_MS) {
        start();
      }
    } catch (error) {
      failed(error);
      endedAt = now();
      if (helper) {
        turnOff(helper);
      }
    }
    // A successful launch says nothing about permission until the helper reports.
    return hasWatched || trouble !== undefined;
  };

  const job = recordStatus
    ? supervisedJob({
        every: SECOND,
        isOn: () => {
          try {
            return isOn();
          } catch {
            return true;
          }
        },
        isQuietWhileFailing: true,
        name: "screen-words",
        run: () => {
          if (trouble !== undefined) {
            throw trouble;
          }
        },
      })
    : {
        run: () => Promise.resolve(),
      };

  return {
    async run(signal: AbortSignal) {
      while (!signal.aborted) {
        if (follow()) await job.run();
        await Bun.sleep(SECOND);
      }
      stopIndexing();
      const last = helper;
      if (last) {
        turnOff(last);
        await last.proc.exited;
      }
      await indexing;
    },
    /** One turn of the loop, for a test. */
    tick() {
      return follow() ? job.run() : Promise.resolve();
    },
  };
}
