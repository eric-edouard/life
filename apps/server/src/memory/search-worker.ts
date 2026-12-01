import { parentPort } from "node:worker_threads";
import { search } from "./search";
import type { DayRange } from "./zones";

// Only search reads run here; no watcher, connector, or memory writer.
parentPort?.on(
  "message",
  async ({
    id,
    range,
    words,
  }: {
    id: number;
    range: DayRange;
    words: string;
  }) => {
    try {
      parentPort?.postMessage({ id, result: await search(words, range) });
    } catch (e) {
      parentPort?.postMessage({ error: (e as Error).message, id });
    }
  }
);
