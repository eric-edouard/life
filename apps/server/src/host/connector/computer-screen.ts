// His computer's screen on his phone (plan/2026-12-22-computer-reaches-you.md, C1; his "full on, full permission" of
// 22 Dec 2026). A view runs one native helper, `life-screen` (apps/mac/Sources/LifeScreen; on Windows
// apps/windows-screen, which speaks the same frames and lines), a child of Life.app so the
// Screen Recording and Accessibility grants are Life.app's: its pictures go to the phone as they come, and the phone's
// numbered batches (acknowledgements, clicks, keys) go to its stdin. One view at a time, and every way it ends (`ViewEnd`)
// ends the helper, which lets go of every held button first. Nothing seen or typed is stored or logged.
// Settings > Computer's picture is a still (`still`): one small picture from a helper run of its own, never a view.

import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { held, releasePath, takeOwned } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { allowlistEnv, exec } from "../../core/proc";
import { isScreenOnPhone } from "../../core/settings";
import { recordOwnerChange } from "../health/owner-changes";
import { fillCard, isBrowserHis } from "../platform/browser-sessions";
import { CardPart } from "../platform/card-field";
import { hostPlatform } from "../platform/host-platform";
import type { ComputerClipboardRead } from "../platform/screen-clipboard";
import { CLIPBOARD_MAX_BYTES } from "../platform/screen-clipboard";
import { isPairedClient } from "./oauth-store";

/** Why a view ended, as the phone reads it in the stream's last frame. */
const VIEW_ENDS = [
  "another",
  "closed",
  "expired",
  "failed",
  "locked",
  "no-display",
  "off",
  "permission",
  "revoked",
  "stopped",
  "unsupported",
] as const;
const ViewEnd = z.enum(VIEW_ENDS);
export type ViewEnd = z.infer<typeof ViewEnd>;

/** A frame: its length (4 bytes, big endian, of what follows), its kind (1 byte), its content. */
const HEAD = 5;
/** Kinds the host reads; the others (the screen's shape, a picture's format) pass as they came. */
const KEY_PICTURE = 3;
const PICTURE = 4;
const END = 5;
/** The helper's one answer to `still`: a small JPEG. */
const STILL = 7;
/** The largest frame taken from the helper: a whole picture is far under it. */
const FRAME_BYTES = 4 * 1024 * 1024;
/** What may wait for the phone's acknowledgement before the view is given up: the helper holds back long before. */
const UNACKNOWLEDGED_BYTES = 8 * 1024 * 1024;

const FRACTION = z.number().min(0).max(1);
const MODIFIERS = z
  .array(z.enum(["command", "control", "option", "shift"]))
  .max(4)
  .optional();
const SCROLL = z.number().int().min(-4000).max(4000);
/** One thing his hand did, at a place on the display as fractions of its width and height. */
const ScreenInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), x: FRACTION, y: FRACTION }).strict(),
  z
    .object({
      button: z.enum(["left", "right"]),
      clicks: z.number().int().min(1).max(3),
      isDown: z.boolean(),
      kind: z.literal("button"),
      modifiers: MODIFIERS,
      x: FRACTION,
      y: FRACTION,
    })
    .strict(),
  z
    .object({
      dx: SCROLL,
      dy: SCROLL,
      kind: z.literal("scroll"),
      x: FRACTION,
      y: FRACTION,
    })
    .strict(),
  z
    .object({ kind: z.literal("text"), text: z.string().min(1).max(2000) })
    .strict(),
  z
    .object({
      key: z.union([
        z.enum([
          "delete",
          "down",
          "end",
          "escape",
          "home",
          "left",
          "pageDown",
          "pageUp",
          "return",
          "right",
          "space",
          "tab",
          "up",
        ]),
        z.string().length(1),
      ]),
      kind: z.literal("key"),
      modifiers: MODIFIERS,
    })
    .strict(),
]);

const DISPLAY = z.number().int().min(0).max(0xff_ff_ff_ff);
const PHONE_SCREEN = z
  .object({
    height: z.number().int().min(640).max(1440),
    width: z.number().int().min(360).max(720),
  })
  .strict();
