import { join } from "node:path";

import { z } from "zod";

import { appendJsonl } from "../../core/jsonl";
import { isModelProviderReachable } from "../../models/llm";
import { IconPick } from "../../records/icon-pick";
import { LifeIconKey } from "../../wire/life-icons";
import { begin, checkedEntries, chunks, inBatches, readsOf } from "../runs/run";
import { readCallsToday } from "../runs/run-log";
import { isLocked } from "../store/memory-lock";
import { dayNow } from "../time/zone-store";
import type { IconItem } from "./icon-picks";
import {
  ICON_PICKS,
  ICONS_PROMPT,
  iconInputsOf,
  matterItemOf,
  readIconPicks,
  SHOWN_ICONS,
} from "./icon-picks";

// Life's icon picks' one writer (memory/icon-picks.jsonl): the night's `pickIcons` and the watcher's `pickIconsOnArrival`.
// What a pick is and how it is read: `icon-picks.ts`.

const CALL_ID = /^i(\d+)$/;
/** How many texts one call is shown (about 3k characters beside the 7k of lines). */
const ITEMS_A_CALL = 40;
/** The watcher's calls in a local day, the night's included (`readCallsToday`): 800 texts, a runaway guard. */
export const ICON_CALLS_A_DAY = 20;
/** A line's longest: two lines of his phone's row. */
const LINE_CHARS = 60;

/** `items` with no pick yet, one per text. */
const unpickedOf = (items: readonly IconItem[]) => {
  const picks = readIconPicks();
  const seen = new Set<string>();
  return items.filter((item) => {
    const inputs = iconInputsOf(item);
    const isDue = !(picks.has(inputs) || seen.has(inputs));
    seen.add(inputs);
    return isDue;
  });
};

const Picked = z
  .object({
    icon: LifeIconKey.exclude(["folder"]).nullable(),
    item: z.string(),
    line: z.string().min(1).max(LINE_CHARS).optional(),
  })
  .strict();

/** What a call is shown of `item`, as `id`. Pure. */
const shownOf = (item: IconItem, id: string) =>
  item.kind === "matter"
    ? {
        id,
        matter: item.name,
        ...(typeof item.goal === "string" && item.goal !== ""
          ? { goal: item.goal }
          : {}),
      }
    : { ask: item.words, id, ...(item.isStep ? { wantsLine: true } : {}) };

/**
 * Picks the looks of `items` with none yet (`unpickedOf`), `ITEMS_A_CALL` a call, at most `calls` calls: one line per
 * item the reply names, appended as its call ends (one it leaves out, or a failed call, is asked next time). A line is
 * kept only for a step that wants one.
 */
export async function pickIcons(
  items: readonly IconItem[],
  calls = Number.POSITIVE_INFINITY
) {
  const due = chunks(unpickedOf(items), ITEMS_A_CALL).slice(0, calls);
  if (due.length === 0) {
    return { picked: 0 };
  }
  const step = await begin("icons", "fast", { prompt: ICONS_PROMPT });
  let picked = 0;
  await inBatches(due, step, async (batch, dir) => {
    await step.attempt(async () => {
      const reply = await step.ask({
        context: { icons: SHOWN_ICONS },
        dir: join(dir, "call"),
        input: { items: batch.map((item, i) => shownOf(item, `i${i + 1}`)) },
        prompt: ICONS_PROMPT,
        reads: readsOf([{ source: "memory", unit: "icons" }]),
      });
      const list =
        typeof reply === "object" && reply !== null && "icons" in reply
          ? reply.icons
          : undefined;
      const { entries } = checkedEntries(
        Array.isArray(list) ? list : [],
        Picked,
        (e) => e.item,
        (id) => {
          const n = Number(CALL_ID.exec(id)?.[1]);
          return n >= 1 && n <= batch.length;
        }
      );
      const at = step.now.toISOString();
      const madeBy = step.madeBy(ICONS_PROMPT);
      appendJsonl(
        ICON_PICKS,
        IconPick,
        entries.flatMap((e) => {
          const item = batch[Number(e.item.slice(1)) - 1];
          if (!item) {
            return [];
          }
          const isStep = item.kind === "ask" && item.isStep;
          return [
            {
              at,
              icon: e.icon,
              inputs: iconInputsOf(item),
              ...(isStep && typeof e.line === "string" && e.line !== ""
                ? { line: e.line }
                : {}),
              madeBy,
              schemaVersion: 1 as const,
            },
          ];
        })
      );
      picked += entries.length;
    });
  });
  return step.end({ picked });
}

/** The matter book, the picks and the asks as last seen with nothing left to ask today: a tick with the same reads nothing. */
let seenAllPicked: string | undefined;

/**
 * The watcher's pass: the open matters (`book.readOpen`, read only when its `stamp` of the book and the picks changed) and
 * asks (`asks`, `askItemsOf` of the open checks) with no pick, one call a tick within `ICON_CALLS_A_DAY`; skipped while a
 * run holds the memory lock (the night picks after it), offline, or when nothing it reads changed since a pass left
 * nothing to ask. Its lines are one synchronous append each, outside the lock. The book is the caller's: matters sit above the ledger.
 */
export async function pickIconsOnArrival(
  asks: readonly IconItem[],
  book: {
    readOpen: () => Promise<readonly Parameters<typeof matterItemOf>[0][]>;
    stamp: string;
  }
) {
  const key = JSON.stringify([book.stamp, dayNow(), asks]);
  if (key === seenAllPicked || isLocked()) {
    return;
  }
  const items = [...(await book.readOpen()).map(matterItemOf), ...asks];
  if (unpickedOf(items).length === 0) {
    seenAllPicked = key;
    return;
  }
  if ((await readCallsToday([ICONS_PROMPT])) >= ICON_CALLS_A_DAY) {
    // Nothing more today: the key holds the day, so tomorrow's first tick asks again.
    seenAllPicked = key;
    return;
  }
  if (!(await isModelProviderReachable())) {
    return;
  }
  await pickIcons(items, 1);
}
