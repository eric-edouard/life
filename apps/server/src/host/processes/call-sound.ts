import { dirname, join } from "node:path";

import { SECOND } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isMac, MACHINE_DIR, permissionsHelperPath } from "../../core/platform";
import { allowlistEnv } from "../../core/proc";
import { settings } from "../../core/settings";
import { writeVoiceServer } from "../../sources/voice-server/voice-server-call";
import { supervisedJob } from "../health/job-status";
import type { CallBatch, CallSpool } from "./call-sound-spool";
import { hasCallSoundToSend, openCallSpool } from "./call-sound-spool";

// The owner's calls on this computer, both sides, for the voice server to transcribe like any recording
// (plan/2026-12-22-computer-reaches-you.md, "Sound"). Off until the owner turns `voice.listensToCalls` on: until then no
// helper starts, so nothing records and macOS asks nothing. On, one native helper, `life-listen`
// (apps/mac/Sources/LifeListen), waits for another app to use the microphone and the speakers at once, and writes the
// call's pages here; this process keeps them on disk, sends them with Life's token and deletes them on the voice
// server's 200. The helper gets no token and no network.
// Privacy: sound goes to the owner's own voice server on this computer alone; from there it is transcribed as the
// Pendant's is (`voice.transcriber` says where). Turn the setting off to stop.

const DIR = join(MACHINE_DIR, "call-sound");
const EVERY_MS = 15 * SECOND;
/** How long a helper that ended waits before it starts again. */
const RESTART_MS = 5 * SECOND;

/** What the helper writes: a length (4 bytes, big-endian, of what follows), a kind, its content. */
const HEAD = 5;
const FRAME_BYTES = 1024 * 1024;
/** A page: when it plays (8 bytes, big-endian, epoch ms), then its packets (`computer` codec). */
const PAGE = 1;
/** One of `HELPER_STATES`, in words. */
const STATE = 2;
/** `waiting` for a call, `listening` to one, or `not-allowed` (Microphone or Screen Recording is off for Life). */
const HELPER_STATES = ["waiting", "listening", "not-allowed"] as const;
type HelperState = (typeof HELPER_STATES)[number];

const listensToCalls = () => isMac && settings().voice?.listensToCalls === true;
/** Whether the host keeps this process: listening is on, or pages of a call heard before still have to go. */
export const wantsCallSound = (dir = DIR) =>
  listensToCalls() || (isMac && hasCallSoundToSend(dir));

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
  const helper = permissionsHelperPath();
  return helper === undefined
    ? undefined
    : [join(dirname(helper), "life-listen")];
};

/**
 * Listens and sends until stopped: `tick` starts or ends the helper as the setting says, then sends what waits. Its job
 * status says what keeps a call from being kept: no permission, a full spool, the voice server away.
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
  let helper: Bun.Subprocess<"pipe", "pipe", "inherit"> | undefined;
  let endedAt = Number.NEGATIVE_INFINITY;
  let state: HelperState = "waiting";
  let isFull = false;

  const hear = async (proc: Bun.Subprocess<"pipe", "pipe", "inherit">) => {
    try {
      await readCallFrames(proc.stdout, {
        page: (startMs, bytes) => {
          isFull = !spool.add(startMs, bytes);
        },
        state: (next) => {
          state = next;
        },
      });
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "call-sound" });
      proc.kill();
    }
    await proc.exited;
    helper = undefined;
    endedAt = now();
  };

  const start = (cmd: string[]) => {
    // Its input is its life: Life gone or done with it, the input ends and it leaves.
    const proc = Bun.spawn(cmd, {
      env: allowlistEnv(["HOME", "TMPDIR"]),
      stderr: "inherit",
      stdin: "pipe",
      stdout: "pipe",
    });
    helper = proc;
    state = "waiting";
    void hear(proc);
  };

  const job = supervisedJob({
    every: EVERY_MS,
    isQuietWhileFailing: true,
    name: "call-sound",
    run: async () => {
      const on = isOn();
      if (!on) {
        void helper?.stdin.end();
      } else if (!helper && now() - endedAt >= RESTART_MS) {
        const cmd = command();
        if (!cmd) {
          throw new Error("no listener: Life.app is not running Life");
        }
        start(cmd);
      }
      await sendCallSound(spool, upload);
      if (on && isFull) {
        throw new Error(
          "the calls waiting for the voice server fill their space: new ones are not kept"
        );
      }
      if (on && state === "not-allowed") {
        throw new Error(
          "Life can't hear calls: Microphone or Screen Recording is off for Life in System Settings"
        );
      }
    },
  });
  return {
    /** Ends the helper and waits for what it had left to write. */
    async stop() {
      const last = helper;
      void last?.stdin.end();
      await last?.exited;
    },
    tick: () => job.run(),
  };
}

/** The supervised process (`life call-sound`): one pass every `EVERY_MS`, for good. */
export async function runCallSound(): Promise<never> {
  const { tick } = callSound();
  for (;;) {
    await tick();
    await Bun.sleep(EVERY_MS);
  }
}
