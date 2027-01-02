import { join } from "node:path";

import { IconPick } from "../../records/icon-pick";
import type { LifeIconKey } from "../../wire/life-icons";
import { LIFE_ICONS } from "../../wire/life-icons";
import { inputsOf } from "../runs/run";
import { readAppendedLatest } from "../store/appended-reads";
import { MEMORY } from "../store/memory-paths";

// Life's icon picks (docs/glossary.md: icon, ask line): the memory's fast tier is shown each open matter's name and goal,
// or each open ask's words, and the icons' lines, and gives one key or none (a wrong icon is worse than none); for a
// your move card, also its line, the step as a short to-do with its key words first (the row's title). One line per
// text in memory/icon-picks.jsonl (its one writer is `pick-icons.ts`), keyed by `iconInputsOf`:
// a text is asked once, and again only when it, a line or the prompt changes. Asked by the night after the directions and,
// his yes of 27 Nov 2026 ("Cheap model picks"), by the watcher for open ones with none. The agents never pick: their
// instructions stay their work's (his word of 9 Dec 2026).

export const ICONS_PROMPT = "memory-icons.v1";
/** Life's picks (`readIconPicks`): one line per text, append-only, the newest winning. */
export const ICON_PICKS = join(MEMORY, "icon-picks.jsonl");
/** The icons a call is shown: every key but the fallback, which the phone draws when there is none. */
export const SHOWN_ICONS = LIFE_ICONS.filter(([key]) => key !== "folder").map(
  ([key, , line]) => ({ key, line })
);
const SHOWN_DIGEST = inputsOf(ICONS_PROMPT, SHOWN_ICONS);
/** What one pick is about: a matter (its name and goal), or an ask (its words; a your move card's also wants its line). */
export type IconItem =
  | { goal?: string; kind: "matter"; name: string }
  | { isStep: boolean; kind: "ask"; words: string };

/** What an icon is picked from of a matter (a matter view's fields): its name and goal. */
interface NamedMatter {
  goal?: { text: string };
  name: string;
}

/** What a pick is kept under: the item's text (a matter's in meaning: its name and goal), the lines shown and the prompt. Pure. */
export const iconInputsOf = (item: IconItem) =>
  inputsOf(
    SHOWN_DIGEST,
    item.kind === "matter"
      ? [item.name, item.goal].filter(Boolean).join(": ")
      : ["ask", item.words, item.isStep]
  );

/** A matter's item. Pure. */
export const matterItemOf = (v: NamedMatter): IconItem => ({
  kind: "matter",
  name: v.name,
  ...(v.goal ? { goal: v.goal.text } : {}),
});

/** What an icon pick reads of a check (a `RequestForOwner`'s fields): whether it drafts, its group and its words. */
interface IconCheck {
  draft: unknown;
  group: string;
  question: string;
  title: string;
}

/** The asks whose look Life picks: a registered agent's card and his your move card, never one whose mark says what it is (a draft's app). Its words: a step's sentence, else the card's title and question. Pure. */
export const askItemsOf = (checks: readonly IconCheck[]): IconItem[] =>
  checks.flatMap((c) => {
    if (
      Boolean(c.draft) ||
      (c.group !== "agent question" && c.group !== "your move")
    ) {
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
  readAppendedLatest(ICON_PICKS, IconPick, (row) => row.inputs);

/** Life's pick for `item`, none before it is asked. Pure. */
export const pickOf = (
  item: IconItem,
  picks: ReadonlyMap<string, IconPick>
): IconPick | undefined => picks.get(iconInputsOf(item));

/** A matter's icon as the readers give it: Life's pick (`readIconPicks`); none without one (the phone shows the area's). Pure. */
export const iconNow = (
  v: NamedMatter,
  picks: ReadonlyMap<string, IconPick>
) => {
  const key = pickOf(matterItemOf(v), picks)?.icon;
  return key ? { by: "life" as const, key } : undefined;
};

/** `checks` with Life's picks: an ask's own `icon`, and a your move card's `title` its step's line (the card keeps its question). Pure. */
export const withIconPicks = <C extends IconCheck>(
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
          ...(typeof pick.line === "string" && pick.line !== ""
            ? { title: pick.line }
            : {}),
        }
      : c;
  });
