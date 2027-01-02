import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parentPort } from "node:worker_threads";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { runAheadOfOtherWork } from "../../core/platform";
import { settings } from "../../core/settings";
import { tendHeap } from "../../core/tend-heap";
import { thrownErrorOf } from "../../core/thrown-error";
import { readPeople } from "../../memory/people/read-people";
import { readHiddenSubjectsNow } from "../../memory/reads/hidden-visibility";
import {
  readPhoneMemoryHits,
  readPhoneNameHits,
} from "../../memory/reads/phone-memory-hits";
import type { SearchPhases } from "../../memory/search/search";
import {
  readRespellings,
  screenWordsFoundWithMeaning,
  search,
  spelledAs,
  startsWords,
} from "../../memory/search/search";
import type { DayRange } from "../../memory/time/zone-time";
import { situationReadingsNow } from "../../personal/personal-add-ons";
import { closePlugins, loadPlugins } from "../../plugins/loader";
import type { MatterListQuery } from "../../wire/matter-list-query";
import { readMatterList, readMatterRowsNow } from "../matters/matter-rows";
import type { phoneMemoryInWorker } from "./search-in-worker";

export const SCREEN_HINT_FILE = join(LIFE_STATE_DIR, "screen-words-hint.json");

/** True only when `search()` produced zero hits across episodes, summaries, situations, observations, voice, chats and mail. */
export const isEmptySearchResult = (found: string) =>
  !found.includes("Episodes (what happened):") &&
  !found.includes("Conversation summaries (") &&
  !/^## /m.test(found) &&
  !/^-\s/m.test(found);

/**
 * One-time empty-search discovery note (Variant B, owner pick of 25 Dec 2026): when a search finds nothing and
 * `screen.remembersWords` was never set (`undefined`), atomically claim the hint file (`flag: "wx"`) and offer once.
 */
function screenDiscoveryHint(found: string, screenSection: string): string {
  if (
    screenSection !== "" ||
    !isEmptySearchResult(found) ||
    settings().screen?.remembersWords !== undefined
  ) {
    return "";
  }
  try {
    mkdirSync(dirname(SCREEN_HINT_FILE), { recursive: true });
    writeFileSync(
      SCREEN_HINT_FILE,
      JSON.stringify({ shownAt: clock().toISOString() }),
      { encoding: "utf8", flag: "wx" }
    );
  } catch {
    return "";
  }
  return '\n\n(Note: "Remember the screen" is not turned on yet. If this might have been on the owner\'s computer screen, you may offer once to turn it on so Life can find things like this next time.)';
}

/** One search the worker answers: `words` over `range`, with what was seen on the owner's screen when `seesScreen`. */
export const searchFor = async ({
  limit,
  onPhases,
  range,
  seesScreen = false,
  words,
}: {
  limit?: number;
  onPhases?: (phases: SearchPhases) => void;
  range: DayRange;
  seesScreen?: boolean;
  words: string;
}) => {
  const found = await search(
    words,
    { ...range, limit, withLifeNames: true },
    situationReadingsNow().extraLiveOf,
    onPhases
  );
  if (!seesScreen) {
    return found;
  }
  try {
    const screen = await screenWordsFoundWithMeaning(words, range);
    return found + screen + screenDiscoveryHint(found, screen);
  } catch (error) {
    // A damaged screen store costs its own section, never the chats and mail already found.
    return `${found}\n\n(what was seen on the owner's screen is unavailable, so this search did not look there: ${errorOf(error).error})`;
  }
};

/** His phone's mail, notes and photos (`phoneMemoryInWorker`). */
async function phoneMemoryFor({
  byMeaning,
  limit,
  query,
}: Parameters<typeof phoneMemoryInWorker>[0]) {
  const [people, visibility] = await Promise.all([
    readPeople(),
    readHiddenSubjectsNow(clock(), undefined, { mustBeCurrent: true }),
  ]);
  return await readPhoneMemoryHits(query, {
    byMeaning,
    limit,
    people,
    visibility,
  });
}

/** The matters and projects his phone's Search names (`phoneNamesInWorker`). */
async function phoneNamesFor({
  limit,
  query,
}: {
  limit: number;
  query: string;
}) {
  const [people, visibility] = await Promise.all([
    readPeople(),
    readHiddenSubjectsNow(clock(), undefined, { mustBeCurrent: true }),
  ]);
  return await readPhoneNameHits(query, limit, people, visibility);
}

/** Hits read to find a word in what a row shows. */
const READ_TO_SPELL = 5;

/** Whether a row shows the word itself: a hit may hold it only where its text is redacted. */
export const isSpelledIn = (
  word: string,
  hits: readonly { snippet: string; title: string }[]
) => {
  const holds = startsWords(word);
  return hits.some((h) => holds(`${h.title} ${h.snippet}`));
};

/** His words as his memory spells them (`phoneRespellingInWorker`); null when it holds them, or nothing he may see is close. */
async function phoneRespellingFor(query: string) {
  const words = readRespellings(query);
  if (words.every(({ closest }) => closest.length === 0)) {
    return null;
  }
  const spelled = await spelledAs(words, async (query) => {
    const limit = READ_TO_SPELL;
    return (
      isSpelledIn(query, await phoneNamesFor({ limit, query })) ||
      isSpelledIn(
        query,
        (await phoneMemoryFor({ byMeaning: false, limit, query })).hits
      )
    );
  });
  return spelled ?? null;
}

// Only search, his phone's own and the running matters are read here; no watcher, connector, or memory writer.
const port = parentPort;
if (port) {
  tendHeap("search-worker", (fields) => log("perf.heap", fields));
  runAheadOfOtherWork();
  // Load owner-installed local source plugins at worker boot so worker-backed search sees plugin sources.
  const pluginsReady = loadPlugins({ capabilities: ["source"] });
  port.on("close", closePlugins);
  const handleMessage = async (
    asked: Omit<Parameters<typeof searchFor>[0], "onPhases"> & {
      id: number;
      isRunningMatters?: true;
      matterList?: MatterListQuery;
      phoneMemory?: Parameters<typeof phoneMemoryInWorker>[0];
      phoneNames?: Parameters<typeof phoneNamesFor>[0];
      phoneRespelling?: string;
      traceId?: string;
    }
  ) => {
    const started = performance.now();
    let phases: SearchPhases | undefined;
    try {
      await pluginsReady;
      const result = asked.matterList
        ? JSON.stringify(await readMatterList(asked.matterList))
        : asked.isRunningMatters
          ? JSON.stringify(await readMatterRowsNow())
          : asked.phoneMemory
            ? JSON.stringify(await phoneMemoryFor(asked.phoneMemory))
            : asked.phoneNames
              ? JSON.stringify(await phoneNamesFor(asked.phoneNames))
              : asked.phoneRespelling !== undefined
                ? JSON.stringify(
                    await phoneRespellingFor(asked.phoneRespelling)
                  )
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
        error: thrownErrorOf(e).message,
        id: asked.id,
        phases,
        workerMs: performance.now() - started,
      });
    }
  };
  port.on("message", (asked: Parameters<typeof handleMessage>[0]) => {
    handleMessage(asked).catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "search.worker.message" });
    });
  });
}