/** One batch from his phone: numbered from 1, one in flight at a time. */
export const ScreenBatch = z
  .object({
    /** The last picture the phone took. */
    ack: z.number().int().min(0).optional(),
    batch: z.number().int().min(1),
    /** The display the inputs were made on: the helper drops them when it shows another. */
    display: DISPLAY.optional(),
    /** He closed the viewer: taken whatever its number. */
    end: z.literal(true).optional(),
    inputs: z.array(ScreenInput).max(64).optional(),
    /** Requests a temporary portrait virtual display sized for the iPhone (macOS only). */
    phoneScreen: PHONE_SCREEN.optional(),
    /** The phone lost its picture: the next one is whole. */
    refresh: z.literal(true).optional(),
    showDisplay: DISPLAY.optional(),
    view: z.string().max(64),
  })
  .strict();
export type ScreenBatch = z.infer<typeof ScreenBatch>;
/** What became of a batch: a `repeated` one acted already, one `out-of-order` never acts. */
export type BatchTaken =
  | "no-view"
  | "out-of-order"
  | "repeated"
  | "taken"
  | "unsupported";

export const ScreenClipboardWrite = z
  .object({
    text: z.string(),
    view: z.string().max(64),
  })
  .strict();
export type ScreenClipboardWrite = z.infer<typeof ScreenClipboardWrite>;
/** `POST /computer-screen/card`: his card for the page on the view he has open, or one part of it for the field he tapped. */
export const ScreenCard = z
  .object({
    isTapped: z.literal(true).optional(),
    parts: z.array(CardPart).min(1).max(4),
    view: z.string().max(64),
  })
  .strict()
  .refine(
    ({ isTapped, parts }) =>
      new Set(parts.map((p) => p.part)).size === parts.length &&
      (isTapped !== true || parts.length === 1)
  );
export type ScreenCard = z.infer<typeof ScreenCard>;
/** The parts the page then holds, or why the view is no longer his. */
export type CardOutcome = CardPart["part"][] | "no-view" | ViewEnd;
export type ClipboardWriteOutcome =
  | "empty"
  | "no-view"
  | "ok"
  | "too-large"
  | ViewEnd;
export type ClipboardReadOutcome = ComputerClipboardRead | "no-view" | ViewEnd;

const frameOf = (kind: number, content: Uint8Array) => {
  const head = Buffer.alloc(HEAD);
  head.writeUInt32BE(content.length + 1);
  head[4] = kind;
  return Buffer.concat([head, content]);
};
const endFrame = (why: ViewEnd) =>
  frameOf(END, Buffer.from(JSON.stringify({ why })));

/** The helper's output cut into whole frames; throws on one too large. What a killed helper leaves cut is dropped. */
async function* framesOf(output: AsyncIterable<Uint8Array>) {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of output) {
    rest = Buffer.concat([rest, chunk]);
    while (rest.length >= HEAD) {
      const size = 4 + rest.readUInt32BE();
      if (size < HEAD || size > FRAME_BYTES) {
        throw new Error(`life-screen sent a frame of ${size} bytes`);
      }
      if (rest.length < size) {
        break;
      }
      yield rest.subarray(0, size);
      rest = rest.subarray(size);
    }
  }
}

const endOf = (frame: Buffer): ViewEnd => {
  try {
    return z
      .object({ why: ViewEnd })
      .parse(JSON.parse(frame.subarray(HEAD).toString())).why;
  } catch {
    return "failed";
  }
};

/** Cross-process lockfile held while `life-screen stream` is active so `remember-screen` pauses periodic OCR. */
export const SCREEN_STREAM_LOCK = join(LIFE_STATE_DIR, "screen-stream.lock");

/** Whether a live screen stream currently holds the cross-process lockfile. */
export const isScreenStreamActive = (lockPath = SCREEN_STREAM_LOCK) =>
  held(lockPath) !== null;

