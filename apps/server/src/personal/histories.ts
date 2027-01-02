import { existsSync } from "node:fs";
import { join, relative } from "node:path";

import { z } from "zod";

import { hasAddOn } from "../core/add-ons";
import { clipWords } from "../core/clip-words";
import { clock } from "../core/clock";
import { readJson } from "../core/files";
import { OWNER_DATA_DIR } from "../core/paths";
import {
  deletionsNow,
  refuseIfDeletedSince,
} from "../memory/corrections/corrections";
import type { Deletions } from "../memory/corrections/deletions";
import { isHiddenUntilRedone } from "../memory/corrections/deletions";
import { heardPersonOf } from "../memory/people/closeness";
import type { HeldSummary } from "../memory/people/conversation-summaries";
import { currentSummaries } from "../memory/people/conversation-summaries";
import type { People } from "../memory/people/read-people";
import type { Step } from "../memory/runs/run";
import { begin, inBatches, inputsOf, readsOf } from "../memory/runs/run";
import { MEMORY } from "../memory/store/memory-paths";
import type { PeriodDeps } from "../memory/units/changed-periods";
import { foundQuotes } from "../memory/units/quote-check";
import { clip } from "../memory/units/units";
import { callCharsOf } from "../models/llm";
import { QUOTE_CHARS } from "../records/fields";
import type { HistoryMonth } from "../records/history";
import { History, HistoryPart } from "../records/history";
import type { SourceEvent } from "../records/source";
import type { PersonWork } from "./history-work";
import { planHistoryWork } from "./history-work";

export { monthCallsOf } from "./history-work";

// A history (docs/glossary.md): a person's past months with him, each summarised once from their one-to-one chats and
// mail threads (`directChats`, the stream the exchange counts count), and the story of the years. The present month
// is the situation's; a month is read again only when what it was shown changes (a late backup, a late mail). Stored
// in memory/histories/ (model output is expensive); what is pending is derived each night from the stored `inputs`.
// Off until the `histories` add-on, whose `from` names the month to start from.

const MONTH_PROMPT = "memory-history-month.v1";
const STORY_PROMPT = "memory-history-story.v2";
/**
 * A month's words in the story's input: its parts joined reached 2,298 words (prompts audit, 5 Dec 2026). ponytail: a
 * month of 4 parts loses its tail; fold its parts into one only if a story misses it.
 */
const MONTH_IN_STORY_WORDS = 300;
/** The story's words, as its prompt caps them (12 of 47 ran over on 5 Dec 2026). */
const STORY_WORDS_MAX = 600;

/**
 * The months and the story a deletion did not touch: one it was shown words of before it shows again only once redone
 * (dropped here, it is due: a missing month or story is asked again).
 */
function hiddenUntilRedone(ref: string, history: History) {
  const d = deletionsNow();
  const months = history.months.filter(
    (m) => !isHiddenUntilRedone(historyShownKeyOf(ref, m.month), m.built, d)
  );
  const story =
    history.story && !isStoryHidden(ref, history.story, d)
      ? history.story
      : null;
  return { ...history, months, story };
}

/** Whether a story was told from words he deleted since: it is told from every month through its last year, whose keys a deletion records. */
const isStoryHidden = (
  ref: string,
  story: { built: string; through: string },
  d: Deletions
) => {
  const prefix = historyShownKeyOf(ref, "");
  return [...d.hidden.keys()].some(
    (key) =>
      key.startsWith(prefix) &&
      key.slice(prefix.length, prefix.length + story.through.length) <=
        story.through &&
      isHiddenUntilRedone(key, story.built, d)
  );
};

/** Each person's past months with him, summarised once, and their story, one file per person. */
export const HISTORIES = join(MEMORY, "histories");
/** A history month's key in a deletion's `shown`; its story rests on it (`isStoryHidden`). */
export const historyShownKeyOf = (ref: string, month: string) =>
  `history:${ref}:${month}`;
export const historyPath = (ref: string) =>
  join(HISTORIES, `${ref.slice("person:".length)}.json`);

/** Whether their story stands now: `histories` is on, a story is written, and it was not shown words he deleted since. */
export const hasStoryNow = (ref: string) => {
  if (!hasAddOn("histories")) {
    return false;
  }
  const story = readJson<{ story?: { built: string; through: string } | null }>(
    historyPath(ref)
  )?.story;
  return (
    story !== null &&
    story !== undefined &&
    !isStoryHidden(ref, story, deletionsNow())
  );
};

/** Their story's text, for the situation call to read (shown, never in its digest); none while the add-on is off. */
export const readStoryText = (ref: string) =>
  hasAddOn("histories") ? readHistory(ref).story?.text : undefined;

