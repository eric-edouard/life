import { z } from "zod";

import { clock, SECOND } from "../../core/clock";
import { linesFrom } from "../../core/line-stream";
import { errorOf } from "../../core/log-line";
import { allowlistEnv } from "../../core/proc";
import { settings } from "../../core/settings";
import type { ScreenLook } from "../../sources/screen/screen-words";
import {
  appsLeftOut,
  keepScreenWords,
} from "../../sources/screen/screen-words";
import { isScreenStreamActive } from "../connector/computer-screen";
import { supervisedJob } from "../health/job-status";
import { hostPlatform } from "../platform/host-platform";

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

const HelperLine = z.union([
  z.object({ state: z.enum(HELPER_STATES) }),
  z.object({
    app: z.string(),
    appName: z.string(),
    lines: z.array(z.string()),
    title: z.string(),
  }),
]);

const remembersWords = () => settings().screen?.remembersWords === true;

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
 * Follows the setting every second until stopped, so Off ends the helper at once and drops what it says meanwhile. The
 * job status says what keeps words from being kept: no permission, no text recognition, no helper, a store that takes none.
 */
export function screenWords({
  command = helperCommand,
  excluded = () => settings().screen?.excludedApps ?? [],
  isOn = remembersWords,
  isPaused = isScreenStreamActive,
  keep = (look, leftOut) => keepScreenWords(look, { leftOut, now: clock() }),
  now = () => performance.now(),
}: {
  command?: () => string[];
  excluded?: () => readonly string[];
  isOn?: () => boolean;
  isPaused?: () => boolean;
  keep?: (look: ScreenLook, leftOut: readonly string[]) => unknown;
  now?: () => number;
} = {}) {
  let helper: Helper | undefined;
  let endedAt = Number.NEGATIVE_INFINITY;
  let trouble: string | undefined;

  const failed = (error: unknown) => {
    trouble = errorOf(error).error;
  };

  const hear = async (heard: Helper) => {
    try {
      for await (const line of linesFrom(heard.proc.stdout, { tail: false })) {
        const said = HelperLine.parse(JSON.parse(line));
        if ("state" in said) {
          trouble = STATE_TROUBLE[said.state];
        } else if (!heard.isOff && isOn() && !isPaused()) {
          keep(said, appsLeftOut(excluded()));
        }
      }
    } catch (error) {
      failed(error);
      heard.proc.kill();
    }
    const code = await heard.proc.exited;
    if (code !== 0 && !heard.isOff) {
      trouble ??= `the screen helper ended (${code})`;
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
        if (helper) {
          turnOff(helper);
        }
      } else if (isPaused()) {
        // Live screen stream is active: pause periodic OCR and resume immediately once it ends.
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
  };

  const job = supervisedJob({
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
        throw new Error(trouble);
      }
    },
  });

  return {
    async run(signal: AbortSignal) {
      while (!signal.aborted) {
        follow();
        await job.run();
        await Bun.sleep(SECOND);
      }
      const last = helper;
      if (last) {
        turnOff(last);
        await last.proc.exited;
      }
    },
    /** One turn of the loop, for a test. */
    tick() {
      follow();
      return job.run();
    },
  };
}