export interface ComputerScreenDeps {
  /** The longest a clipboard read or write helper may take. */
  clipboardMs: number;
  /** The helper and its first words; undefined where there is none. */
  command: () => string[] | undefined;
  /** Runs `check` every `ms` until the returned stop. */
  every: (ms: number, check: () => void) => () => void;
  fillCard: typeof fillCard;
  /** The host ends a view that shows pictures after this long without a word from the phone. */
  hearEveryMs: number;
  isBrowserHis: () => boolean;
  isLocked: () => Promise<boolean | null>;
  /** His switch in Settings (`host.screenOnPhone`): off until he turns it on. */
  isOn: () => boolean;
  isPaired: (clientId: string) => boolean;
  /** Milliseconds that only go forward. */
  now: () => number;
  readClipboard?: (
    command: string[],
    timeoutMs: number
  ) => Promise<ComputerClipboardRead | "failed">;
  record: (what: string) => void;
  /** The longest one still may take: the helper is killed past it. */
  stillMs: number;
  /** Cross-process lockfile path held while a live stream is active. */
  streamLockPath: string;
  /** Whether this host supports temporary portrait virtual displays (macOS only). */
  supportsPhoneScreen: boolean;
  writeClipboard?: (
    command: string[],
    text: string,
    timeoutMs: number
  ) => Promise<"empty" | "failed" | "ok" | "too-large">;
}

const helperCommand = () => {
  const helper = hostPlatform.screenHelper();
  return helper === undefined ? undefined : [helper];
};

const DEPS: ComputerScreenDeps = {
  clipboardMs: 5000,
  command: helperCommand,
  every: (ms, check) => {
    const timer = setInterval(check, ms);
    return () => clearInterval(timer);
  },
  fillCard,
  hearEveryMs: 10_000,
  isBrowserHis,
  isLocked: hostPlatform.readIsLocked,
  isOn: isScreenOnPhone,
  isPaired: isPairedClient,
  now: () => performance.now(),
  readClipboard: hostPlatform.screenClipboard.read,
  record: (what) =>
    recordOwnerChange({
      act: "host",
      allowedBy: "his tap in his app",
      from: "tap",
      ref: "computer-screen",
      what,
    }),
  stillMs: 8000,
  streamLockPath: SCREEN_STREAM_LOCK,
  supportsPhoneScreen: hostPlatform.supportsPhoneScreen,
  writeClipboard: hostPlatform.screenClipboard.write,
};

/** The helper's command while his computer may be shown, else why not. */
async function readShowable(
  deps: ComputerScreenDeps
): Promise<string[] | ViewEnd> {
  if (!deps.isOn()) {
    return "off";
  }
  const command = deps.command();
  if (command === undefined) {
    return "unsupported";
  }
  // Never taken for unlocked when it can't be read.
  return (await deps.isLocked()) === false ? command : "locked";
}

const HELPER_ENV = ["HOME", "PATH", "SystemRoot", "TMPDIR", "USER"];

/** Whose view it is, and when their token ends (seconds). */
export interface Viewer {
  clientId: string;
  expiresAt?: number;
  /** Whether their phone reaches this computer with nothing in between, asked while the view lasts; the relay else. */
  isDirect?: () => boolean;
}

/** Why this phone may no longer see his computer, though its call was let in. */
const lapseOf = (
  { clientId, expiresAt }: Viewer,
  deps: ComputerScreenDeps
): ViewEnd | undefined =>
  expiresAt !== undefined && clock().getTime() >= expiresAt * 1000
    ? "expired"
    : deps.isPaired(clientId)
      ? undefined
      : "revoked";

/** One small picture of the screen as it is now, or why there is none. It wakes no display, asks for no permission. */
async function takeStill(
  deps: ComputerScreenDeps
): Promise<Uint8Array<ArrayBuffer> | ViewEnd> {
  try {
    const command = await readShowable(deps);
    if (typeof command === "string") {
      return command;
    }
    const helper = Bun.spawn([...command, "still"], {
      env: allowlistEnv(HELPER_ENV),
      killSignal: "SIGKILL",
      stderr: "inherit",
      stdin: "ignore",
      stdout: "pipe",
      timeout: deps.stillMs,
      windowsHide: true,
    });
    let still: Uint8Array<ArrayBuffer> | ViewEnd | undefined;
    for await (const frame of framesOf(helper.stdout)) {
      still =
        frame[4] === STILL
          ? new Uint8Array(frame.subarray(HEAD))
          : endOf(frame);
    }
    if (still === undefined) {
      throw new Error("life-screen left or was killed with no still");
    }
    // Turned off while it was taken: it goes nowhere.
    return deps.isOn() ? still : "off";
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "computer-screen.still" });
    return "failed";
  }
}

