import { rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { MIN, realTime, SECOND } from "../../core/clock";
import { isThere, readJson, writeJson } from "../../core/files";
import { linesFrom } from "../../core/line-stream";
import { isObject, settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import type { LinkFailure } from "./whatsapp-link-health";
import { WHATSAPP_LINK_CHOICE } from "./whatsapp-link-health";

// The supervisor holds the QR only in memory. The archive owns the device and is the only writer.
// Privacy: the helper talks only to WhatsApp, as a linked device. Pause stops it. Unlink logs out.
const session = dirname(WHATSAPP_LINK_CHOICE);
const whatsappSource = () => SOURCES.find((s) => Boolean(s.linked));
const enabled = () => {
  const name = whatsappSource()?.name;
  return name !== undefined && settings().sources.includes(name);
};
const isBridgeWriting = () => whatsappSource()?.linked?.isReplaced() ?? false;
/** Between two tries to log the replaced link out. */
const LOGOUT_AGAIN = 5 * MIN;
type Mode = "sync" | "link" | "unlink" | "pause";
type State =
  | "idle"
  | "starting"
  | "connected"
  | "retrying"
  | "failed"
  | "paused"
  | "unlinking"
  | "unlink-failed"
  | "qr";
interface Request {
  mode: Mode;
  id: number;
}

/** His Yes about the account of the bridge named `login`: no change of what the old link does. */
interface Adopt {
  login: string;
  mode: "adopt";
}

interface Peer {
  send: (msg: Request | (Omit<Request, "mode"> & Adopt)) => void;
}

export function whatsappLive(
  enable: () => Promise<void>,
  file = WHATSAPP_LINK_CHOICE,
  on = enabled,
  isReplaced = isBridgeWriting
) {
  let isLoggedOut = false;
  let logoutAt = 0;
  let peer: Peer | undefined;
  const stale = new WeakSet<Peer>();
  let id = 0;
  let busy = false;
  let qr = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const saved = readJson<string>(file);
  const clearLostChoice = () => {
    try {
      writeJson(file, "off");
    } catch {
      // Never break health checks or startup on a transient write failure.
    }
  };
  const enabledAtStart = (saved === "sync" || saved === "lost") && on();
  let lostLink = saved === "lost" && enabledAtStart;
  let syncStopped = false;
  if (saved === "lost" && !enabledAtStart) {
    clearLostChoice();
  }
  let mode: Mode = saved === "sync" && enabledAtStart ? "sync" : "pause";
  let state: State =
    mode === "sync"
      ? "starting"
      : lostLink
        ? "failed"
        : saved === "paused" || saved === "sync"
          ? "paused"
          : "idle";
  function send() {
    try {
      peer?.send({ id: ++id, mode });
    } catch {
      peer = undefined;
    }
  }
  function stop(next: State) {
    lostLink = false;
    syncStopped = false;
    clearTimeout(timer);
    mode = "pause";
    qr = "";
    state = next;
    send();
  }
  function arm(next: Exclude<Mode, "pause">) {
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        const timedOutSync = next === "sync" && mode === "sync";
        stop(next === "unlink" ? "unlink-failed" : "failed");
        syncStopped = timedOutSync;
      },
      next === "link" ? 3 * MIN : MIN
    );
    timer.unref();
  }
  function start(next: Exclude<Mode, "pause">) {
    // With no archive to run it, a link that was down is not back yet: it stays down until the archive answers.
    const isStillDown =
      next === "sync" &&
      peer === undefined &&
      (state === "retrying" || syncStopped);
    lostLink = false;
    syncStopped = false;
    mode = next;
    qr = "";
    state =
      next === "unlink" ? "unlinking" : isStillDown ? "retrying" : "starting";
    // The archive may still be waiting for its lock. Sync times out only after ready.
    if (next !== "sync" || peer !== undefined) arm(next);
    send();
  }
  function receive(value: unknown, child: Peer) {
    const wasSyncing = mode === "sync";
    try {
      handle(value, child);
    } catch {
      stop("failed");
      syncStopped = wasSyncing;
    }
  }
  function handleReady(child: Peer) {
    if (peer && peer !== child) {
      stale.add(peer);
    }
    stale.delete(child);
    peer = child;
    if (!on()) {
      if (lostLink) {
        clearLostChoice();
        stop("idle");
      } else if (mode !== "pause" && mode !== "unlink") {
        writeJson(file, "paused");
        stop("paused");
      } else {
        send();
      }
      return;
    }
    send();
    if (mode === "sync") {
      arm("sync");
    }
  }
  function handleError(reason: unknown) {
    if (mode === "sync") {
      clearTimeout(timer);
      state = "retrying";
    } else if (mode === "link" && reason === "already-linked") {
      start("sync");
    } else {
      stop(mode === "unlink" ? "unlink-failed" : "failed");
    }
  }
  function handle(value: unknown, child: Peer) {
    if (!isObject(value)) {
      return;
    }
    if (value.type === "ready") {
      handleReady(child);
      return;
    }
    if (child !== peer || value.id !== id || mode === "pause") {
      return;
    }
    qr = "";
    if (
      value.type === "qr" &&
      mode === "link" &&
      typeof value.code === "string" &&
      value.code.length <= 2048
    ) {
      state = "qr";
      qr = value.code;
    } else if (value.type === "connected" && mode !== "unlink" && on()) {
      clearTimeout(timer);
      lostLink = false;
      syncStopped = false;
      mode = "sync";
      writeJson(file, "sync");
      state = "connected";
    } else if (value.type === "unlinked") {
      isLoggedOut = isReplaced();
      const lost = mode === "sync" && on() && !isLoggedOut;
      writeJson(file, lost ? "lost" : "off");
      stop(mode === "unlink" || isLoggedOut ? "idle" : "failed");
      lostLink = lost;
    } else if (value.type === "error") {
      handleError(value.reason);
    }
  }
  return {
    receive,
    detached(child: Peer) {
      if (stale.has(child) || (peer !== undefined && peer !== child)) {
        return;
      }
      stale.add(child);
      peer = undefined;
      qr = "";
      if (mode === "sync") {
        clearTimeout(timer);
        state = "retrying";
      }
      if (mode === "link") {
        state = "starting";
      }
    },
    /** Whether the archive, which holds the device, is there to take a command. */
    hasArchive: () => peer !== undefined,
    status: () => ({ state, qr }),
    /** Hands his Yes about the account to the archive, the one process that writes its checkpoint; false with none there. */
    adopt(login: string) {
      try {
        peer?.send({ id, login, mode: "adopt" });
        return peer !== undefined;
      } catch {
        return false;
      }
    },
    /** Once the bridge writes the archive: logs the old link out and deletes its session, asked at every tick until both are done. */
    retire(now = realTime()) {
      const dir = dirname(file);
      if (busy || !isThere(dir) || !isReplaced()) {
        return;
      }
      if (isLoggedOut) {
        // The helper may still hold it for a moment: the next tick tries again.
        rmSync(dir, { force: true, recursive: true });
        return;
      }
      if (peer === undefined || mode === "unlink" || now < logoutAt) {
        return;
      }
      logoutAt = now + LOGOUT_AGAIN;
      start("unlink");
    },
    failure(): LinkFailure | undefined {
      if (isReplaced()) return undefined;
      if (!lostLink && !syncStopped && mode !== "sync") return undefined;
      if (!on()) {
        if (lostLink) {
          clearLostChoice();
          stop("idle");
        } else if (mode === "sync" || syncStopped) {
          try {
            writeJson(file, "paused");
          } catch {
            // Never break health checks on a transient write failure.
          }
          stop("paused");
        }
        return undefined;
      }
      if (lostLink) return "signed_out";
      if (state === "retrying") return "down";
      if (syncStopped) return "down_stopped";
      return undefined;
    },
    async command(action: string) {
      if (busy || isReplaced()) {
        return false;
      }
      busy = true;
      try {
        if (action === "link" || action === "sync") {
          if (
            !["idle", "failed", "paused", "retrying", "unlink-failed"].includes(
              state
            )
          ) {
            return false;
          }
          await enable();
          start(action);
        } else if (action === "pause" || action === "cancel") {
          if (action === "cancel" && mode !== "link") {
            return false;
          }
          writeJson(file, action === "cancel" ? "off" : "paused");
          stop(action === "cancel" ? "idle" : "paused");
        } else if (action === "unlink") {
          writeJson(file, "paused");
          start("unlink");
        } else {
          return false;
        }
        return true;
      } finally {
        busy = false;
      }
    },
  };
}

