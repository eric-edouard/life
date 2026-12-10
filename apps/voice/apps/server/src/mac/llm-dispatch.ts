// The model calls the Mac runs (mac-socket.ts carries them): at most MAC_SLOTS on the Mac at once, the rest waiting
// here, and each call's timer starting when it is sent. A timeout fails that call alone, with MacGone: the run waits,
// and resumes where it stopped. A closed socket fails the calls not sent yet; those sent stay, since the Mac keeps
// running them and answers on its next socket. An answer after its call failed still reaches the caller's `late`
// (the run keeps it for its resume). Reason "auth" (the CLI is signed out) or "limit" (the subscription's limit)
// fails that engine's calls and keeps them off the Mac for UNABLE_MS.

import { randomUUID } from "node:crypto";
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { MacEngine } from "@voice/db/schema";
import { logChange } from "../store/change-log";
import { logged } from "../store/error-reporting";
import { record } from "../store/events";
import { MAC_KILL_MS, type MacOutput, macAnswer } from "./mac-llm";
import {
  type Late,
  type MacCall,
  MacGone,
  type MacLlm,
  type ModelReply,
  type Unable,
} from "./mac-types";

// Per call from when it is sent: the Mac's kill, and a little for its word to come back.
export const LLM_TIMEOUT_MS = MAC_KILL_MS + 10_000;
// The Mac runs every call it gets; sending more at once would only spend the subscription faster.
export const MAC_SLOTS = 4;
// How long an answer to a failed call is still taken. ponytail: fixed; the Mac's own limit is
// 170 s a call, and a reconnect takes seconds.
const LATE_MS = 30 * 60_000;
const UNABLE_MS = 10 * 60_000;

