import { parentPort } from "node:worker_threads";

import { search } from "../../memory/search/search";
import type { DayRange } from "../../memory/time/zone-time";
import { situationReadingsNow } from "../../personal/personal-add-ons";

/** One search the worker answers: `words` over `range`. */
export const searchFor = ({
  range,
  words,
}: {
  range: DayRange;
  words: string;
}) => search(words, range, situationReadingsNow().extraLiveOf);

// Only search reads run here; no watcher, connector, or memory writer.
parentPort?.on(
  "message",
  async (
    asked: Parameters<typeof searchFor>[0] & { id: number; traceId?: string }
  ) => {
    const started = performance.now();
    try {
      const result = await searchFor(asked);
      parentPort?.postMessage({
        id: asked.id,
        result,
        workerMs: performance.now() - started,
      });
    } catch (e) {
      parentPort?.postMessage({
        error: (e as Error).message,
        id: asked.id,
        workerMs: performance.now() - started,
      });
    }
  }
);
