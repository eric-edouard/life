// The server's model calls: at most CALLS_AT_ONCE run at once, the rest wait here. Reason "auth" (signed out, or the
// program isn't there) or "limit" (the subscription's limit) fails that engine's calls with MacGone, and keeps it from
// being asked again for UNABLE_MS: their runs wait. Any other failure fails its call alone.

import { clock } from "@life/server/src/core/clock";
import type {
  VoiceModelCall,
  VoiceModelOutput,
} from "@life/server/src/models/voice-model-call";
import type { Db } from "@voice/db";
import type { MacEngine } from "@voice/db/schema";

import {
  inTransaction,
  logChange,
  logged,
  record,
  switches,
} from "../store/index";
import { CALL_TIMEOUT_MS, macAnswer } from "./mac-llm";
import type {
  MacCall,
  MacLlm,
  MacRunner,
  ModelReply,
  Unable,
} from "./mac-types";
import { MacGone } from "./mac-types";

// Running more at once would only spend the subscription faster.
const CALLS_AT_ONCE = 4;
const UNABLE_MS = 10 * 60_000;

export interface ModelCalls extends MacRunner {
  able: (engine?: MacEngine) => boolean;
  state: () => MacLlm;
}

/** `run` null: this computer runs no model call (Windows, a test), and every run waits. */
export function modelCalls(
  db: Db,
  run: ((call: VoiceModelCall) => Promise<VoiceModelOutput>) | null,
  currentEngine: () => MacEngine = () => switches().engine
): ModelCalls {
  let running = 0;
  const queue: (() => void)[] = [];
  // Each engine's last auth or limit failure: a limit on one plan says nothing about the other.
  const unable = new Map<MacEngine, { reason: Unable; until: number }>();

  const unableNow = (engine: MacEngine): Unable | null => {
    const hold = unable.get(engine);
    return hold && hold.until > clock().getTime() ? hold.reason : null;
  };
  const able = (engine: MacEngine = currentEngine()) =>
    run !== null && unableNow(engine) === null;
  const markUnable = (engine: MacEngine, reason: Unable) => {
    unable.set(engine, { reason, until: clock().getTime() + UNABLE_MS });
    record(db, "mac.llm_unable", {
      engine,
      minutes: UNABLE_MS / 60_000,
      reason,
    });
    // The feed's `mac.llm` changed: wake its long polls.
    logged(db, "mac change", () =>
      inTransaction(db, (tx) => logChange(tx, "mac", "mac"))
    );
  };

  const ask = async (call: MacCall): Promise<ModelReply> => {
    const { engine, model } = call;
    // Asked again here: the engine may have failed while this call waited for its turn.
    if (run === null || !able(engine)) {
      throw new MacGone(`${engine} can't run`);
    }
    const started = performance.now();
    const reply = macAnswer(
      engine,
      await run({ ...call, timeoutMs: CALL_TIMEOUT_MS })
    );
    const ms = Math.round(performance.now() - started);
    if (reply.ok) {
      const { inputTokens, outputTokens } = reply;
      record(db, "mac.llm", { engine, inputTokens, model, ms, outputTokens });
      return reply;
    }
    // The provider's words (`detail`) stay out of the log: its reason is the class.
    const { reason } = reply;
    record(db, "mac.llm_error", { engine, model, ms, ok: false, reason });
    if (reason === "auth" || reason === "limit") {
      markUnable(engine, reason);
      throw new MacGone(`${engine} can't run: ${reason}`);
    }
    throw new Error(`the model call failed: ${reason}`);
  };

  return {
    able,
    async llm(call) {
      if (running >= CALLS_AT_ONCE) {
        await new Promise<void>((resolve) => {
          queue.push(resolve);
        });
      } else {
        running += 1;
      }
      try {
        return await ask(call);
      } finally {
        // The slot goes to the next in line, else it is free.
        const startNext = queue.shift();
        if (startNext) {
          startNext();
        } else {
          running -= 1;
        }
      }
    },
    state: () => ({ able: able(), reason: unableNow(currentEngine()) }),
  };
}
