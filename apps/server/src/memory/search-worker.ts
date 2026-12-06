import { parentPort } from "node:worker_threads";
import { search } from "./search";
import { hiddenFor, type Reader } from "./visibility";
import type { DayRange } from "./zones";

// Only search reads run here; no watcher, connector, or memory writer.
parentPort?.on(
  "message",
  async ({
    id,
    range,
    reader,
    words,
  }: {
    id: number;
    range: DayRange;
    reader: Reader;
    words: string;
  }) => {
    try {
      parentPort?.postMessage({
        id,
        result: await search(words, range, () => hiddenFor(reader)),
      });
    } catch (e) {
      parentPort?.postMessage({ error: (e as Error).message, id });
    }
  }
);
