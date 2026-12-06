import { Worker } from "node:worker_threads";
import { IS_COMPILED_HELPER } from "../core/paths";
import type { Reader } from "./visibility";
import type { DayRange } from "./zones";

type Reply = { id: number; result: string } | { id: number; error: string };

let worker: Worker | undefined;
let next = 0;
const pending = new Map<
  number,
  { resolve: (value: string) => void; reject: (error: Error) => void }
>();

/**
 * Search's synchronous SQLite work must not occupy the gateway's event loop. One worker shares its read caches; its
 * reader crosses as data, and what it may not see (`hiddenFor`) is read there when the search ranks.
 */
export function searchInWorker(words: string, range: DayRange, reader: Reader) {
  if (!worker) {
    // The executable's entrypoints share the server src root, unlike a source module's URL.
    const path = IS_COMPILED_HELPER
      ? "./memory/search-worker.ts"
      : "./search-worker.ts";
    const made = new Worker(new URL(path, import.meta.url));
    made.unref();
    made.on("message", (data: Reply) => {
      const call = pending.get(data.id);
      pending.delete(data.id);
      if ("error" in data) {
        call?.reject(new Error(data.error));
      } else {
        call?.resolve(data.result);
      }
    });
    const failed = () => {
      if (worker !== made) {
        return;
      }
      worker = undefined;
      made.terminate().catch(() => undefined);
      for (const call of pending.values()) {
        call.reject(new Error("Life's search worker stopped: read again."));
      }
      pending.clear();
    };
    made.on("error", failed);
    made.on("exit", failed);
    worker = made;
  }
  const active = worker;
  next += 1;
  const id = next;
  return new Promise<string>((resolve, reject) => {
    pending.set(id, { reject, resolve });
    try {
      active.postMessage({ id, range, reader, words });
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
  });
}