/**
 * Someone's history: an empty one when there is no file; a file in a shape this code does not know (a month written by
 * a newer version, a damaged file) is an error naming the file and the month, never an empty history: the next write
 * would drop every stored month.
 */
export function readHistory(ref: string): History {
  const path = historyPath(ref);
  if (!existsSync(path)) {
    return { months: [], schemaVersion: 1, story: null };
  }
  const raw = readJson<{ months?: { month?: unknown }[] }>(path);
  const parsed = History.safeParse(raw);
  if (parsed.success) {
    return hiddenUntilRedone(ref, parsed.data);
  }
  const at = parsed.error.issues[0]?.path;
  const month =
    at?.[0] === "months" ? raw?.months?.[Number(at[1])]?.month : undefined;
  const monthLabel =
    (typeof month === "string" && month !== "") ||
    (typeof month === "number" && month !== 0 && !Number.isNaN(month))
      ? ` (month ${month})`
      : month !== undefined &&
          month !== null &&
          month !== false &&
          month !== "" &&
          month !== 0 &&
          !Number.isNaN(month)
        ? ` (month ${JSON.stringify(month)})`
        : "";
  throw new Error(
    `the history ${relative(OWNER_DATA_DIR, path)} is in a shape this version does not know${monthLabel}`
  );
}

export type HistoryWork = Awaited<ReturnType<typeof readHistoryWork>>;

/**
 * What the histories have to read: for whoever has a page, the closed months from `from` on whose stored `inputs`
 * differ from what would be shown now, the newest months first across everyone, up to `NIGHT_CALLS` calls.
 */
export function readHistoryWork(
  people: People,
  o: {
    estimate?: boolean;
    from?: string;
    refuseWhenOff?: boolean;
    today: string;
  },
  readSummaries: () => Promise<HeldSummary[]> = currentSummaries,
  deps?: PeriodDeps
) {
  return planHistoryWork(
    people,
    o,
    {
      heardPerson: heardPersonOf,
      monthPrompt: MONTH_PROMPT,
      readHistory,
      storyPrompt: STORY_PROMPT,
    },
    readSummaries,
    deps
  );
}

