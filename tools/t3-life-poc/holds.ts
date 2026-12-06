// Proof of concept: not part of Life (README.md). The watcher's wait between ticks: its held polls and what a tick reads.

import { readdirSync, statSync, watch as watchFolder } from "node:fs";
import { join } from "node:path";
import { Refused } from "./asks";
import type { Polled } from "./connector";

/**
 * The streams a tick reads, by key (`streamsOf`): those whose held poll brought news (`all`: every one, the first tick
 * or Life back), and every one on the fallback (`isFull`, `FULL_EVERY_MS`). A stream with no cursor yet is always read.
 */
export interface Reads {
  isFull: boolean;
  news: ReadonlySet<string> | "all";
}
export const isReadOf = (
  reads: Reads,
  key: string,
  cursor: string | undefined
) =>
  reads.isFull ||
  reads.news === "all" ||
  cursor === undefined ||
  reads.news.has(key);
/** A held stream read only by the fallback: what it finds there, a hold missed (`trigger.missed`, counts only). */
export const isMissedOf = (
  reads: Reads,
  key: string,
  cursor: string | undefined
) =>
  reads.isFull &&
  reads.news !== "all" &&
  cursor !== undefined &&
  !reads.news.has(key);
/** Each wait file's name and when it last changed: what a saved wait moves. */
const waitsStampOf = (folder: string) => {
  try {
    return readdirSync(folder)
      .map((f) => `${f}:${statSync(join(folder, f)).mtimeMs}`)
      .join("|");
  } catch {
    return "";
  }
};

/**
 * A wait saved in `folder` from now on (armed before the tick reads the waits); `close` ends it. A watch starts hearing
 * a moment after it is armed, so `saved()` also compares the folder with how it was when armed. No folder or no watch:
 * it never resolves, and the deadline and the minute still come.
 */
export function watchSaved(folder: string) {
  const armed = waitsStampOf(folder);
  let close: () => void = () => undefined;
  const heard = new Promise<"saved">((done) => {
    try {
      const watcher = watchFolder(folder, () => done("saved"));
      watcher.on("error", () => watcher.close());
      close = () => watcher.close();
    } catch {
      // No folder yet, or no watch.
    }
  });
  return {
    close: () => close(),
    saved: () =>
      waitsStampOf(folder) === armed
        ? heard
        : Promise.resolve("saved" as const),
  };
}

/**
 * Until the next tick: a held poll brings news (an event past its cursor; one that ends empty at its deadline holds
 * again), Life goes down, `saved` (a wait saved, `watchSaved`), or `untilMs` passes (a deadline, the minute's reads).
 * What ended it, and the keys of every hold that brought news by then: the tick reads those. A refusal ends it only when
 * its session has not heard it (`isNewRefusal`): the tick reads that stream and tells it. The watcher keeps ticks `TICK_MS` apart, so a Life down never spins it.
 */
export async function untilNews(
  holds: {
    hold: (signal: AbortSignal) => Promise<Polled>;
    /** A refusal its session has not heard yet: news, so the tick reads the stream and tells it. */
    isNewRefusal?: (why: string) => boolean;
    key: string;
  }[],
  untilMs: number,
  saved: Promise<"saved">
) {
  const stop = new AbortController();
  const news: string[] = [];
  let due: ReturnType<typeof setTimeout> | undefined;
  const untilItsNews = async ({ hold, key }: (typeof holds)[number]) => {
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: a hold that ended empty holds again
      const page = await hold(stop.signal);
      if (page.events.length > 0 || page.hasMore) {
        news.push(key);
        return "news" as const;
      }
      if (stop.signal.aborted) {
        return await new Promise<never>(() => undefined);
      }
    }
  };
  const ended = await Promise.race([
    ...holds.map((h) =>
      untilItsNews(h).catch((e) => {
        if (!(e instanceof Refused)) {
          return "down" as const;
        }
        if (h.isNewRefusal?.((e as Error).message)) {
          news.push(h.key);
          return "news" as const;
        }
        return new Promise<never>(() => undefined);
      })
    ),
    saved,
    new Promise<"due">((done) => {
      due = setTimeout(() => done("due"), Math.max(0, untilMs));
    }),
  ]);
  clearTimeout(due);
  stop.abort();
  return { ended, news };
}