const VIEW_CHECK_MS = 1000;
/**
 * The longest a view waits for its helper to start, past the 11 s the view before it may take to leave (`endHelper`),
 * then for its first picture: a PC that loads its capture and encoder for the first time can take many seconds.
 */
const START_MS = 15_000;
/** How long it has to let go and leave once its input ends, then once asked, before it is killed. */
const LEAVE_MS = 1500;
/** His phone waits 8 s for his card to be typed; the last call may take 2 s more than this. */
const CARD_MS = 5500;

type Helper = Bun.Subprocess<"pipe", "pipe", "inherit">;

/** Whether `done` settles within `ms`; its own failure counts as settled. */
const isDoneWithin = async (done: Promise<unknown>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isDone = await Promise.race([
    done.then(
      () => true,
      () => true
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]);
  clearTimeout(timer);
  return isDone;
};

/** Ends the helper for sure. One that did not leave by itself may have left a button down: `life-screen release` lifts it. */
async function endHelper(helper: Helper, command: string[]) {
  try {
    await isDoneWithin(Promise.resolve(helper.stdin.end()), LEAVE_MS);
  } catch {
    // Its input is closed already.
  }
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (await isDoneWithin(helper.exited, LEAVE_MS)) {
      break;
    }
    helper.kill(signal);
  }
  await isDoneWithin(helper.exited, LEAVE_MS);
  if (helper.exitCode !== 0) {
    await exec([...command, "release"], { timeout: 5000 });
  }
}

