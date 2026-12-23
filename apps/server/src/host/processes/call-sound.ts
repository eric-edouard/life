import { join } from "node:path";

import { SECOND } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR } from "../../core/platform";
import { allowlistEnv } from "../../core/proc";
import { settings } from "../../core/settings";
import { writeVoiceServer } from "../../voice-server/voice-server-call";
import { supervisedJob } from "../health/job-status";
import { hostPlatform } from "../platform/host-platform";
import type { CallBatch, CallSpool } from "./call-sound-spool";
import { hasCallSoundToSend, openCallSpool } from "./call-sound-spool";

// The owner's calls on this computer, both sides, for the voice server to transcribe like any recording
// (plan/2026-12-22-computer-reaches-you.md, "Sound"). Off until the owner turns `voice.listensToCalls` on: until then no
// helper starts, so nothing records and the computer asks nothing. On, one native helper, `life-listen`
// (apps/mac/Sources/LifeListen; on Windows apps/windows-screen/src/listen, which writes the same frames), waits for another app to use the microphone and the speakers at once, and writes the
// call's pages here; this process keeps them on disk, sends them with Life's token and deletes them on the voice
// server's 200. The helper gets no token and no network.
// Privacy: sound goes to the owner's own voice server on this computer alone; from there it is transcribed as the
// Pendant's is (`voice.transcriber` says where). Turn the setting off to stop.

const DIR = join(MACHINE_DIR, "call-sound");
const EVERY_MS = 15 * SECOND;
/** How long a helper that ended waits before it starts again. */
const RESTART_MS = 5 * SECOND;
/** How long a helper told to leave has before it is killed. */
const LEAVES_WITHIN_MS = 3 * SECOND;

/** What the helper writes: a length (4 bytes, big-endian, of what follows), a kind, its content. */
const HEAD = 5;
const FRAME_BYTES = 1024 * 1024;
/** A page: when it plays (8 bytes, big-endian, epoch ms), then its packets (`computer` codec). */
const PAGE = 1;
/** One of `HELPER_STATES`, in words. */
const STATE = 2;
/** `waiting` for a call, `listening` to one, `no-microphone` or `no-speakers` (a call, but that side of it is not heard) or `not-allowed` (the computer refuses Life its sound; on the Mac, a microphone he refused leaves the other side of the call). */
const HELPER_STATES = [
  "waiting",
  "listening",
  "no-microphone",
  "no-speakers",
  "not-allowed",
] as const;
type HelperState = (typeof HELPER_STATES)[number];

const listensToCalls = () => settings().voice?.listensToCalls === true;
/** Whether a host keeps this process (`supervised`): listening is on, or pages of a call heard before still have to go. */
export const wantsCallSound = (dir = DIR) =>
  listensToCalls() || hasCallSoundToSend(dir);

/** The helper's output, read as it comes: each page and state, however it is cut into chunks; throws on anything else. */
export async function readCallFrames(
  output: ReadableStream<Uint8Array>,
  on: {
    page: (startMs: number, bytes: Uint8Array) => void;
    state: (state: HelperState) => void;
  }
) {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of output) {
    rest = Buffer.concat([rest, chunk]);
    while (rest.length >= HEAD) {
      const length = rest.readUInt32BE(0);
      if (length < 1 || length > FRAME_BYTES) {
        throw new Error("life-listen wrote a frame Life can't read");
      }
      if (rest.length < 4 + length) {
        break;
      }
      const content = rest.subarray(HEAD, 4 + length);
      const state = HELPER_STATES.find((s) => s === content.toString("utf8"));
      if (rest[4] === PAGE && content.length > 8) {
        on.page(Number(content.readBigUInt64BE(0)), content.subarray(8));
      } else if (rest[4] === STATE && state) {
        on.state(state);
      } else {
        throw new Error("life-listen wrote a frame Life can't read");
      }
      rest = rest.subarray(4 + length);
    }
  }
}

/** One batch to the voice server, exactly as kept: the same pages sent twice are stored once. */
const uploadBatch = async ({ firstPage, pages, source }: CallBatch) => {
  const bytes = Buffer.concat(pages.map((p) => p.bytes));
  const body = new FormData();
  body.set(
    "metadata",
    JSON.stringify({
      codec: "computer",
      pages: pages.map((p) => ({
        index: p.index,
        length: p.bytes.length,
        startMs: p.startMs,
      })),
      sha256: sha256Hex(bytes),
    })
  );
  body.set("pages", new Blob([bytes]));
  await writeVoiceServer({
    body,
    method: "PUT",
    path: `/sources/${source}/pages/${firstPage}`,
  });
};

/** The voice server holds other sound at these pages. */
const isConflict = (error: unknown) =>
  error instanceof Error && "status" in error && error.status === 409;

/** Sends every page waiting, oldest first; a failure throws and keeps them all for the next pass. */
export async function sendCallSound(spool: CallSpool, upload = uploadBatch) {
  let batch = spool.batch();
  let renewed = false;
  while (batch) {
    try {
      await upload(batch);
      spool.confirm(batch);
    } catch (error) {
      if (renewed || !isConflict(error)) {
        throw error;
      }
      renewed = true;
      spool.renewSource();
    }
    batch = spool.batch();
  }
}

const helperCommand = () => {
  const helper = hostPlatform.callListener();
  return helper === undefined ? undefined : [helper];
};

/** What each state of the helper keeps from being kept, in the job's words. */
const STATE_TROUBLE: Partial<Record<HelperState, string>> = {
  "no-microphone":
    "Life can't hear the owner's side of calls: no sound comes from the microphone. Check that it isn't muted, and that this computer's privacy settings let Life use it",
  "no-speakers":
    "Life can't hear the other side of calls: what this computer plays can't be recorded",
  "not-allowed": hostPlatform.callsNotAllowed,
};

