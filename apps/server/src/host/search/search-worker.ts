import { parentPort } from "node:worker_threads";

import { errorOf } from "../../core/log-line";
import { screenWordsFound } from "../../memory/search/screen-words-read";
import type { SearchPhases } from "../../memory/search/search";
import { search } from "../../memory/search/search";
import type { DayRange } from "../../memory/time/zone-time";
import { situationReadingsNow } from "../../personal/personal-add-ons";
import { loadPlugins } from "../../plugins/loader";
import { readMatterRowsNow } from "../matters/matter-rows";

/** One search the worker answers: `words` over `range`, with what was seen on the owner's screen when `seesScreen`. */
export const searchFor = async ({
  onPhases,
  range,
  seesScreen = false,
  words,
}: {
  onPhases?: (phases: SearchPhases) => void;
  range: DayRange;
  seesScreen?: boolean;
  words: string;
}) => {
  const found = await search(
    words,
    { ...range, withLifeNames: true },
    situationReadingsNow().extraLiveOf,
    onPhases
  );
  if (!seesScreen) {
    return found;
  }
  try {
    return found + screenWordsFound(words, range);
  } catch (error) {
    // A damaged screen store costs its own section, never the chats and mail already found.
    return `${found}\n\n(what was seen on the owner's screen is unavailable, so this search did not look there: ${errorOf(error).error})`;
  }
};

// Only search and the running matters are read here; no watcher, connector, or memory writer.
const port = parentPort;
if (port) {
  // Load owner-installed local plugins at worker boot so worker-backed search sees plugin sources.
  const pluginsReady = loadPlugins();
  port.on(
    "message",
    async (
      asked: Omit<Parameters<typeof searchFor>[0], "onPhases"> & {
        id: number;
        isRunningMatters?: true;
        traceId?: string;
      }
    ) => {
      const started = performance.now();
      let phases: SearchPhases | undefined;
      try {
        await pluginsReady;
        const result = asked.isRunningMatters
          ? JSON.stringify(await readMatterRowsNow())
          : await searchFor({
              ...asked,
              onPhases: (measured) => {
                phases = measured;
              },
            });
        port.postMessage({
          id: asked.id,
          phases,
          result,
          workerMs: performance.now() - started,
        });
      } catch (e) {
        port.postMessage({
          error: (e as Error).message,
          id: asked.id,
          phases,
          workerMs: performance.now() - started,
        });
      }
    }
  );
}
