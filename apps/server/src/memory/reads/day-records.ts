import { clock, daysBefore } from "../../core/clock";
import type { Episode } from "../../records/episode";
import {
  DAY_RECORD_READ,
  DayRecord,
} from "../../records/model-analysis-result";
import { refuseIfDeletedSince } from "../corrections/corrections";
import { doneOnOf } from "../lookups/read-open-items";
import type { MatterView } from "../matters/matters";
import {
  isMatterRecordsCurrent,
  liveMatterBook,
  matterBookAndRecordsOf,
  readMatterRecords,
} from "../matters/matters";
import { projectOf } from "../pages/situation-parts";
import { currentSummaries } from "../people/conversation-summaries";
import { readPeopleWithStamp } from "../people/read-people";
import type { People } from "../people/read-people";
import { READS } from "../people/read-replies";
import { makeReplies } from "../people/store-reply";
import type { Step } from "../runs/run";
import { begin, inputsOf, readsOf } from "../runs/run";
import { READ_REPLIES } from "../store/memory-paths";
import { dayNow, dayStart, localDate } from "../time/zone-store";
import { inDays } from "../time/zone-time";
import { DAYS } from "../units/gather";
import type { DayParts } from "./read-day";
import { dayLines, readDayParts, readDayRecord } from "./read-day";

// The day records (docs/glossary.md): one model call per closed day, the night after it, writing what the day was —
// its headline, its summary, who took part and in what role, the projects it moved, where he was and what continued
// from the days before. Stored by `memory/people/read-replies.ts` as one more read (`DAY_RECORD_READ`), shown first by
// `read_day`; the night asks a day again only when its evidence changed (`inputsOf` over refs only, never a name).

const { prompt: PROMPT } = READS.day_record;

type MatterRecordsRead = Awaited<ReturnType<typeof readMatterRecords>>;

/** The weekday of a date, in English (`Monday`), from its UTC noon: no zone of the Mac's to leak into a day. */
const weekdayOf = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    weekday: "long",
  });

/** The most steps of one matter a day's input shows: the rest of the day is in its lines. */
const STEPS_SHOWN = 6;

/** What of an episode's stored state invalidates a day record: never resolved person display names. */
const episodeRevisionOf = (e: Episode) => ({
  day: e.day,
  end: e.end ?? null,
  id: e.id,
  importance: e.importance ?? null,
  place: e.place ?? null,
  start: e.start ?? null,
  title: e.title,
  units: e.units.toSorted(),
  what: e.what ?? null,
  within: e.within ?? null,
});

/**
 * What one day's record call is shown and the digest of what it rests on: the day's lines (its episodes, its
 * conversation summaries, the facts in no episode and its payments), the matters the day moved grouped by their
 * project's name, and `earlier` (the records of the days before, added by the caller). The digest holds each episode's
 * stored revision (never resolved display names), the fact, summary and payment ids, each moved matter with its
 * day's step refs, and each matter that ended that day with its last step and ending — so a rename re-reads nothing,
 * while a revised episode under the same id, or a matter's ending judged later, does.
 */
export function dayRecordInputOf(
  day: string,
  parts: DayParts,
  book: readonly MatterView[],
  truth: Pick<People["truth"], "projects">
) {
  const moved = book.flatMap((m) => {
    const steps = m.steps.filter((s) => s.day === day);
    return steps.length > 0 ? [{ matter: m, steps }] : [];
  });
  const groups = new Map<
    string | null,
    { matters: { name: string; steps: string[] }[]; project: string | null }
  >();
  for (const { matter, steps } of moved) {
    const project = projectOf(truth)(matter)?.name ?? null;
    const group = groups.get(project) ?? { matters: [], project };
    group.matters.push({
      name: matter.name,
      steps: steps.map((s) => s.text).slice(0, STEPS_SHOWN),
    });
    groups.set(project, group);
  }
  return {
    digest: inputsOf(PROMPT, {
      done: doneOnOf(book, day, localDate).map(({ last, matter }) => ({
        ending: last.ending ?? null,
        id: matter.id,
        step: last.ref,
      })),
      episodes: parts.episodes.map(({ episode }) => episodeRevisionOf(episode)),
      facts: parts.refs.facts,
      matters: moved.map(({ matter, steps }) => ({
        id: matter.id,
        steps: steps.map((s) => s.ref),
      })),
      payments: parts.refs.payments,
      summaries: parts.refs.summaries,
    }),
    input: {
      day,
      day_lines: dayLines({
        done: parts.done,
        episodes: parts.episodes,
        facts: parts.facts,
        payments: parts.payments,
        summaries: parts.summaries,
      }).join("\n"),
      projects: [...groups.values()],
      weekday: weekdayOf(day),
    },
  };
}