/** Quotation marks: a summary holding any would carry words no check has seen. */
const QUOTE_MARKS = /["“”«»]/;

const Reply = z.object({
  quotes: z.array(z.string()).default([]),
  summary: z.string().trim().min(1),
});

/**
 * A month call's reply as its part: the summary, and only the quotes found in a message it was shown (`foundQuotes`),
 * each with its time and writer. A summary holding quotation marks is a failed call (its words would be unchecked); a
 * part with no quote is kept (a month of short messages has nothing long enough to find).
 */
export function partOf(reply: unknown, quotable: SourceEvent[]): HistoryPart {
  const r = Reply.parse(reply);
  if (QUOTE_MARKS.test(r.summary)) {
    throw new Error("quotation marks in a month's summary");
  }
  return HistoryPart.parse({
    quotes: foundQuotes(r.quotes, quotable)
      .slice(0, 4)
      .map((q) => ({
        at: q.message.at,
        text: clip(q.text, QUOTE_CHARS),
        writer: q.message.fromMe ? "owner" : "them",
      })),
    summary: r.summary,
  });
}

/** A history with one month read again: the month replaced whole, the months kept oldest first. */
export const withMonth = (history: History, month: HistoryMonth): History => ({
  ...history,
  months: [
    ...history.months.filter((m) => m.month !== month.month),
    month,
  ].toSorted((a, b) => a.month.localeCompare(b.month)),
});

const write = (ref: string, history: History) =>
  Bun.write(
    historyPath(ref),
    `${JSON.stringify(History.parse(history), null, 1)}\n`
  );

/**
 * What the story call is shown: the months through `through`, each as its parts' summaries. `through` is the year of the
 * newest month, at most the last closed year: the clock moving alone changes nothing; a story is retold only when a
 * month it does not hold exists.
 */
export function storyInputOf(history: History, name: string, today: string) {
  const newest = history.months.reduce(
    (a, m) => (m.month > a ? m.month : a),
    ""
  );
  const lastYear = String(Number(today.slice(0, 4)) - 1);
  const newestYear = newest.slice(0, 4);
  const through = newestYear < lastYear ? newestYear : lastYear;
  return {
    months: history.months
      .filter((m) => m.month.slice(0, 4) <= through)
      .map((m) => ({
        month: m.month,
        summary: clipWords(
          m.parts.map((p) => p.summary).join(" "),
          MONTH_IN_STORY_WORDS
        ),
      })),
    through,
    with: name,
  };
}

/** Whether a story is to be told: its months changed since the last one, there are some, and none of the person's months still waits. */
export const isStoryDue = (
  history: History,
  now: { inputs: string; months: number },
  isWhole: boolean
) => isWhole && now.months > 0 && history.story?.inputs !== now.inputs;

/**
 * The story of the years, built when its months changed (a year closed, or an old month was read again) and never
 * while some of the person's months still wait: it would be told from half a history.
 * ponytail: no year level; months that do not fit one call leave no story (logged), a year's summary when one does.
 */
async function tellStory(
  step: Step,
  t: PersonWork,
  today: string,
  dir: string
) {
  const readAt = clock();
  const history = readHistory(t.ref);
  const input = storyInputOf(history, t.name, today);
  const inputs = inputsOf(STORY_PROMPT, input);
  if (
    !isStoryDue(history, { inputs, months: input.months.length }, t.isWhole)
  ) {
    return false;
  }
  if (JSON.stringify(input).length > callCharsOf(step.llm)) {
    step.error("the months do not fit one story call", { page: t.ref });
    return false;
  }
  const reply = await step.ask({
    dir,
    input,
    prompt: STORY_PROMPT,
    reads: readsOf(
      input.months.map((m) => ({
        source: "memory",
        unit: `${t.ref}:${m.month}`,
      }))
    ),
  });
  const text = z.object({ story: z.string().trim().min(1) }).parse(reply).story;
  // The months it read hold no checked quote: words in quotation marks would be made up.
  if (QUOTE_MARKS.test(text)) {
    throw new Error("quotation marks in a story");
  }
  refuseIfDeletedSince(readAt);
  await write(t.ref, {
    ...readHistory(t.ref),
    story: {
      built: step.now.toISOString(),
      inputs,
      madeBy: step.madeBy(STORY_PROMPT),
      text: clipWords(text, STORY_WORDS_MAX),
      through: input.through,
    },
  });
  return true;
}

/**
 * Reads the pending months (`readHistoryWork`), a few people at a time, each person's months in order: a month is
 * written when every one of its calls gave a part, else its last version stands and the next night reads it again.
 * Then each person's story. A failure costs its month only, never the night. Then the cursor (`commit`).
 */
export async function histories(pending: NonNullable<HistoryWork>) {
  if (!hasAddOn("histories")) {
    return { failed: 0, months: 0, stories: 0 };
  }
  const step = await begin("history", "main", { prompt: MONTH_PROMPT });
  let months = 0;
  let stories = 0;
  const unread: { month: string; ref: string }[] = [];
  const owed: string[] = [];
  await inBatches(pending.work, step, async (t, dir) => {
    if (t.dropMonths.length > 0) {
      const drop = new Set(t.dropMonths);
      const current = readHistory(t.ref);
      const kept = current.months.filter((m) => !drop.has(m.month));
      if (kept.length !== current.months.length) {
        refuseIfDeletedSince(pending.readAt);
        const next = { ...current, months: kept };
        const hasStoryMonths =
          storyInputOf(next, t.name, pending.today).months.length > 0;
        await write(t.ref, {
          ...next,
          story: hasStoryMonths ? current.story : null,
        });
      }
    }
    let isRead = true;
    for (const m of t.months) {
      const done = await step.attempt(
        async () => {
          const parts: HistoryPart[] = [];
          for (const [i, call] of m.calls.entries()) {
            // Read early in the night: nothing deleted since is asked about either.
            refuseIfDeletedSince(pending.readAt);
            const reply = await step.ask({
              callParts: call.callParts,
              dir: join(dir, `${m.month}-${i + 1}`),
              input: call.input,
              prompt: MONTH_PROMPT,
              reads: readsOf(call.shows),
            });
            parts.push(partOf(reply, call.quotable));
          }
          refuseIfDeletedSince(pending.readAt);
          await write(
            t.ref,
            withMonth(readHistory(t.ref), {
              built: step.now.toISOString(),
              inputs: m.inputs,
              madeBy: step.madeBy(MONTH_PROMPT, [
                ...new Set(m.calls.flatMap((c) => c.callParts)),
              ]),
              month: m.month,
              parts,
            })
          );
          return true;
        },
        { month: m.month, page: t.ref }
      );
      if (done === true) {
        months += 1;
      } else {
        unread.push({ month: m.month, ref: t.ref });
      }
      isRead &&= done === true;
    }
    // A month that failed tonight still waits: no story from half a history.
    const isWhole = t.isWhole && isRead;
    const told = await step.attempt(
      () =>
        tellStory(step, { ...t, isWhole }, pending.today, join(dir, "story")),
      { page: t.ref }
    );
    stories += told === true ? 1 : 0;
    // A story owed: its months still wait, or its call failed.
    if (!isWhole || told === undefined) {
      owed.push(t.ref);
    }
  });
  // The cursor moves once the months are written: a stopped run reads the same periods again.
  pending.commit(unread, owed);
  return step.end({ months, stories });
}
