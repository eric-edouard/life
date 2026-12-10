import { Worker } from "node:worker_threads";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import type { Reader } from "../../memory/corrections/visibility";
import type { DayRange } from "../../memory/time/zone-time";

type Reply = { id: number; result: string } | { id: number; error: string };

/** Concurrent read-only search workers, so parallel searches do not queue behind one slow query. */
const POOL_SIZE = 3;

interface Slot {
  pending: Map<
    number,
    { resolve: (value: string) => void; reject: (error: Error) => void }
  >;
  worker: Worker;
}

const pool: Slot[] = [];
let next = 0;

function spawnSlot(): Slot {
  // The executable's entrypoints share the server src root, unlike a source module's URL.
  const path = IS_COMPILED_HELPER
    ? "./host/search/search-worker.ts"
    : "./search-worker.ts";
  const worker = new Worker(new URL(path, import.meta.url));
  worker.unref();
  const slot: Slot = { pending: new Map(), worker };
  worker.on("message", (data: Reply) => {
    const call = slot.pending.get(data.id);
    slot.pending.delete(data.id);
    if ("error" in data) {
      call?.reject(new Error(data.error));
    } else {
      call?.resolve(data.result);
    }
  });
  const failed = () => {
    const idx = pool.indexOf(slot);
    if (idx !== -1) {
      pool.splice(idx, 1);
    }
    worker.terminate().catch(() => undefined);
    for (const call of slot.pending.values()) {
      call.reject(new Error("Life's search worker stopped: read again."));
    }
    slot.pending.clear();
  };
  worker.on("error", failed);
  worker.on("exit", failed);
  pool.push(slot);
  return slot;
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

/**
 * Search's synchronous SQLite work must not occupy the gateway's event loop. A small pool of workers lets parallel
 * searches run concurrently (each worker keeps its own read caches); each reader crosses as data, and what it may
 * not see (`hiddenFor`) is read there when the search ranks.
 */
export function searchInWorker(words: string, range: DayRange, reader: Reader) {
  const slot = pickSlot();
  next += 1;
  const id = next;
  return new Promise<string>((resolve, reject) => {
    slot.pending.set(id, { reject, resolve });
    try {
      slot.worker.postMessage({ id, range, reader, words });
    } catch (e) {
      slot.pending.delete(id);
      reject(e);
    }
  });
}