/** One view from its opening to its helper's end. `previous` settles once the view before it let the computer go. */
function startView(
  viewer: Viewer,
  previous: Promise<void> | undefined,
  deps: ComputerScreenDeps
) {
  const { clientId } = viewer;
  const id = randomUUID();
  const opened = deps.now();
  let heard = opened;
  let last = 0;
  let end: ViewEnd | undefined;
  let helper: Helper | undefined;
  let streamLockOwner: string | null = null;
  let hasPicture = false;
  let phone: ReadableStreamDefaultController<Uint8Array> | undefined;
  /** What the helper was last told of the link: it takes the relay for granted. */
  let isDirect = false;
  /** Pictures sent and not acknowledged, oldest first. */
  let waiting: { bytes: number; seq: number }[] = [];
  const gone = Promise.withResolvers<void>();

  /** Ends the view, once: its last frame and a clean end to the phone at once, then the helper. */
  const close = (why: ViewEnd) => {
    if (end !== undefined) {
      return;
    }
    end = why;
    stopChecking();
    try {
      phone?.enqueue(endFrame(why));
      phone?.close();
    } catch {
      // The phone is gone: its stream is closed already.
    }
    void finish(why);
  };
  const finish = async (why: ViewEnd) => {
    try {
      await started;
      const command = deps.command();
      if (helper && command) {
        await endHelper(helper, command);
        const minutes = Math.round((deps.now() - opened) / 60_000);
        deps.record(
          `saw and controlled the computer from his phone for ${minutes < 1 ? "under a minute" : `${minutes} min`} (${why})`
        );
      }
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "computer-screen.end" });
    } finally {
      if (streamLockOwner !== null) {
        releasePath(deps.streamLockPath, streamLockOwner);
        streamLockOwner = null;
      }
      gone.resolve();
    }
  };

  /** One line for the helper's stdin. */
  const say = (line: object) => {
    try {
      void helper?.stdin.write(`${JSON.stringify(line)}\n`);
      // Never waited for: a helper that reads nothing holds back no one else.
      Promise.resolve(helper?.stdin.flush()).catch(() => close("failed"));
    } catch {
      close("failed");
    }
  };
  const tellPath = () => {
    const now = viewer.isDirect?.() ?? false;
    if (helper && now !== isDirect) {
      isDirect = now;
      say({ isDirect });
    }
  };

  const check = () => {
    try {
      const lapse = lapseOf(viewer, deps);
      // Before the first picture the phone has nothing to say: its silence is the computer's.
      if (deps.now() - heard > (hasPicture ? deps.hearEveryMs : START_MS)) {
        close(hasPicture ? "closed" : "failed");
      } else if (lapse) {
        close(lapse);
      } else if (!deps.isOn()) {
        close("off");
      } else {
        tellPath();
      }
    } catch (error) {
      // Sign-in state that can't be read never keeps a view open.
      log("run.error", { ...errorOf(error), step: "computer-screen.check" });
      close("failed");
    }
  };
  const stopChecking = deps.every(VIEW_CHECK_MS, check);

  const pass = (frame: Buffer) => {
    const kind = frame[4];
    if (kind === END) {
      close(endOf(frame));
      return;
    }
    if (kind === KEY_PICTURE || kind === PICTURE) {
      if (!hasPicture) {
        hasPicture = true;
        heard = deps.now();
      }
      waiting.push({ bytes: frame.length, seq: frame.readUInt32BE(HEAD) });
      if (waiting.reduce((n, w) => n + w.bytes, 0) > UNACKNOWLEDGED_BYTES) {
        close("failed");
        return;
      }
    }
    phone?.enqueue(frame);
  };

  const start = async () => {
    await previous;
    const command = await readShowable(deps);
    if (typeof command === "string") {
      close(command);
      return;
    }
    if (end !== undefined) {
      return;
    }
    streamLockOwner = takeOwned(deps.streamLockPath, "computer-screen");
    const running: Helper = Bun.spawn([...command, "stream"], {
      env: allowlistEnv(HELPER_ENV),
      stderr: "inherit",
      stdin: "pipe",
      stdout: "pipe",
      windowsHide: true,
    });
    helper = running;
    heard = deps.now();
    void follow(running);
  };
  const follow = async (running: Helper) => {
    try {
      for await (const frame of framesOf(running.stdout)) {
        // Read to its end even once the view ended: a helper whose output breaks could not leave by itself.
        if (end === undefined) {
          pass(frame);
        }
      }
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "computer-screen.pictures" });
    }
    // Out of pictures with no word of why.
    close("failed");
  };
  const started = start().catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "computer-screen.start" });
    close("failed");
  });

  const take = (batch: ScreenBatch): BatchTaken => {
    heard = deps.now();
    if (batch.end) {
      close("closed");
      return "taken";
    }
    if (batch.phoneScreen !== undefined && !deps.supportsPhoneScreen) {
      return "unsupported";
    }
    if (batch.batch !== last + 1) {
      return batch.batch <= last ? "repeated" : "out-of-order";
    }
    // The same batch arriving twice at once acts once.
    last = batch.batch;
    const { ack } = batch;
    if (ack !== undefined) {
      waiting = waiting.filter((w) => w.seq > ack);
    }
    // Before the first picture there is nothing to click.
    if (helper) {
      // A path gone back to the relay is said before the next picture it lets through.
      tellPath();
      const { batch: _, view: __, ...line } = batch;
      say(line);
    }
    return "taken";
  };

  const body = new ReadableStream<Uint8Array>({
    cancel: () => close("closed"),
    start: (controller) => {
      phone = controller;
    },
  });
  return {
    body,
    clientId,
    close,
    gone: gone.promise,
    hasEnded: () => end !== undefined,
    id,
    take,
  };
}