interface Helper {
  /** He turned listening off: nothing more of it is kept. */
  isOff: boolean;
  proc: Bun.Subprocess<"pipe", "pipe", "inherit">;
}

/**
 * Listens and sends until stopped. `listen` follows the setting every second in a loop of its own, so Off stops the sound at
 * once whatever an upload is waiting for; the sending pass runs beside it. The job status says what keeps a call from
 * being kept: no permission, no microphone, a full spool or disk, the voice server away.
 */
export function callSound({
  command = helperCommand,
  dir = DIR,
  isOn = listensToCalls,
  limit,
  now = () => performance.now(),
  upload,
}: {
  command?: () => string[] | undefined;
  dir?: string;
  isOn?: () => boolean;
  limit?: number;
  now?: () => number;
  upload?: (batch: CallBatch) => Promise<void>;
} = {}) {
  const spool = openCallSpool(dir, limit);
  let helper: Helper | undefined;
  let endedAt = Number.NEGATIVE_INFINITY;
  let state: HelperState = "waiting";
  /** Why the helper is not running, or its last page was not kept. */
  let helperTrouble: string | undefined;
  let pageTrouble: string | undefined;

  /** Says why in the job status, and once in the log however often it is tried again. */
  const failHelper = (error: unknown) => {
    const why = errorOf(error);
    if (helperTrouble !== why.error) {
      log("run.error", { ...why, step: "call-sound" });
    }
    helperTrouble = why.error;
  };

  const keep = (startMs: number, bytes: Uint8Array) => {
    helperTrouble = undefined;
    try {
      pageTrouble = spool.add(startMs, bytes)
        ? undefined
        : "the calls waiting for the voice server fill their space: new ones are not kept";
    } catch (error) {
      // The helper goes on: started again it would only fail again.
      pageTrouble = `this computer's disk takes no more, new calls are not kept: ${errorOf(error).error}`;
    }
  };

  const hear = async (heard: Helper) => {
    try {
      await readCallFrames(heard.proc.stdout, {
        page: (startMs, bytes) => {
          if (!heard.isOff && isOn()) {
            keep(startMs, bytes);
          }
        },
        state: (next) => {
          helperTrouble = undefined;
          // A side not heard on the last call stays said until one is: hanging up mends nothing.
          if (next !== "waiting" || STATE_TROUBLE[state] === undefined) {
            state = next;
          }
        },
      });
    } catch (error) {
      failHelper(error);
      heard.proc.kill();
    }
    await heard.proc.exited;
    helper = undefined;
    endedAt = now();
  };

  const start = () => {
    const cmd = command();
    if (!cmd) {
      throw new Error("no listener: this Life was not installed as an app");
    }
    // Its input is its life: Life gone or done with it, the input ends and it leaves.
    const proc = Bun.spawn(cmd, {
      env: allowlistEnv(["HOME", "SystemRoot", "TMPDIR"]),
      stderr: "inherit",
      stdin: "pipe",
      stdout: "pipe",
      windowsHide: true,
    });
    helper = { isOff: false, proc };
    state = "waiting";
    void hear(helper);
  };

  /** Ends the helper's input, and the helper itself when it is still there a moment later. */
  const turnOff = (off: Helper) => {
    off.isOff = true;
    void off.proc.stdin.end();
    const kill = setTimeout(() => {
      off.proc.kill("SIGKILL");
    }, LEAVES_WITHIN_MS);
    void off.proc.exited.then(() => {
      clearTimeout(kill);
    });
  };

  /** One look at the setting: the helper starts or ends as it says. A setting that can't be read is Off. */
  const listen = () => {
    try {
      if (!isOn()) {
        helperTrouble = undefined;
        pageTrouble = undefined;
        if (helper && !helper.isOff) {
          turnOff(helper);
        }
      } else if (!helper && now() - endedAt >= RESTART_MS) {
        start();
      }
    } catch (error) {
      failHelper(error);
      endedAt = now();
      if (helper && !helper.isOff) {
        turnOff(helper);
      }
    }
  };

  const job = supervisedJob({
    every: EVERY_MS,
    isQuietWhileFailing: true,
    name: "call-sound",
    run: async () => {
      let sending: Error | undefined;
      try {
        await sendCallSound(spool, upload);
      } catch (error) {
        sending = error instanceof Error ? error : new Error(String(error));
      }
      const trouble =
        helperTrouble ??
        pageTrouble ??
        (isOn() ? STATE_TROUBLE[state] : undefined);
      // A call not heard now is lost; one not sent yet waits.
      if (trouble !== undefined) {
        throw new Error(trouble);
      }
      if (sending !== undefined) {
        throw sending;
      }
    },
  });
  const tick = () => {
    listen();
    return job.run();
  };
  return {
    /** Both loops, until `signal` (for good without one). */
    async run(signal?: AbortSignal) {
      const isRunning = () => signal?.aborted !== true;
      const listening = async () => {
        while (isRunning()) {
          listen();
          await Bun.sleep(SECOND);
        }
      };
      const sending = async () => {
        while (isRunning()) {
          await job.run();
          await Bun.sleep(EVERY_MS);
        }
      };
      await Promise.all([listening(), sending()]);
    },
    /** Ends the helper and waits for what it had left to write. */
    async stop() {
      const last = helper?.proc;
      void last?.stdin.end();
      await last?.exited;
    },
    tick,
  };
}

/** The supervised process (`life call-sound`), for good. */
export const runCallSound = () => callSound().run();
