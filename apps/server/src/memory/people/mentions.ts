import { existsSync, readdirSync } from "node:fs";

import { z } from "zod";

import { readJson } from "../../core/files";
import { isPromptFamily } from "../../models/prompt-parts";
import type { Episode } from "../../records/episode";
import { isoDateTime } from "../../records/fields";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import type { SourceEvent } from "../../records/source";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import { loadTruth, OWNER } from "../identity/read-truth";
import { MENTIONS, mentionsPath } from "../store/memory-paths";
import { dayUnitId } from "../units/unit-ids";
import { deletedQuotesOf, quoteKeyOf } from "../units/unit-lines";
import { textOf } from "../units/units";
import { checkedOf } from "./moves";
import { READS } from "./read-replies";

// The mentions of the mentions read: someone not in the conversation talked about. The replies are stored
// (`memory/people/read-replies.ts`); the night checks the months that moved against the sources and keeps the result in Life's state
// (`MENTIONS`, never `memory/`), as the exchange counts are kept. A mention holds the words as written and never a
// person: who is meant is worked out when read (`placementOf`, `memory/people/who.ts`), so a fold or a name given later moves it.
// The night's writing of the month files is `mentions-writer.ts`.

/** One mention: `who` as the model wrote it, `quote` the words on the message `line` (its text), said by `by`: `OWNER` when he sent it, else the sender as the source names it. */
const Mention = z
  .object({
    at: isoDateTime,
    by: z.string(),
    line: z.string(),
    quote: z.string(),
    unit: z.string(),
    who: z.string(),
  })
  .strict();
export type Mention = z.infer<typeof Mention>;

export const MentionsFile = z
  .object({
    built: isoDateTime,
    /** By local day, those of the file's month. */
    days: z.record(z.string(), z.array(Mention)),
  })
  .strict();

/**
 * Every mention the stored replies of the current mentions prompt hold, checked against `events` (by key), oldest
 * first (an exchange read again after it grew counts once: `checkedOf`).
 */
export function mentionsOf(
  lines: ModelAnalysisResult[],
  events: Map<string, SourceEvent>
): Mention[] {
  const current = lines.filter((l) =>
    isPromptFamily(l.madeBy.prompt, READS.mentions.prompt)
  );
  return [...checkedOf(current, events).values()]
    .flatMap((x) =>
      x.moves.flatMap((m) => {
        const message = x.messages[m.line];
        return message
          ? [
              {
                at: message.at,
                by: message.fromMe ? OWNER : message.sender,
                line: textOf(message),
                quote: m.quote,
                unit: dayUnitId(message),
                who: m.who,
              },
            ]
          : [];
      })
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export const monthsKept = () =>
  existsSync(MENTIONS)
    ? readdirSync(MENTIONS)
        .filter((n) => n.endsWith(".json"))
        .map((n) => n.slice(0, -".json".length))
        .sort()
    : [];

/**
 * The kept mentions by local day, of these months (`YYYY-MM`) or all of them, or null when there are none.
 * Drops mentions whose unit is deleted or whose quote no longer stands in its unit's words after deletions.
 */
export async function readMentions(
  months = monthsKept(),
  d: Deletions = deletionsNow(),
  resolve: (nameOrHandle: string) => string | null = () => null
): Promise<Record<string, Mention[]> | null> {
  const days: Record<string, Mention[]> = {};
  for (const m of months) {
    const parsed = MentionsFile.safeParse(readJson(mentionsPath(m)));
    if (parsed.success) {
      Object.assign(days, parsed.data.days);
    }
  }
  if (Object.keys(days).length === 0) {
    return null;
  }
  const hasDeletions =
    d.refs.size > 0 || d.cuts.size > 0 || d.oldHashes.size > 0;
  if (!hasDeletions) {
    return days;
  }
  const all = Object.values(days).flat();
  const goneByUnit = all.filter((m) => isGone(m.unit, d));
  const live = all.filter((m) => !isGone(m.unit, d));
  const checkText = (m: Mention) => m.line || m.quote;
  const missing =
    live.length > 0
      ? await deletedQuotesOf(
          live.map((m) => ({ quote: checkText(m), unit: m.unit })),
          resolve,
          await loadTruth(),
          d
        )
      : new Set<string>();
  const dropped = new Set([
    ...goneByUnit.map((m) => quoteKeyOf(m.unit, checkText(m))),
    ...missing,
  ]);
  if (dropped.size === 0) {
    return days;
  }
  const filtered: Record<string, Mention[]> = {};
  for (const [day, list] of Object.entries(days)) {
    const kept = list.filter(
      (m) => !dropped.has(quoteKeyOf(m.unit, checkText(m)))
    );
    if (kept.length > 0) {
      filtered[day] = kept;
    }
  }
  return Object.keys(filtered).length > 0 ? filtered : null;
}

/** The mentions kept for one local day: one month's file is parsed, never every year's. */
export const readMentionsOn = async (
  day: string,
  d: Deletions = deletionsNow(),
  resolve?: (nameOrHandle: string) => string | null
) => (await readMentions([day.slice(0, 7)], d, resolve))?.[day] ?? [];

/**
 * The people an episode's units had talked about, in the order first named: whom `place` says each mention means, less
 * those taking part in it (`refOf` as of today) and him. Worked out when read and shown by `day()` only: the memory
 * line (`episodeText`) never holds it.
 */
export function talkedAboutOf(
  episode: Pick<Episode, "people" | "units">,
  mentions: Mention[],
  place: (mention: Mention) => string | undefined,
  refOf: (ref: string) => string
) {
  const out = new Set([OWNER, ...episode.people.map((p) => refOf(p.ref))]);
  const about = new Set<string>();
  for (const m of mentions) {
    const ref = episode.units.includes(m.unit) ? place(m) : undefined;
    if (typeof ref === "string" && ref !== "" && !out.has(ref)) {
      about.add(ref);
    }
  }
  return [...about];
}
