import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { PageTurnBrowser } from "./browser-page-input";
import type {
  BrowserTurnStreamState,
  PageTurnState,
} from "./browser-page-view";
import {
  captureCrispPageJpeg,
  clampViewport,
  dialogSnapshotOf,
  ensurePageSession,
  readSessionMetadata,
  resolveActivePages,
} from "./browser-page-view";
import type { Listen } from "./browser-pipe";
import type { BrowserView, BrowserViewport } from "./browser-view";

// Adaptive binary CDP screencast stream for an open `mode: "page"` owner browser turn (`GET /browser-turn/stream`).
// Reuses Life's exact 5-byte binary frame format (`computer-screen.ts`):
//   [4-byte BE uint32 = payload.length + 1][1-byte kind][payload]
//   - Kind 1 (`STATE`): UTF-8 JSON `BrowserTurnStreamState` (emitted on open & whenever non-pixel metadata changes).
//   - Kind 2 (`FRAME`): raw JPEG bytes (`image/jpeg`, zero base64 overhead).
//   - Kind 5 (`END`):   UTF-8 JSON `{ outcome, why }` when the turn ends, card changes, or another viewer takes over.
//
// Motion uses CDP `Page.startScreencast` (`Q=40`, adaptive `maxWidth` 800 normal vs 480 slow on drain > 120 ms) with
// strictly 1-frame-in-flight `Page.screencastFrameAck` backpressure; 180 ms after motion stops, one crisp `Q=75`
// full-res `Page.captureScreenshot` + metadata refresh lands, then 0.0 KB/s idle.

/** Wire header size: 4-byte BE length (`1 + payload.length`) + 1-byte frame kind. */
const HEAD = 5;
export const BROWSER_STREAM_STATE = 1;
export const BROWSER_STREAM_FRAME = 2;
export const BROWSER_STREAM_END = 5;

const DEVICE_SCALE = 2;
const MOTION_QUALITY = 40;
const NORMAL_MAX_WIDTH = 800;
const SLOW_MAX_WIDTH = 480;
const DEFAULT_SETTLE_MS = 180;
const DEFAULT_SLOW_DRAIN_MS = 120;
const FAST_UPGRADE_STREAK = 4;
const CLOSED_WHY =
  "Checkout closed. If you pressed Pay, check your bank before trying again.";

export type BrowserStreamEndOutcome =
  | "closed"
  | "failed"
  | "solved"
  | "timedOut";

export interface BrowserTurnStream {
  readonly body: ReadableStream<Uint8Array>;
  /** Ends the stream cleanly once, emitting an `END` frame, stopping CDP screencast, and unsubscribing all listeners. */
  close: (outcome?: BrowserStreamEndOutcome, why?: string) => void;
  /** Signals that a mutating action or card fill ran on this page so metadata & crisp settle stay in sync. */
  notifyAction: (latestView?: BrowserView) => void;
  /** Resolves once `Page.stopScreencast` and listener teardown have completed. */
  readonly stopped: Promise<void>;
}

/** Browser handle required by `startBrowserTurnStream` (satisfied by `IsolatedBrowserSession`). */
export interface PageStreamBrowser extends PageTurnBrowser {
  readonly listen: Listen;
}

export interface StartBrowserTurnStreamOptions {
  browser: PageStreamBrowser;
  canFillCard: boolean;
  /** Returns true while `POST /browser-turn` or card-fill is actively driving CDP so settle waits cleanly. */
  isActionRunning?: (() => boolean) | undefined;
  /** Monotonic millisecond clock (test hook; defaults to `performance.now`). */
  now?: (() => number) | undefined;
  /** Runs once when this stream finishes closing (for detaching from the active hold). */
  onClose?: (() => void) | undefined;
  /** Settles once an earlier viewer's `Page.stopScreencast` finishes so two viewers never race CDP. */
  previousStopped?: Promise<void> | undefined;
  /** Idle settle delay after the last screencast frame (defaults to 180 ms). */
  settleMs?: number | undefined;
  signal?: AbortSignal | undefined;
  /** Drain duration threshold above which motion width adapts down to 480 px (defaults to 120 ms). */
  slowDrainMs?: number | undefined;
  state: PageTurnState;
  viewport?: BrowserViewport | undefined;
  /** Serializes CDP session attach/detach and settle captures with `POST /browser-turn` actions on the same hold. */
  withCdpLock?: (<T>(fn: () => Promise<T>) => Promise<T>) | undefined;
}