type Reader = (
  mode: Exclude<Mode, "pause">,
  signal: AbortSignal,
  emit: (value: unknown) => Promise<boolean | undefined>
) => Promise<void>;
const readDevice: Reader = async (mode, signal, emit) => {
  const child = Bun.spawn(
    [join(dirname(process.execPath), "whatsapp-link.exe"), mode, session],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    }
  );
  const drain = { stopped: false };
  const stop = () => {
    if (drain.stopped) {
      return;
    }
    drain.stopped = true;
    void child.stdin.end();
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    for await (const line of linesFrom(child.stdout)) {
      // Drain buffered messages even after stop. The helper confirms delivery only after our reply.
      if (line.length > 1024 * 1024) {
        throw new Error("Invalid device event");
      }
      const ack = await emit(JSON.parse(line));
      if (drain.stopped) {
        continue;
      }
      if (typeof ack === "boolean") {
        void child.stdin.write(ack ? "1" : "0");
        await child.stdin.flush();
        if (!ack) {
          stop();
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    await child.exited;
  }
};

// Serial handoff: the next helper cannot open the device store until the previous one has exited.
export function whatsappReader(
  reply: (message: object) => void,
  arrived: () => void,
  read = readDevice,
  on = enabled,
  append = (value: unknown) => whatsappSource()?.linked?.append(value) ?? false,
  adopt = (login: string) => whatsappSource()?.linked?.adopt(login)
) {
  let active: AbortController | undefined;
  let previous = Promise.resolve();
  let retry: ReturnType<typeof setTimeout> | undefined;
  function run(request: Request, delay = 5 * SECOND) {
    let retryDelay = delay;
    clearTimeout(retry);
    active?.abort();
    const { id, mode } = request;
    if (mode === "pause") {
      return;
    }
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    previous = previous.then(async () => {
      if (signal.aborted || (mode !== "unlink" && !on())) {
        return;
      }
      let reason = "";
      const outcome = {
        loggedOut: false,
        retrySync: mode === "sync",
        stopped: false,
      };
      signal.addEventListener(
        "abort",
        () => {
          outcome.stopped = true;
        },
        { once: true }
      );
      try {
        const onEvent = async (
          value: unknown
        ): Promise<boolean | undefined> => {
          if (!isObject(value)) {
            return undefined;
          }
          if (value.type === "message") {
            if (mode === "unlink" || !on()) {
              return false;
            }
            for (const attemptDelay of [0, 50, 250]) {
              if (attemptDelay) {
                await Bun.sleep(attemptDelay);
              }
              try {
                if (append(value)) {
                  arrived();
                }
                return true; // also a replay of an already stored ID
              } catch {
                // Retry a busy archive without logging private text or acknowledging the line.
              }
            }
            return false;
          }
          if (signal.aborted) {
            return undefined;
          }
          if (value.type === "unlinked") {
            outcome.loggedOut = true;
            reply({ id, type: "unlinked" });
          } else if (value.type === "connected" && mode !== "unlink") {
            outcome.retrySync = true;
            retryDelay = 5 * SECOND;
            reply({ id, type: "connected" });
          } else if (value.type === "qr" && mode === "link") {
            reply({ id, type: "qr", code: value.code });
          } else if (
            value.type === "error" &&
            value.reason === "already-linked"
          ) {
            reason = "already-linked";
          }
          return undefined;
        };
        await read(mode, signal, onEvent);
      } catch {
        // Never forward helper output, device details or private text as an error.
      }
      if (outcome.stopped || outcome.loggedOut) {
        return;
      }
      reply({ id, type: "error", reason });
      if (outcome.retrySync) {
        retry = setTimeout(() => {
          if (on()) {
            run({ id, mode: "sync" }, Math.min(2 * retryDelay, MIN));
          }
        }, retryDelay);
      }
    });
  }
  return {
    request(value: unknown) {
      if (!isObject(value) || typeof value.id !== "number") {
        return;
      }
      if (value.mode === "adopt" && typeof value.login === "string") {
        try {
          adopt(value.login);
        } catch {
          // Unwritten, the question stays on setup's page for him to answer again.
        }
        return;
      }
      const { id, mode } = value;
      if (
        mode === "sync" ||
        mode === "unlink" ||
        mode === "link" ||
        mode === "pause"
      ) {
        run({ id, mode });
      }
    },
    close() {
      clearTimeout(retry);
      active?.abort();
      return previous;
    },
  };
}

export function listenForWhatsapp(
  arrived: () => void
): (() => Promise<void>) | undefined {
  if (process.send === undefined) {
    return undefined;
  }
  const send = (message: unknown): void => {
    process.send?.(message);
  };
  const reader = whatsappReader((msg) => {
    send(msg);
  }, arrived);
  const onMessage = (message: unknown): void => {
    reader.request(message);
  };
  process.on("message", onMessage);
  send({ type: "ready" });
  return () => {
    process.off("message", onMessage);
    return reader.close();
  };
}
