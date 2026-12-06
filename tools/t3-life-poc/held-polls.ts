// Proof of concept: not part of Life (README.md). The watcher's wait between ticks: its held polls and what a tick reads.

import { readdirSync, statSync, watch as watchFolder } from "node:fs";
import { join } from "node:path";
import { Refused } from "./asks";
import type { Polled } from "./connector";

/**
 * The streams a tick reads, by key (`streamsOf`): those whose held poll brought news, and every one when `isFull` (the
 * fallback, `FULL_EVERY_MS`; the first tick; after Life was down or a tick that read short). A new stream (`isNew`: no
 * cursor yet, no refusal told) is always read.
 */
export interface Reads {
  /** When the held polls last stopped listening; none when they did not listen through (Life down, a short tick). */
  heldUntil: number | undefined;
  isFull: boolean;
  news: ReadonlySet<string>;
}
export const isReadOf = (reads: Reads, key: string, isNew: boolean) =>
  reads.isFull || isNew || reads.news.has(key);
/**
 * What the watcher carries to the next tick after a wait: the held polls' news, and when they stopped listening. Caught
 * up only when the last tick read all it meant to and Life stayed up while held; else the next tick reads in full.
 */
export const afterWaitOf = (
  isRead: boolean,
  waited: { ended: string; news: readonly string[] },
  now: number
) => {
  const isCaughtUp = isRead && waited.ended !== "down";
  return {
    heldUntil: isCaughtUp ? now : undefined,
    isCaughtUp,
    news: new Set(waited.news),
  };
};

/** How long before the holds stopped listening an event counts as theirs to bring: Life's own lag in writing it. */
const GRACE_MS = 60_000;
/**
 * What the fallback found in a held stream no hold named, from while the holds still listened: what they missed
 * (`trigger.missed`, counts only). One that came after they stopped (the tick's own gap) is the next hold's, not a miss.
 * ponytail: an event's time is when it happened, so one Life wrote over a minute late counts as missed.
 */
export const missedOf = (
  reads: Reads,
  key: string,
  cursor: string | undefined,
  events: readonly { timestamp: string }[]
) => {
  const { heldUntil, isFull, news } = reads;
  if (
    !isFull ||
    heldUntil === undefined ||
    cursor === undefined ||
    news.has(key)
  ) {
    return 0;
  }
  return events.filter((e) => Date.parse(e.timestamp) < heldUntil - GRACE_MS)
    .length;
};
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

/** The refusals a session has not heard yet: each stream's own, so two refused streams never undo each other. */
export const untoldOf = (
  refused: readonly { key: string; why: string }[],
  ledger: Readonly<Record<string, string>>
) => refused.filter(({ key, why }) => ledger[key] !== why);

/** The refusals still told of: one of a stream no wait holds any more (its filter removed) is forgotten. */
export const liveRefusalsOf = (
  refused: Readonly<Record<string, string>>,
  liveKeys: readonly string[]
) =>
  Object.fromEntries(
    Object.entries(refused).filter(([key]) => liveKeys.includes(key))
  );
