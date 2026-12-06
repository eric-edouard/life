import { parentPort } from "node:worker_threads";
import type { Deletions } from "./deletions";
import { search } from "./search";
import type { DayRange } from "./zones";

// Only search reads run here; no watcher, connector, or memory writer.
parentPort?.on(
  "message",
  async ({
    hidden,
    id,
    range,
    words,
  }: {
    hidden: Deletions;
    id: number;
    range: DayRange;
    words: string;
  }) => {
    try {
      parentPort?.postMessage({
        id,
        result: await search(words, range, hidden),
      });
    } catch (e) {
      parentPort?.postMessage({ error: (e as Error).message, id });
    }
  }
);
