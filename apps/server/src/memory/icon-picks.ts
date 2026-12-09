import { join } from "node:path";
import { z } from "zod";
import { appendJsonl, readAppended, readChangeStamp } from "../core/files";
import { isOnline } from "../models/llm";
import { IconPick, LIFE_ICONS, LifeIconKey } from "../records/life-icon";
import type { Decision } from "./decisions/life-decisions";
import {
  MATTER_BOOK_READS,
  type MatterView,
  matterTextOf,
  readMatterBook,
} from "./matters/matters";
import { MEMORY } from "./memory-files";
import { isLocked } from "./memory-lock";
import {
  begin,
  checkedEntries,
  chunks,
  inBatches,
  inputsOf,
  readsOf,
} from "./run";
import { readCallsToday } from "./run-log";
import type { People } from "./who";
import { dayNow } from "./zones";

// Life's icon picks (docs/glossary.md: icon, ask line): the memory's fast tier is shown each open matter's name and goal,
// or each open ask's words, and the icons' lines, and gives one key or none (a wrong icon is worse than none); for a
// your move card, also its line, the step as a short to-do with its key words first (the row's title). One line per
// text in memory/icon-picks.jsonl (this file is its only writer), keyed by `matterInputsOf` or `askInputsOf`:
// a text is asked once, and again only when it, a line or the prompt changes. Asked by the night after the directions and,
// his yes of 27 Nov 2026 ("Cheap model picks"), by the watcher for open ones with none. His matter icon pick
// (`ownerIcon`) wins and is never asked. The agents never pick: their instructions stay their work's (his word of 9 Dec
// 2026).

const PROMPT = "memory-icons.v1";
/** Life's picks (`readIconPicks`): one line per text, append-only, the newest winning. */
export const ICON_PICKS = join(MEMORY, "icon-picks.jsonl");
const CALL_ID = /^i(\d+)$/;
/** The icons a call is shown: every key but the fallback, which the phone draws when there is none. */
const SHOWN = LIFE_ICONS.filter(([key]) => key !== "folder").map(
  ([key, , line]) => ({ key, line })
);
const SHOWN_DIGEST = inputsOf(PROMPT, SHOWN);
/** How many texts one call is shown (about 3k characters beside the 7k of lines). */
const ITEMS_A_CALL = 40;
/** The watcher's calls in a local day, the night's included (`readCallsToday`): 800 texts, a runaway guard. */
export const ICON_CALLS_A_DAY = 20;
/** A line's longest: two lines of his phone's row. */
const LINE_CHARS = 60;

/** What one pick is about: a matter (its name and goal), or an ask (its words; a your move card's also wants its line). */
export type IconItem =
  | { goal?: string; kind: "matter"; name: string }
  | { isStep: boolean; kind: "ask"; words: string };

/** What a pick is kept under: the item's text, the lines shown and the prompt. Pure. */
export const iconInputsOf = (item: IconItem) =>
  inputsOf(
    SHOWN_DIGEST,
    item.kind === "matter"
      ? matterTextOf({
          goal: item.goal ? { text: item.goal } : undefined,
          name: item.name,
        } as Pick<MatterView, "goal" | "name">)
      : ["ask", item.words, item.isStep]
  );

/** A matter's item. Pure. */
export const matterItemOf = (
  v: Pick<MatterView, "goal" | "name">
): IconItem => ({
  kind: "matter",
  name: v.name,
  ...(v.goal ? { goal: v.goal.text } : {}),
});

/** The asks whose look Life picks: a registered agent's card and his your move card, never one whose mark says what it is (a draft's app). Its words: a step's sentence, else the card's title and question. Pure. */
export const askItemsOf = (
  checks: readonly Pick<Decision, "draft" | "group" | "question" | "title">[]
): IconItem[] =>
  checks.flatMap((c) => {
    if (c.draft || (c.group !== "agent question" && c.group !== "your move")) {
      return [];
    }
    const isStep = c.group === "your move";
    return [
      {
        isStep,
        kind: "ask" as const,
        words: isStep ? c.question : `${c.title}\n${c.question}`,
      },
    ];
  });