const ScreencastFrameEvent = z.object({
  data: z.string(),
  sessionId: z.number(),
});
const FrameNavigatedEvent = z.object({
  frame: z.object({ parentId: z.string().optional() }).optional(),
});

/** Encodes one binary stream frame using Life's 5-byte header (`uint32BE(payload.length + 1) + kind + payload`). */
export const encodeBrowserStreamFrame = (
  kind: number,
  payload: Uint8Array
): Buffer => {
  const head = Buffer.alloc(HEAD);
  head.writeUInt32BE(payload.length + 1);
  head[4] = kind;
  return Buffer.concat([head, payload]);
};

const jsonFrameOf = (kind: number, value: object): Buffer =>
  encodeBrowserStreamFrame(kind, Buffer.from(JSON.stringify(value), "utf8"));

/** Creates a one-shot ended stream carrying only an `END` frame (e.g. when a page turn already closed/timed out). */
export const createEndedBrowserTurnStream = (
  outcome: BrowserStreamEndOutcome,
  why: string
): BrowserTurnStream => ({
  body: new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(jsonFrameOf(BROWSER_STREAM_END, { outcome, why }));
      controller.close();
    },
  }),
  close: () => undefined,
  notifyAction: () => undefined,
  stopped: Promise.resolve(),
});

const screencastParamsOf = (
  viewport: BrowserViewport,
  profile: "normal" | "slow"
): Record<string, unknown> => {
  const cap = profile === "slow" ? SLOW_MAX_WIDTH : NORMAL_MAX_WIDTH;
  const maxWidth = Math.min(cap, viewport.width * DEVICE_SCALE);
  const maxHeight = Math.max(
    1,
    Math.round((viewport.height / viewport.width) * maxWidth)
  );
  return {
    everyNthFrame: 1,
    format: "jpeg",
    maxHeight,
    maxWidth,
    quality: MOTION_QUALITY,
  };
};

const stateOfView = (
  view: BrowserView,
  canFillCard: boolean
): BrowserTurnStreamState => ({
  // Always reflect this stream's own transport capability, never another caller's `POST /browser-turn` view.
  canFillCard,
  canGoBack: view.canGoBack ?? false,
  ...(view.dialog === undefined ? {} : { dialog: view.dialog }),
  ...(view.focusedField === undefined
    ? {}
    : { focusedField: view.focusedField }),
  generation: view.generation,
  height: view.height,
  host: view.host ?? "",
  isPopup: view.isPopup ?? false,
  isSecure: view.isSecure ?? false,
  ...(view.select === undefined ? {} : { select: view.select }),
  url: view.url ?? "",
  width: view.width,
});

const readPageMetadata = async (
  browser: PageTurnBrowser,
  state: PageTurnState,
  viewport: BrowserViewport,
  canFillCard: boolean
): Promise<
  | { hasDialog: boolean; sessionId: string; state: BrowserTurnStreamState }
  | undefined
> => {
  const resolved = await resolveActivePages(browser);
  if (resolved === undefined) {
    state.isPopup = false;
    return undefined;
  }
  state.isPopup =
    resolved.pages.length > 1 &&
    resolved.active.pageId !== resolved.pages[0]?.pageId;
  const openDialog = browser.pendingDialog();
  if (openDialog !== undefined) {
    const { picture: _, ...meta } = dialogSnapshotOf(
      state,
      resolved.active.pageId,
      viewport,
      openDialog,
      canFillCard
    );
    return {
      hasDialog: true,
      sessionId: state.activeSession?.sessionId ?? "",
      state: {
        ...meta,
        canFillCard,
        canGoBack: meta.canGoBack ?? false,
        host: meta.host ?? "",
        isPopup: state.isPopup,
        isSecure: meta.isSecure ?? false,
        url: meta.url ?? "",
      },
    };
  }
  const sessionId = await ensurePageSession(
    browser,
    state,
    resolved.active,
    viewport
  );
  return {
    hasDialog: false,
    sessionId,
    state: await readSessionMetadata(
      browser,
      sessionId,
      resolved.active.pageId,
      viewport,
      state.isPopup,
      canFillCard
    ),
  };
};

