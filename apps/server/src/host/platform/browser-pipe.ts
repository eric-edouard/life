import type { ChildProcess } from "node:child_process";
import { Readable, Writable } from "node:stream";

import { z } from "zod";

// A browser Life signs in with, driven over its own pipe (`--remote-debugging-pipe` on descriptors 3 and 4), never a port:
// no other program can attach. The browser closes by itself once the pipe is gone.

/** One DevTools call over the browser's pipe, refused after `callMs` (15 s unless said). */
export type Send = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
  callMs?: number
) => Promise<unknown>;

export type Listen = (
  method: string,
  listener: (params: unknown, sessionId?: string) => void
) => () => void;

const CALL_MS = 15_000;
const DEBUG_OUT_FD = 3;
const DEBUG_IN_FD = 4;

const Message = z.object({
  error: z.object({ message: z.string() }).optional(),
  id: z.number().optional(),
  result: z.unknown().optional(),
});
type Message = z.infer<typeof Message>;

const Event = z.object({
  method: z.string(),
  params: z.unknown(),
  sessionId: z.string().optional(),
});

const Targets = z.object({
  targetInfos: z.array(z.object({ targetId: z.string(), type: z.string() })),
});
const Attached = z.object({ sessionId: z.string() });

/** Chrome's frames in `buffer`, cut at each NUL, and what is left after the last. */
const framesOf = (buffer: Buffer): { frames: string[]; rest: Buffer } => {
  const frames: string[] = [];
  let offset = 0;
  let at = buffer.indexOf(0, offset);
  while (at !== -1) {
    frames.push(buffer.subarray(offset, at).toString("utf8"));
    offset = at + 1;
    at = buffer.indexOf(0, offset);
  }
  return { frames, rest: buffer.subarray(offset) };
};

/** A frame read as JSON, or undefined when it is not: a bad frame is dropped, never thrown in the pipe's handler. */
const parsedOf = (frame: string): unknown => {
  try {
    return JSON.parse(frame);
  } catch {
    return undefined;
  }
};

/** Calls over the pipe `out`, each answered through `waiting` or refused after `callMs`, refused at once when Chrome is gone. */
const senderOf = (
  out: Writable,
  waiting: Map<number, (m: Message) => void>,
  isGone: () => boolean
): Send => {
  let next = 0;
  return (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
    callMs = CALL_MS
  ): Promise<unknown> =>
    new Promise<unknown>((resolve, reject) => {
      if (isGone()) {
        reject(new Error("Chrome closed"));
        return;
      }
      next += 1;
      const id = next;
      const timer = setTimeout((): void => {
        waiting.delete(id);
        reject(new Error(`${method} timed out`));
      }, callMs);
      waiting.set(id, (m: Message): void => {
        clearTimeout(timer);
        if (m.error) {
          reject(new Error(`${method}: ${m.error.message}`));
        } else {
          resolve(m.result ?? {});
        }
      });
      const session = sessionId === undefined ? {} : { sessionId };
      out.write(`${JSON.stringify({ id, method, params, ...session })}\0`);
    });
};

/** One CDP connection over Chrome's pipe: calls (each bounded) and events, refused once Chrome is gone. */
export const pipeOf = (
  proc: {
    on: (event: "error" | "exit", listener: () => void) => unknown;
    stdio: ChildProcess["stdio"];
  },
  isGone: () => boolean
): { listen: Listen; send: Send } => {
  const out = proc.stdio[DEBUG_OUT_FD];
  const inp = proc.stdio[DEBUG_IN_FD];
  if (!(out instanceof Writable && inp instanceof Readable)) {
    throw new Error("Chrome's pipe did not open");
  }
  let rest: Buffer = Buffer.alloc(0);
  const waiting = new Map<number, (m: Message) => void>();
  const listeners = new Map<
    string,
    Set<(params: unknown, sessionId?: string) => void>
  >();
  const closeAll = (): void => {
    for (const settle of waiting.values()) {
      settle({ error: { message: "Chrome closed" } });
    }
    waiting.clear();
  };
  const take = (frame: string): void => {
    const raw = parsedOf(frame);
    const event = Event.safeParse(raw);
    if (event.success) {
      const registered = listeners.get(event.data.method);
      if (registered !== undefined) {
        for (const fn of [...registered]) {
          try {
            fn(event.data.params, event.data.sessionId);
          } catch {
            // A listener never throws into the pipe's handler.
          }
        }
      }
      return;
    }
    const m = Message.safeParse(raw);
    const id = m.success ? m.data.id : undefined;
    if (m.success && id !== undefined) {
      waiting.get(id)?.(m.data);
      waiting.delete(id);
    }
  };
  inp.on("data", (chunk: Buffer): void => {
    const { frames, rest: left } = framesOf(
      rest.length === 0 ? chunk : Buffer.concat([rest, chunk])
    );
    rest = left.length === 0 ? Buffer.alloc(0) : Buffer.from(left);
    for (const frame of frames) {
      take(frame);
    }
  });
  inp.on("error", closeAll);
  out.on("error", closeAll);
  proc.on("exit", closeAll);
  proc.on("error", closeAll);
  const send = senderOf(out, waiting, isGone);
  const listen: Listen = (
    method: string,
    listener: (params: unknown, sessionId?: string) => void
  ): (() => void) => {
    let set = listeners.get(method);
    if (set === undefined) {
      set = new Set();
      listeners.set(method, set);
    }
    set.add(listener);
    return (): void => {
      set.delete(listener);
      if (set.size === 0) {
        listeners.delete(method);
      }
    };
  };
  return { listen, send };
};

/** Attaches to Chrome's one page over its pipe: its session and its main frame's id. */
export const attachToPage = async (
  send: Send
): Promise<{ frameId: string; sessionId: string }> => {
  const { targetInfos } = Targets.parse(await send("Target.getTargets", {}));
  const page = targetInfos.find(
    (t: { type: string }): boolean => t.type === "page"
  );
  if (!page) {
    throw new Error("Chrome opened no page");
  }
  const { sessionId } = Attached.parse(
    await send("Target.attachToTarget", {
      flatten: true,
      targetId: page.targetId,
    })
  );
  await send("Page.enable", {}, sessionId);
  return { frameId: page.targetId, sessionId };
};