/** Every pick made, by its inputs (icon null: none fits), the newest winning. */
export const readIconPicks = (): ReadonlyMap<string, IconPick> =>
  readAppended<IconPick, Map<string, IconPick>>(
    ICON_PICKS,
    IconPick,
    (last) => new Map(last),
    (picks, row) => {
      picks.set(row.inputs, row);
    }
  );

/** Life's pick for `item`, none before it is asked. Pure. */
export const pickOf = (
  item: IconItem,
  picks: ReadonlyMap<string, IconPick>
): IconPick | undefined => picks.get(iconInputsOf(item));

/** A matter's icon as the readers give it: his pick, else Life's (`readIconPicks`); none with neither (the phone shows the area's). Pure. */
export const iconNow = (
  v: Pick<MatterView, "goal" | "name" | "ownerIcon">,
  picks: ReadonlyMap<string, IconPick>
) => {
  if (v.ownerIcon) {
    return { by: "owner" as const, key: v.ownerIcon };
  }
  const key = pickOf(matterItemOf(v), picks)?.icon;
  return key ? { by: "life" as const, key } : undefined;
};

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
    ? { id, matter: item.name, ...(item.goal ? { goal: item.goal } : {}) }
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
  const step = await begin("icons", "fast", { prompt: PROMPT });
  let picked = 0;
  await inBatches(due, step, async (batch, dir) => {
    await step.attempt(async () => {
      const reply = await step.ask({
        context: { icons: SHOWN },
        dir: join(dir, "call"),
        input: { items: batch.map((item, i) => shownOf(item, `i${i + 1}`)) },
        prompt: PROMPT,
        reads: readsOf([{ source: "memory", unit: "icons" }]),
      });
      const list = (reply as { icons?: unknown } | null)?.icons;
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
      const madeBy = step.madeBy(PROMPT);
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
              ...(isStep && e.line ? { line: e.line } : {}),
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
 * The watcher's pass: the open matters and asks (`asks`, `askItemsOf` of the open checks) with no pick, one call a tick
 * within `ICON_CALLS_A_DAY`; skipped while a run holds the memory lock (the night picks after it), offline, or when
 * nothing it reads changed since a pass left nothing to ask. Its lines are one synchronous append each, outside the lock.
 */
export async function pickIconsOnArrival(
  people: People,
  asks: readonly IconItem[]
) {
  const seenKey = () =>
    JSON.stringify([
      readChangeStamp([...MATTER_BOOK_READS, ICON_PICKS]),
      dayNow(),
      asks,
    ]);
  const key = seenKey();
  if (key === seenAllPicked || isLocked()) {
    return;
  }
  const open = (await readMatterBook(people, dayNow())).filter(
    (v) => v.open && !v.ownerIcon
  );
  const items = [...open.map(matterItemOf), ...asks];
  if (unpickedOf(items).length === 0) {
    seenAllPicked = key;
    return;
  }
  if ((await readCallsToday([PROMPT])) >= ICON_CALLS_A_DAY) {
    // Nothing more today: the key holds the day, so tomorrow's first tick asks again.
    seenAllPicked = key;
    return;
  }
  if (!(await isOnline())) {
    return;
  }
  await pickIcons(items, 1);
}

/** `checks` with Life's picks: an ask's own `icon`, and a your move card's `title` its step's line (the card keeps its question). Pure. */
export const withIconPicks = <
  C extends Pick<Decision, "draft" | "group" | "question" | "title">,
>(
  checks: readonly C[],
  picks: ReadonlyMap<string, IconPick>
): (C & { icon?: LifeIconKey })[] =>
  checks.map((c) => {
    const [item] = askItemsOf([c]);
    const pick = item && pickOf(item, picks);
    return pick
      ? {
          ...c,
          ...(pick.icon ? { icon: pick.icon } : {}),
          ...(pick.line ? { title: pick.line } : {}),
        }
      : c;
  });
