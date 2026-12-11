import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { z } from "zod";
import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isPromptFamily } from "../../models/prompt-parts";
import type { Episode } from "../../records/episode";
import { isoDateTime } from "../../records/fields";
import type { ReadReply } from "../../records/read-reply";
import type { SourceEvent } from "../../records/source";
import { eventKey } from "../../records/source";
import { OWNER } from "../identity/read-truth";
import { MENTIONS, mentionsPath, READ_REPLIES } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import type { PeriodDeps } from "../units/changed-periods";
import {
  monthOf,
  nextMonthOf,
  prevMonthOf,
  readChangedPeriods,
  readPeriodEvents,
} from "../units/changed-periods";
import { prepareChangedPeriods } from "../units/period-writer";
import { dayUnitId } from "../units/unit-ids";
import { textOf } from "../units/units";
import { checkedOf } from "./moves";
import { READS, readRepliesOfMonths } from "./read-replies";

// The mentions of the mentions read: someone not in the conversation talked about. The replies are stored
// (`memory/people/read-replies.ts`); the night checks the months that moved against the sources and keeps the result in Life's state
// (`MENTIONS`, never `memory/`), as the exchange counts are kept. A mention holds the words as written and never a
// person: who is meant is worked out when read (`placementOf`, `memory/people/who.ts`), so a fold or a name given later moves it.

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

const Stored = z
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
  lines: ReadReply[],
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

/**
 * Keeps the mentions of the stored replies in the month files, through the changed-periods cursor
 * (`memory/units/changed-periods.ts`): nothing moved (no cell, no reply file, the same prompt) reads nothing; else only
 * the months a moved cell or reply file touches are checked again (with their neighbours, which an exchange or a
 * reply's messages may run into) and their files rewritten whole. Like the exchange counts: nothing is written when a
 * source could not be read, or when checking throws; it is logged, `failed` says so and the last files stand.
 * `mentions`: those kept in the months rewritten.
 */
export function writeMentions(deps?: PeriodDeps) {
  const periods = readChangedPeriods(
    "mentions",
    prepareChangedPeriods("mentions", { files: [READ_REPLIES] }, deps)
  );
  try {
    if (periods.failed.length > 0) {
      throw new Error(`sources failed: ${periods.failed.join(", ")}`);
    }
    const stamp = READS.mentions.prompt;
    const isAll = periods.cold || periods.state !== stamp;
    const months = isAll
      ? everyMonthOf(periods.db)
      : new Set([
          ...[...periods.months].flatMap((m) => [prevMonthOf(m), m]),
          ...[...periods.files].flatMap((f) => {
            const m = f.slice(0, 7);
            return [prevMonthOf(m), m, nextMonthOf(m)];
          }),
        ]);
    let kept = 0;
    if (months.size > 0) {
      const around = [...months].flatMap((m) => [
        prevMonthOf(m),
        m,
        nextMonthOf(m),
      ]);
      const read = readPeriodEvents(around, deps);
      if (read.failed.length > 0) {
        throw new Error(`sources failed: ${read.failed.join(", ")}`);
      }
      const mentions = mentionsOf(
        readRepliesOfMonths(around).flat(),
        new Map(read.events.map((e) => [eventKey(e), e]))
      ).filter((m) => months.has(monthOf(m.at)));
      kept = mentions.length;
      writeMonths(months, mentions);
    }
    periods.commit(stamp);
    return { failed: 0, mentions: kept };
  } catch (e) {
    log("run.error", {
      ...errorOf(e),
      step: "memory.mentions",
    });
    return { failed: 1, mentions: 0 };
  }
}

/** Every month a cell, a reply file or a kept mentions file holds: a cold or a new prompt checks them all. */
const everyMonthOf = (db: Database) =>
  new Set([
    ...db
      .query<{ month: string }, []>("select distinct month from chat_months")
      .all()
      .map((r) => r.month),
    ...(existsSync(READ_REPLIES)
      ? readdirSync(READ_REPLIES)
          .filter((n) => n.endsWith(".jsonl"))
          .map((n) => n.slice(0, 7))
      : []),
    ...monthsKept(),
  ]);

/** Rewrites each month of `months` whole with its mentions; a month with none left goes. */
function writeMonths(months: Set<string>, mentions: Mention[]) {
  const built = clock().toISOString();
  const byMonth = Map.groupBy(
    [...Map.groupBy(mentions, (m) => localDate(m.at))],
    ([day]) => day.slice(0, 7)
  );
  for (const month of months) {
    const days = byMonth.get(month);
    if (days) {
      writeJson(
        mentionsPath(month),
        Stored.parse({ built, days: Object.fromEntries(days) })
      );
    } else {
      rmSync(mentionsPath(month), { force: true });
    }
  }
}

const monthsKept = () =>
  existsSync(MENTIONS)
    ? readdirSync(MENTIONS)
        .filter((n) => n.endsWith(".json"))
        .map((n) => n.slice(0, -".json".length))
    : [];

/**
 * The kept mentions by local day, of these months (`YYYY-MM`) or all of them, or null when there are none.
 */
export function readMentions(months = monthsKept()) {
  const days = Object.assign(
    {},
    ...months.map((m) => Stored.safeParse(readJson(mentionsPath(m))).data?.days)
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
