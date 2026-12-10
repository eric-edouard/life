import { parentPort } from "node:worker_threads";
import type { Reader } from "../../memory/corrections/visibility";
import { hiddenFor } from "../../memory/corrections/visibility";
import { search } from "../../memory/search/search";
import type { DayRange } from "../../memory/time/zone-time";
import { situationReadingsNow } from "../../personal/personal-add-ons";

/** One search the worker answers: `words` over `range`, without what is hidden from `reader` (`hiddenFor`). */
export const searchFor = (
  {
    range,
    reader,
    words,
  }: {
    range: DayRange;
    reader: Reader;
    words: string;
  },
  run = search,
  hide = hiddenFor
) => run(words, range, () => hide(reader), situationReadingsNow().extraLiveOf);

// Only search reads run here; no watcher, connector, or memory writer.
parentPort?.on(
  "message",
  async (asked: Parameters<typeof searchFor>[0] & { id: number }) => {
    try {
      parentPort?.postMessage({ id: asked.id, result: await searchFor(asked) });
    } catch (e) {
      parentPort?.postMessage({ error: (e as Error).message, id: asked.id });
    }
  }
);
