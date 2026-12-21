import { parentPort } from "node:worker_threads";

import type { SearchPhases } from "../../memory/search/search";
import { search } from "../../memory/search/search";
import type { DayRange } from "../../memory/time/zone-time";
import { situationReadingsNow } from "../../personal/personal-add-ons";

/** One search the worker answers: `words` over `range`. */
export const searchFor = ({
  onPhases,
  range,
  words,
}: {
  onPhases?: (phases: SearchPhases) => void;
  range: DayRange;
  words: string;
}) => search(words, range, situationReadingsNow().extraLiveOf, onPhases);

// Only search reads run here; no watcher, connector, or memory writer.
parentPort?.on(
  "message",
  async (
    asked: Omit<Parameters<typeof searchFor>[0], "onPhases"> & {
      id: number;
      traceId?: string;
    }
  ) => {
    const started = performance.now();
    let phases: SearchPhases | undefined;
    try {
      const result = await searchFor({
        ...asked,
        onPhases: (measured) => {
          phases = measured;
        },
      });
      parentPort?.postMessage({
        id: asked.id,
        phases,
        result,
        workerMs: performance.now() - started,
      });
    } catch (e) {
      parentPort?.postMessage({
        error: (e as Error).message,
        id: asked.id,
        phases,
        workerMs: performance.now() - started,
      });
    }
  }
);