interface Queued {
  call: MacCall;
  id: string;
  late: Late | undefined;
  reject: (error: Error) => void;
  resolve: (reply: ModelReply) => void;
}
interface Pending extends Queued {
  sentAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/** What the socket gives the dispatcher: whether the Mac's open socket can run `engine` (it said hello listing it,
 * and is awake), and how to send it a call (false: dropped, the socket is closing). */
export interface MacLine {
  isOnMac: (engine: MacEngine) => boolean;
  transmit: (message: Record<string, unknown>) => boolean;
}

export function llmDispatch(
  db: Db,
  line: MacLine,
  timeoutMs: number,
  currentEngine: () => MacEngine
) {
  // Calls on the Mac, and calls waiting for a slot.
  const pending = new Map<string, Pending>();
  let queue: Queued[] = [];
  // Calls that failed but may still be answered, by id.
  const lateOnes = new Map<string, { engine: MacEngine; late: Late }>();
  // Each engine's last auth or limit failure: a limit on one plan says nothing about the other.
  const unable = new Map<MacEngine, { reason: Unable; until: number }>();
  // Calls the Mac said it still runs that aren't pending here (from before a restart, or failed here
  // already): they hold its slots until they answer, or the next hello says they ended.
  let foreign = new Set<string>();

  const unableNow = (engine: MacEngine = currentEngine()): Unable | null => {
    const hold = unable.get(engine);
    return hold && hold.until > clock().getTime() ? hold.reason : null;
  };
  // On the Mac's socket and awake, and not held back by an auth or limit failure.
  const able = (engine: MacEngine = currentEngine()) =>
    line.isOnMac(engine) && unableNow(engine) === null;
  // Sends what waits while the Mac has a free slot.
  const pump = () => {
    while (pending.size + foreign.size < MAC_SLOTS) {
      const next = queue.shift();
      if (!next) {
        return;
      }
      send(next);
    }
  };
  const send = (queued: Queued) => {
    if (!able(queued.call.engine)) {
      queued.reject(new MacGone("the Mac is away"));
      return;
    }
    const { id } = queued;
    const timer = setTimeout(() => {
      record(db, "mac.llm_timeout", { id, inFlight: pending.size - 1 });
      fail(id, "no answer from the Mac");
      pump();
    }, timeoutMs);
    pending.set(id, { ...queued, sentAt: performance.now(), timer });
    if (
      !line.transmit({
        id,
        timeoutMs: MAC_KILL_MS,
        type: "llm",
        ...queued.call,
      })
    ) {
      pending.delete(id);
      clearTimeout(timer);
      queued.reject(new MacGone("the Mac's socket is closing"));
    }
  };
  // A sent call fails with MacGone; its answer may still come, for `late`.
  const fail = (id: string, why: string) => {
    const call = pending.get(id);
    if (!call) {
      return;
    }
    pending.delete(id);
    clearTimeout(call.timer);
    call.reject(new MacGone(why));
    if (call.late) {
      lateOnes.set(id, { engine: call.call.engine, late: call.late });
      setTimeout(() => lateOnes.delete(id), LATE_MS).unref();
    }
  };
  // Calls fail with MacGone (only `engine`'s when given), the sent ones too unless `sent` is
  // false: their runs wait for the Mac.
  const gone = (
    why: string,
    { engine, sent = true }: { engine?: MacEngine; sent?: boolean } = {}
  ) => {
    const hit = (c: Queued) => engine === undefined || c.call.engine === engine;
    for (const [id, call] of pending) {
      if (sent && hit(call)) {
        fail(id, why);
      }
    }
    for (const call of queue.filter(hit)) {
      call.reject(new MacGone(why));
    }
    queue = queue.filter((c) => !hit(c));
    pump();
  };
  // An answer to a call that already failed: its run keeps it when usable.
  const answerLate = (id: string, output: MacOutput) => {
    if (foreign.delete(id)) {
      pump();
    }
    const late = lateOnes.get(id);
    lateOnes.delete(id);
    const reply = late ? macAnswer(late.engine, output) : null;
    record(db, "mac.llm_late", { id, kept: Boolean(reply?.ok) });
    if (late && reply?.ok) {
      late.late(reply);
    }
  };
  // The Mac said an engine can't run (signed out, or at its limit): for UNABLE_MS.
  const markUnable = (engine: MacEngine, reason: Unable) => {
    unable.set(engine, { reason, until: clock().getTime() + UNABLE_MS });
    record(db, "mac.llm_unable", {
      engine,
      minutes: UNABLE_MS / 60_000,
      reason,
    });
    // The feed's `mac.llm` changed: wake its long polls.
    logged(db, "mac change", () =>
      db.transaction((tx) => logChange(tx, "mac", "mac"))
    );
  };

  return {
    able,
    // The Mac's answer to call `id`.
    answer(id: string, output: MacOutput) {
      const call = pending.get(id);
      if (!call) {
        return answerLate(id, output);
      }
      pending.delete(id);
      clearTimeout(call.timer);
      pump();
      const ms = Math.round(performance.now() - call.sentAt);
      const { engine, model } = call.call;
      const reply = macAnswer(engine, output);
      if (reply.ok) {
        record(db, "mac.llm", {
          engine,
          id,
          inputTokens: reply.inputTokens,
          model,
          ms,
          outputTokens: reply.outputTokens,
        });
        call.resolve(reply);
        return;
      }
      // The provider's words (`detail`) stay out of the log: its reason is the class.
      record(db, "mac.llm_error", {
        engine,
        id,
        model,
        ms,
        ok: false,
        reason: reply.reason,
      });
      if (reply.reason === "auth" || reply.reason === "limit") {
        // That engine's calls wait; the other engine's go on.
        markUnable(engine, reply.reason);
        call.reject(new MacGone(`${engine} can't run: ${reply.reason}`));
        gone(`${engine} can't run: ${reply.reason}`, { engine });
        return;
      }
      call.reject(new Error(`the Mac's model call failed: ${reply.reason}`));
    },
    // The socket closed: calls not sent yet fail; those sent stay, the Mac answers them on its next socket, or their
    // timers fail them.
    closed() {
      gone("the Mac's socket closed", { sent: false });
    },
    // A hello listed the calls the Mac still runs.
    hello(running: string[]) {
      foreign = new Set(running.filter((id) => !pending.has(id)));
    },
    // One model call on the Mac, sent when a slot is free. Rejects with MacGone when it isn't
    // able, closes, or leaves this call unanswered.
    llm(call: MacCall, late?: Late): Promise<ModelReply> {
      if (!able(call.engine)) {
        return Promise.reject(new MacGone("the Mac is away"));
      }
      return new Promise((resolve, reject) => {
        queue.push({ call, id: randomUUID(), late, reject, resolve });
        pump();
      });
    },
    llmState: (): MacLlm => ({ able: able(), reason: unableNow() }),
    // Tests only: forgets every auth or limit failure.
    resetUnable() {
      unable.clear();
    },
  };
}