/** The computer's one view: a new one ends the one before it, whose helper is gone before the next starts. */
export function createComputerScreen(change: Partial<ComputerScreenDeps> = {}) {
  const deps = { ...DEPS, ...change };
  let current: ReturnType<typeof startView> | undefined;
  let stilling: ReturnType<typeof takeStill> | undefined;
  let isFillingCard = false;
  const hasActiveView = (clientId: string, viewId: string) =>
    current?.id === viewId &&
    current.clientId === clientId &&
    !current.hasEnded();

  /** Checks active view ownership, enabled switch, expiry, and pairing; returns why not or undefined. */
  const activeViewGuardOf = (
    viewer: Viewer,
    viewId: string
  ): ViewEnd | "no-view" | undefined => {
    if (!hasActiveView(viewer.clientId, viewId)) {
      return "no-view";
    }
    if (!deps.isOn()) {
      return "off";
    }
    return lapseOf(viewer, deps);
  };

  return {
    open: (viewer: Viewer) => {
      const before = current;
      before?.close("another");
      current = startView(viewer, before?.gone, deps);
      return current;
    },
    /** Reads the computer's clipboard for the phone's active view; never logs contents or stalls the video stream. */
    readClipboard: async (
      viewer: Viewer,
      viewId: string
    ): Promise<ClipboardReadOutcome> => {
      try {
        const before = activeViewGuardOf(viewer, viewId);
        if (before !== undefined) {
          return before;
        }
        const command = await readShowable(deps);
        if (typeof command === "string") {
          return command;
        }
        // Revalidate after awaiting the lock probe before dispatching to the host clipboard.
        const beforeRead = activeViewGuardOf(viewer, viewId);
        if (beforeRead !== undefined) {
          return beforeRead;
        }
        const read = deps.readClipboard ?? hostPlatform.screenClipboard.read;
        const result = await read(command, deps.clipboardMs);
        return activeViewGuardOf(viewer, viewId) ?? result;
      } catch {
        return "failed";
      }
    },
    /** Whether he has a browser of Life's to pay in, so his phone shows Fill card. */
    canFillCard: () => deps.isBrowserHis(),
    /** Types his card into that browser, while his phone shows him the screen; never logs it. */
    fillCard: async (
      viewer: Viewer,
      { isTapped, parts, view }: ScreenCard
    ): Promise<CardOutcome> => {
      // Two at once would type into each other's fields.
      if (isFillingCard) {
        return "failed";
      }
      isFillingCard = true;
      const until = deps.now() + CARD_MS;
      try {
        const command = await readShowable(deps);
        if (typeof command === "string") {
          return command;
        }
        return (
          activeViewGuardOf(viewer, view) ??
          (await deps.fillCard(
            parts,
            isTapped === true,
            () =>
              deps.now() < until &&
              activeViewGuardOf(viewer, view) === undefined
          ))
        );
      } catch (error) {
        log("run.error", {
          ...errorOf(error),
          step: "computer-screen.card",
        });
        return "failed";
      } finally {
        isFillingCard = false;
      }
    },
    /** A small picture for Settings > Computer; one is taken at a time, and an open view never hears of it. */
    still: async (viewer: Viewer) => {
      stilling ??= takeStill(deps).finally(() => {
        stilling = undefined;
      });
      const still = await stilling;
      try {
        // Revoked or run out while it was taken: this phone gets nothing.
        return lapseOf(viewer, deps) ?? still;
      } catch (error) {
        log("run.error", { ...errorOf(error), step: "computer-screen.still" });
        return "failed";
      }
    },
    /** His phone's batch, for the view it owns; `no-view` for any other view or phone. */
    take: (clientId: string, batch: ScreenBatch): BatchTaken =>
      hasActiveView(clientId, batch.view) && current
        ? current.take(batch)
        : "no-view",
    /** Writes UTF-8 text (up to 64 KB) to the computer's clipboard for the phone's active view; never logs contents. */
    writeClipboard: async (
      viewer: Viewer,
      viewId: string,
      text: string
    ): Promise<ClipboardWriteOutcome> => {
      if (text.length === 0) {
        return "empty";
      }
      if (Buffer.byteLength(text, "utf8") > CLIPBOARD_MAX_BYTES) {
        return "too-large";
      }
      try {
        const before = activeViewGuardOf(viewer, viewId);
        if (before !== undefined) {
          return before;
        }
        const command = await readShowable(deps);
        if (typeof command === "string") {
          return command;
        }
        // Revalidate after awaiting the lock probe before writing to the host clipboard.
        const beforeWrite = activeViewGuardOf(viewer, viewId);
        if (beforeWrite !== undefined) {
          return beforeWrite;
        }
        const write = deps.writeClipboard ?? hostPlatform.screenClipboard.write;
        return await write(command, text, deps.clipboardMs);
      } catch {
        return "failed";
      }
    },
  };
}
