import { Worker } from "node:worker_threads";

import { z } from "zod";

import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { thrownErrorOf } from "../../core/thrown-error";
import { newTraceId, recordSpan } from "../../core/trace";
import {
  PhoneMemoryHits,
  PhoneNameHit,
} from "../../memory/reads/phone-memory-hits";
import type { SearchPhases } from "../../memory/search/search";
import type { DayRange } from "../../memory/time/zone-time";
import { trackWorkerChildren } from "../../plugins/plugin-process";
import type { MatterListQuery } from "../../wire/matter-list-query";

type Reply =
  | { id: number; phases?: SearchPhases; result: string; workerMs?: number }
  | { error: string; id: number; phases?: SearchPhases; workerMs?: number };

/** Concurrent read-only workers, so parallel reads do not queue behind one slow query. */
const POOL_SIZE = 3;
/**
 * A spare worker idle this long ends: each holds its own heap and read caches, 100 to 300 MB, which this process's trim
 * (`tendHeap`) never reaches. The first stays: a cold one takes seconds to answer.
 */
const SPARE_IDLE_MS = 2 * 60_000;

interface Slot {
  /** Ends this worker once idle for `SPARE_IDLE_MS`, unless it is the one kept. */
  ending?: NodeJS.Timeout;
  pending: Map<
    number,
    {
      op: string;
      reject: (error: Error) => void;
      resolve: (value: string) => void;
      started: number;
      traceId?: string;
    }
  >;
  worker: Worker;
}

const pool: Slot[] = [];
let next = 0;

function spawnSlot(): Slot {
  // Non-AOT `--compile` flattens `import.meta.url` to the executable root (`/$bunfs/root/<name>`), while AOT and source
  // runs preserve the module's `/host/search/` directory.
  const path =
    IS_COMPILED_HELPER && !import.meta.url.includes("/host/search/")
      ? "./host/search/search-worker.ts"
      : "./search-worker.ts";
  const worker = new Worker(new URL(path, import.meta.url));
  trackWorkerChildren(worker);
  worker.unref();
  const slot: Slot = { pending: new Map(), worker };
  worker.on("message", (data: Reply) => {
    const call = slot.pending.get(data.id);
    slot.pending.delete(data.id);
    if (slot.pending.size === 0) {
      clearTimeout(slot.ending);
      slot.ending = setTimeout(endIfSpare, SPARE_IDLE_MS, slot).unref();
    }
    if (call) {
      recordSpan(call.op, performance.now() - call.started, {
        counters: {
          ...(typeof data.workerMs === "number"
            ? { workerMs: Math.round(data.workerMs * 100) / 100 }
            : {}),
          ...data.phases,
        },
        ok: !("error" in data),
        traceId: call.traceId,
      });
    }
    if ("error" in data) {
      call?.reject(new Error(data.error));
    } else {
      call?.resolve(data.result);
    }
  });
  const failed = (why: { error: string }) => {
    const idx = pool.indexOf(slot);
    if (idx !== -1) {
      pool.splice(idx, 1);
      // A search worker that cannot start names its own cause.
      log("run.error", { ...why, step: "search.worker" });
    }
    worker
      .terminate()
      .catch((error: unknown) =>
        log("run.error", { ...errorOf(error), step: "search.worker" })
      );
    for (const call of slot.pending.values()) {
      call.reject(new Error("Life's search worker stopped: read again."));
    }
    slot.pending.clear();
  };
  worker.on("error", (error) => failed(errorOf(error)));
  worker.on("exit", (code) => failed({ error: `exit ${code}` }));
  pool.push(slot);
  return slot;
}

/** Ends `slot`'s idle worker while another stays. Out of the pool first, so no read is posted to it and its exit is no failure. */
function endIfSpare(slot: Slot) {
  const at = pool.indexOf(slot);
  // 0 is the one kept; -1 stopped by itself.
  if (at < 1 || slot.pending.size > 0) {
    return;
  }
  pool.splice(at, 1);
  slot.worker
    .terminate()
    .catch((error: unknown) =>
      log("run.error", { ...errorOf(error), step: "search.worker" })
    );
}

function pickSlot(): Slot {
  const idle = pool.find((s) => s.pending.size === 0);
  if (idle) {
    return idle;
  }
  if (pool.length < POOL_SIZE) {
    return spawnSlot();
  }
  return pool.reduce((best, s) =>
    s.pending.size < best.pending.size ? s : best
  );
}

/** One read posted to a worker, its round trip logged as span `op`. */
function readInWorker(op: string, asked: object, traceId = newTraceId()) {
  const slot = pickSlot();
  next += 1;
  const id = next;
  const started = performance.now();
  return new Promise<string>((resolve, reject) => {
    slot.pending.set(id, { op, reject, resolve, started, traceId });
    try {
      slot.worker.postMessage({ ...asked, id, traceId }, []);
    } catch (e) {
      slot.pending.delete(id);
      reject(thrownErrorOf(e));
    }
  });
}

/**
 * Search's synchronous SQLite work must not occupy the gateway's event loop. A small pool of workers lets parallel
 * searches run concurrently (each worker keeps its own read caches).
 */
export const searchInWorker = (
  words: string,
  range: DayRange,
  {
    limit,
    seesScreen = false,
    traceId,
  }: { limit?: number; seesScreen?: boolean; traceId?: string } = {}
) =>
  readInWorker(
    "search.worker.roundtrip",
    { limit, range, seesScreen, words },
    traceId
  );

/**
 * His mail, notes and photos for his phone's Search (`readPhoneMemoryHits`), what he hid already left out: each worker
 * reads who and what that is itself.
 */
export const phoneMemoryInWorker = async (asked: {
  byMeaning: boolean;
  limit: number;
  query: string;
}) => {
  const read = await readInWorker(
    asked.byMeaning
      ? "phone-meaning.worker.roundtrip"
      : "phone-memory.worker.roundtrip",
    { phoneMemory: asked }
  );
  return PhoneMemoryHits.parse(JSON.parse(read));
};

/** The matters and projects his phone's Search names (`readPhoneNameHits`): every matter's name is read, off the event loop. */
export const phoneNamesInWorker = async (query: string, limit: number) => {
  const read = await readInWorker("phone-names.worker.roundtrip", {
    phoneNames: { limit, query },
  });
  return z.array(PhoneNameHit).parse(JSON.parse(read));
};

/** The respellings under way: Search's four reads of the same words share one. */
const respellings = new Map<string, Promise<string>>();

/** `query` as his memory spells it, by what he may see alone; undefined when there is nothing to respell. */
export const phoneRespellingInWorker = async (query: string) => {
  const read =
    respellings.get(query) ??
    readInWorker("phone-respelling.worker.roundtrip", {
      phoneRespelling: query,
    }).finally(() => {
      respellings.delete(query);
    });
  respellings.set(query, read);
  return (
    z
      .string()
      .nullable()
      .parse(JSON.parse(await read)) ?? undefined
  );
};

/** The running matters' read under way: his ask joins the one his tap began, never a second cold read. */
let matters: Promise<string> | undefined;

/**
 * The running matters as JSON, read off the gateway's event loop: cold they take seconds, and every request of his phone,
 * his dictation's live words first, passes through this process.
 */
export const runningMattersInWorker = () => {
  matters ??= readInWorker("matters.worker.roundtrip", {
    isRunningMatters: true,
  }).finally(() => {
    matters = undefined;
  });
  return matters;
};

// A scoped read must never join the digest's unfiltered in-flight promise.
export const matterListInWorker = (matterList: MatterListQuery) =>
  readInWorker("matters.worker.roundtrip", { matterList });