/**
 * Starts an adaptive CDP screencast stream for an open `mode: "page"` owner browser turn.
 * Guarantees `Page.stopScreencast` and full `listen` cleanup on every exit path (abort, cancel, close, error).
 */
export const startBrowserTurnStream = (
  options: StartBrowserTurnStreamOptions
): BrowserTurnStream => {
  const {
    browser,
    canFillCard,
    isActionRunning,
    onClose,
    previousStopped,
    signal,
    state,
    withCdpLock,
  } = options;
  const runLocked = <T>(fn: () => Promise<T>): Promise<T> =>
    withCdpLock === undefined ? fn() : withCdpLock(fn);
  const now = options.now ?? (() => performance.now());
  const startedAt = now();
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const slowDrainMs = options.slowDrainMs ?? DEFAULT_SLOW_DRAIN_MS;
  const viewport = clampViewport(options.viewport);

  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let ended = false;
  let framesSent = 0;
  let shotBytesSent = 0;
  const isEnded = (): boolean => ended;
  let screencastSessionId: string | undefined;
  let widthProfile: "normal" | "slow" = "normal";
  let fastStreak = 0;
  let lastStateJson: string | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let isSettling = false;
  let settlePending = false;
  let frameChain: Promise<void> = Promise.resolve();
  let pullWaiter: (() => void) | undefined;
  const unsubscribers: (() => void)[] = [];
  const stopped = Promise.withResolvers<void>();

  const releasePullWaiter = (): void => {
    const resolve = pullWaiter;
    pullWaiter = undefined;
    resolve?.();
  };

  const waitForDrain = (): Promise<void> => {
    if (
      ended ||
      controller === undefined ||
      (controller.desiredSize ?? 1) > 0
    ) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      pullWaiter = resolve;
    });
  };

  const enqueueNow = (chunk: Uint8Array): boolean => {
    if (ended || controller === undefined) {
      return false;
    }
    try {
      controller.enqueue(chunk);
      return true;
    } catch {
      // Downstream already closed or cancelled.
      return false;
    }
  };

  const enqueueFrame = (jpeg: Uint8Array): void => {
    if (enqueueNow(encodeBrowserStreamFrame(BROWSER_STREAM_FRAME, jpeg))) {
      framesSent += 1;
      shotBytesSent += jpeg.byteLength;
    }
  };

  const emitStateIfChanged = (meta: BrowserTurnStreamState): void => {
    const json = JSON.stringify(meta);
    if (json === lastStateJson) {
      return;
    }
    lastStateJson = json;
    enqueueNow(
      encodeBrowserStreamFrame(BROWSER_STREAM_STATE, Buffer.from(json, "utf8"))
    );
  };

  const clearSettle = (): void => {
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer);
      settleTimer = undefined;
    }
  };

  const stopScreencastOn = async (sid: string | undefined): Promise<void> => {
    if (sid === undefined) {
      return;
    }
    await browser
      .send("Page.stopScreencast", {}, sid)
      .catch((error: unknown): void => {
        if (!ended) {
          log("run.error", {
            ...errorOf(error),
            step: "browser-turn-stream.stop",
          });
        }
      });
  };

  const startScreencastOn = async (sid: string): Promise<void> => {
    if (isEnded() || sid.length === 0) {
      return;
    }
    if (screencastSessionId !== undefined && screencastSessionId !== sid) {
      const previousSessionId = screencastSessionId;
      screencastSessionId = undefined;
      await stopScreencastOn(previousSessionId);
    }
    if (isEnded()) {
      return;
    }
    screencastSessionId = sid;
    await browser.send(
      "Page.startScreencast",
      screencastParamsOf(viewport, widthProfile),
      sid
    );
  };

  const restartScreencastForProfile = async (sid: string): Promise<void> => {
    if (isEnded() || screencastSessionId !== sid) {
      return;
    }
    await stopScreencastOn(sid);
    if (isEnded() || screencastSessionId !== sid) {
      return;
    }
    await browser.send(
      "Page.startScreencast",
      screencastParamsOf(viewport, widthProfile),
      sid
    );
  };

  const adaptWidthProfile = async (
    drainMs: number,
    sid: string
  ): Promise<void> => {
    if (drainMs > slowDrainMs) {
      fastStreak = 0;
      if (widthProfile !== "slow") {
        widthProfile = "slow";
        await restartScreencastForProfile(sid);
      }
      return;
    }
    if (widthProfile === "slow" && drainMs <= slowDrainMs / 2) {
      fastStreak += 1;
      if (fastStreak >= FAST_UPGRADE_STREAK) {
        fastStreak = 0;
        widthProfile = "normal";
        await restartScreencastForProfile(sid);
      }
    }
  };

  const onAbort = (): void => close("closed", "");

  const close = (
    outcome: BrowserStreamEndOutcome = "closed",
    why = ""
  ): void => {
    if (ended) {
      return;
    }
    ended = true;
    clearSettle();
    for (const unsubscribe of unsubscribers.splice(0)) {
      unsubscribe();
    }
    signal?.removeEventListener("abort", onAbort);
    releasePullWaiter();
    try {
      controller?.enqueue(jsonFrameOf(BROWSER_STREAM_END, { outcome, why }));
      controller?.close();
    } catch {
      // Stream already closed or cancelled.
    }
    log("browser-turn.step", {
      action: "stream.close",
      frames: framesSent,
      mode: "page",
      outcome,
      serverMs: Math.max(0, Math.round(now() - startedAt)),
      shotBytes: shotBytesSent,
    });
    onClose?.();
    const activeSid = screencastSessionId;
    screencastSessionId = undefined;
    void stopScreencastOn(activeSid).finally(() => stopped.resolve());
  };

  const runSettle = async (): Promise<void> => {
    if (isEnded()) {
      return;
    }
    if (isActionRunning?.() === true) {
      armSettle();
      return;
    }
    if (isSettling) {
      settlePending = true;
      return;
    }
    isSettling = true;
    const sessionBefore = state.activeSession?.sessionId;
    try {
      await runLocked(async () => {
        if (isEnded() || isActionRunning?.() === true) {
          if (!isEnded()) {
            armSettle();
          }
          return;
        }
        const read = await readPageMetadata(
          browser,
          state,
          viewport,
          canFillCard
        );
        if (isEnded()) {
          return;
        }
        if (read === undefined) {
          close("closed", CLOSED_WHY);
          return;
        }
        emitStateIfChanged(read.state);
        if (read.hasDialog) {
          return;
        }
        if (read.sessionId !== screencastSessionId) {
          await startScreencastOn(read.sessionId);
        }
        const jpeg = await captureCrispPageJpeg(browser.send, read.sessionId);
        if (isEnded()) {
          return;
        }
        state.lastView = { ...read.state, picture: jpeg.toString("base64") };
        enqueueFrame(jpeg);
      });
    } catch (error: unknown) {
      if (!isEnded()) {
        // If a concurrent action switched tabs/detached the old session, re-arm settle instead of killing checkout.
        if (
          isActionRunning?.() === true ||
          state.activeSession?.sessionId !== sessionBefore
        ) {
          armSettle();
        } else {
          log("run.error", {
            ...errorOf(error),
            step: "browser-turn-stream.settle",
          });
          close("failed", CLOSED_WHY);
        }
      }
    } finally {
      isSettling = false;
      if (settlePending && !isEnded()) {
        settlePending = false;
        armSettle();
      }
    }
  };

  const armSettle = (): void => {
    if (ended) {
      return;
    }
    clearSettle();
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      void runSettle();
    }, settleMs);
    settleTimer.unref();
  };

  const handleScreencastFrame = (params: unknown, sid?: string): void => {
    if (ended || sid === undefined || sid !== screencastSessionId) {
      return;
    }
    const parsed = ScreencastFrameEvent.safeParse(params);
    if (!parsed.success) {
      return;
    }
    const { data, sessionId: frameSessionId } = parsed.data;
    armSettle();
    frameChain = frameChain.then(async () => {
      if (isEnded() || sid !== screencastSessionId) {
        return;
      }
      const jpeg = Buffer.from(data, "base64");
      const t0 = now();
      enqueueFrame(jpeg);
      await waitForDrain();
      const drainMs = now() - t0;
      if (isEnded() || sid !== screencastSessionId) {
        return;
      }
      await adaptWidthProfile(drainMs, sid).catch((error: unknown): void => {
        if (!isEnded()) {
          log("run.error", {
            ...errorOf(error),
            step: "browser-turn-stream.adapt",
          });
        }
      });
      if (isEnded() || sid !== screencastSessionId) {
        return;
      }
      await browser
        .send("Page.screencastFrameAck", { sessionId: frameSessionId }, sid)
        .catch((error: unknown): void => {
          if (!isEnded()) {
            log("run.error", {
              ...errorOf(error),
              step: "browser-turn-stream.ack",
            });
          }
        });
    });
  };

  const notifyAction = (latestView?: BrowserView): void => {
    if (ended) {
      return;
    }
    if (latestView !== undefined) {
      emitStateIfChanged(stateOfView(latestView, canFillCard));
    }
    const activeSid = state.activeSession?.sessionId;
    if (
      activeSid !== undefined &&
      activeSid !== screencastSessionId &&
      browser.pendingDialog() === undefined
    ) {
      void startScreencastOn(activeSid).catch((error: unknown): void => {
        if (!ended) {
          log("run.error", {
            ...errorOf(error),
            step: "browser-turn-stream.reattach",
          });
        }
      });
    }
    armSettle();
  };

  const isAborted = (): boolean => signal?.aborted === true;

  const start = async (): Promise<void> => {
    if (isEnded() || isAborted()) {
      close("closed", "");
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (previousStopped !== undefined) {
      await previousStopped;
    }
    if (isEnded() || isAborted()) {
      close("closed", "");
      return;
    }
    unsubscribers.push(
      browser.listen("Page.screencastFrame", handleScreencastFrame),
      browser.listen("Page.javascriptDialogOpening", () => {
        if (!isEnded()) {
          void runSettle();
        }
      }),
      browser.listen("Page.javascriptDialogClosed", () => {
        if (!isEnded()) {
          armSettle();
        }
      }),
      browser.listen("Page.frameNavigated", (params, sid) => {
        if (isEnded() || sid !== screencastSessionId) {
          return;
        }
        const nav = FrameNavigatedEvent.safeParse(params);
        if (nav.success && nav.data.frame?.parentId === undefined) {
          armSettle();
        }
      }),
      browser.listen("Target.targetCreated", () => {
        if (!isEnded()) {
          armSettle();
        }
      }),
      browser.listen("Target.targetDestroyed", () => {
        if (!isEnded()) {
          armSettle();
        }
      })
    );
    void browser
      .send("Target.setDiscoverTargets", { discover: true })
      .catch((error: unknown): void => {
        if (!ended) {
          log("run.error", {
            ...errorOf(error),
            step: "browser-turn-stream.discover",
          });
        }
      });

    await runLocked(async () => {
      if (isEnded()) {
        return;
      }
      const initial = await readPageMetadata(
        browser,
        state,
        viewport,
        canFillCard
      );
      if (isEnded()) {
        return;
      }
      if (initial === undefined) {
        close("closed", CLOSED_WHY);
        return;
      }
      emitStateIfChanged(initial.state);
      if (initial.hasDialog) {
        if (state.lastView !== undefined && state.lastView.picture.length > 0) {
          enqueueFrame(Buffer.from(state.lastView.picture, "base64"));
        }
        return;
      }
      await startScreencastOn(initial.sessionId);
      armSettle();
    });
  };

  log("browser-turn.step", {
    action: "stream.open",
    mode: "page",
    outcome: "waiting",
    serverMs: 0,
    shotBytes: 0,
  });

  const body = new ReadableStream<Uint8Array>(
    {
      cancel: () => close("closed", ""),
      pull: () => {
        releasePullWaiter();
      },
      start: (c) => {
        controller = c;
        void start().catch((error: unknown) => {
          if (!ended) {
            log("run.error", {
              ...errorOf(error),
              step: "browser-turn-stream.start",
            });
            close("failed", CLOSED_WHY);
          }
        });
      },
    },
    { highWaterMark: 1 }
  );

  return { body, close, notifyAction, stopped: stopped.promise };
};