/** The days a night asks of `days`: its newest `DAYS`, oldest first. */
export const askedDaysOf = (days: string[]) => days.toSorted().slice(-DAYS);

/**
 * The night's day records: each of the newest `DAYS` closed days of `days` (a night's window; an older day of a long
 * hand run is a backfill, which needs his yes), oldest first, read once and asked when its digest changed. A day
 * with no episode is skipped, and so is one whose stored record holds the same digest. Each day is one call, stored
 * before the next reads its record as `earlier`, so a failed day is simply absent from the days after it. A failure
 * costs that day only.
 */
export async function dayRecords(
  days: string[],
  given?: { people: People; records?: MatterRecordsRead },
  step?: Step,
  where = READ_REPLIES
) {
  const run =
    step ?? (await begin("day-records", "main", { prompts: [PROMPT] }));
  const asked = askedDaysOf(days);
  const [first, last] = [asked[0], asked.at(-1)];
  if (!(first && last)) {
    return run.end({ calls: 0, stored: 0 });
  }
  const readAt = clock();
  // The night's own read of the records (`given`, none when that read failed), while nothing they were read from changed since; else read again.
  const kept =
    given?.records && isMatterRecordsCurrent(given.records) ? given : undefined;
  const people = kept?.people ?? (await readPeopleWithStamp());
  // Read once for every day asked: the matter records hold every episode and the ledger (the book needs them all), so
  // the days' episodes are those standing around the asked days, as far as `readEpisodeSpans` looks; the book as of
  // the last day is the records' input, as of today `dueContext`'s.
  const records = kept?.records ?? (await readMatterRecords(people));
  const shared = {
    all: records.episodes.filter(
      inDays({ from: daysBefore(first, 2), to: daysBefore(last, -2) })
    ),
    ledger: records.ledger,
    matters: matterBookAndRecordsOf(records, dayNow()),
    people,
    summaries: await currentSummaries(),
  };
  const book = liveMatterBook(records, last);
  let [calls, stored] = [0, 0];
  for (const day of asked) {
    const parts = await readDayParts(day, shared);
    // The index is built earlier in the night; a run without it records nothing and says so.
    if (typeof parts === "string") {
      throw new TypeError(parts);
    }
    const episodes = parts.episodes.map(({ episode }) => episode);
    if (episodes.length === 0) {
      continue;
    }
    const { digest, input } = dayRecordInputOf(day, parts, book, people.truth);
    if (readDayRecord(day, where)?.inputs === digest) {
      continue;
    }
    const earlier = [1, 2, 3].flatMap((n) => {
      const held = readDayRecord(daysBefore(day, n), where);
      return held
        ? [
            {
              day: held.day,
              summary: held.reply.summary,
              weekday: weekdayOf(held.day),
            },
          ]
        : [];
    });
    const made = await makeReplies(
      [
        {
          at: dayStart(day).toISOString(),
          call: {
            checked: (r) => {
              refuseIfDeletedSince(readAt);
              return DayRecord.parse(r);
            },
            day,
            firstAt: dayStart(day).toISOString(),
            input: { ...input, earlier },
            inputs: digest,
            keys: episodes.map((e) => e.id),
            reads: readsOf(
              episodes.flatMap((e) =>
                e.units.map((unit) => ({ source: "memory" as const, unit }))
              )
            ),
            starts: [0],
          },
          read: DAY_RECORD_READ,
        },
      ],
      run,
      where
    );
    calls += 1;
    stored += made.stored;
  }
  return run.end({ calls, stored });
}
