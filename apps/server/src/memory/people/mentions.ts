import { existsSync, readdirSync } from "node:fs";

import { z } from "zod";

import { readJson } from "../../core/files";
import { isPromptFamily } from "../../models/prompt-parts";
import type { Episode } from "../../records/episode";
import { isoDateTime } from "../../records/fields";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import type { SourceEvent } from "../../records/source";
import { OWNER } from "../identity/read-truth";
import { MENTIONS, mentionsPath } from "../store/memory-paths";
import { dayUnitId } from "../units/unit-ids";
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
 */
export function readMentions(months = monthsKept()) {
  const days = Object.assign(
    {},
    ...months.map(
      (m) => MentionsFile.safeParse(readJson(mentionsPath(m))).data?.days
    )
  ) as Record<string, Mention[]>;
  return Object.keys(days).length > 0 ? days : null;
}

/** The mentions kept for one local day: one month's file is parsed, never every year's. */
export const readMentionsOn = (day: string) =>
  readMentions([day.slice(0, 7)])?.[day] ?? [];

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
    if (ref && !out.has(ref)) {
      about.add(ref);
    }
  }
  return [...about];
}
