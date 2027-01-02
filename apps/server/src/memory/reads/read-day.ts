import { daysBefore } from "../../core/clock";
import { digest } from "../../core/hash";
import { isPromptFamily } from "../../models/prompt-parts";
import type { Episode } from "../../records/episode";
import type { LedgerEntry } from "../../records/ledger-entry";
import { isListed } from "../../records/ledger-entry";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import { DAY_RECORD_READ } from "../../records/model-analysis-result";
import { KEEP_AT } from "../../records/unit";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import {
  isDeleted,
  isGone,
  isHiddenUntilRedone,
  shownKeyOf,
} from "../corrections/deletions";
import {
  isSourceHidden,
  visibleSourceSqlOf,
} from "../corrections/hidden-sources";
import { readBy } from "../episodes/read-episodes";
import { tiesNow } from "../identity/ties";
import { withoutHiddenEpisodes } from "../index/hidden-source-reads";
import { readEpisodesOverlapping } from "../index/memory-reads";
import { readLedgerNearDay } from "../ledger/ledger-store";
import { dueContext, dueOf } from "../lookups/read-open-items";
import type { MatterBookAndRecords } from "../matters/matters";
import type { HeldSummary } from "../people/conversation-summaries";
import {
  currentSummaries,
  summaryLine,
  summaryRefOf,
} from "../people/conversation-summaries";
import { readBirthdaysNear } from "../people/details";
import type { Mention } from "../people/mentions";
import { readMentionsOn, talkedAboutOf } from "../people/mentions";
import { readStays, stayOf, where as whereOf } from "../people/places";
import type { People } from "../people/read-people";
import { placementOf, readPeople } from "../people/read-people";
import { READS, readRepliesOfMonths } from "../people/read-replies";
import type { IndexRow, UnitRow } from "../search/index-rows";
import {
  COLUMNS,
  CURRENT,
  observationLine,
  withIndex,
} from "../search/index-rows";
import { lifeNamesOfEpisodes, lifeNamesOfTurns } from "../search/named-by-life";
import { READ_REPLIES } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { daysOf } from "../time/zone-time";
import { readCoverage } from "../units/coverage";
import { episodeRangesOf, readEpisodeSpans } from "../units/episode-span";
import { asData } from "../units/unit-lines";
import type { DayEpisode, DayParts, DaySection } from "./day-format";
import {
  cursorStateOf,
  dayLines,
  dayRecordLines,
  daySectionsText,
  daySummaryText,
} from "./day-format";
import { byTime, paid, paymentLine, placedOn } from "./payments";

export {
  coveredLines,
  DAY_SECTIONS,
  dayLines,
  type DayParts,
} from "./day-format";

// `bun life memory day <date>` and the connector's `read_day`: what happened that day (its episodes), what is due, its
// units (recorded conversations among them), its key observations and what Life changed.

/** Key observations shown under one episode (or in none), the most important first; the rest are counted. */
const EPISODE_FACTS = 10;

/** A unit's episode among those shown (`readBy`'s pick), else undefined: its facts then sit under no episode. */
export const shownEpisode =
  (byEpisode: Map<string, Episode>, shown: Set<Episode>) => (unit: string) => {
    const m = byEpisode.get(unit);
    return m && shown.has(m) ? m : undefined;
  };

/** What many days' reads share: read once by a caller asking them all (`dayRecords`), else each is read. */
export interface DayShared {
  /** The episodes standing around the days asked, as far as `readEpisodeSpans` looks, not only the day's. */
  all: Episode[];
  ledger: readonly LedgerEntry[];
  /** The matter book as of today (`dueContext`). */
  matters: MatterBookAndRecords;
  people: People;
  summaries: readonly HeldSummary[];
}

const episodesOnDay = (
  date: string,
  spans: Map<
    Episode,
    ReturnType<typeof readEpisodeSpans> extends Map<Episode, infer S>
      ? S
      : never
  >
): Episode[] => {
  const dayRanges = episodeRangesOf({
    allDay: true,
    from: date,
    to: daysBefore(date, -1),
  });
  return [...spans]
    .flatMap(([episode, span]) => {
      const ranges = episodeRangesOf(span);
      if (span.allDay || ranges.length > 0) {
        if (
          !ranges.some((r) =>
            dayRanges.some((d) => r.from < d.to && d.from < r.to)
          )
        ) {
          return [];
        }
      } else {
        // Keep the written dates visible when the evidence cannot resolve an interval.
        const [a, b] = daysOf(episode);
        if (a <= b ? date < a || date > b : date < b || date > a) {
          return [];
        }
      }
      const start =
        ranges[0]?.from ??
        (typeof span.from === "string" && span.from !== ""
          ? Date.parse(span.from)
          : undefined);
      return [{ episode, start }];
    })
    .sort((a, b) => {
      if (typeof a.start === "number" && typeof b.start === "number") {
        return a.start - b.start;
      }
      return (
        Number(b.start !== undefined) - Number(a.start !== undefined) ||
        (a.episode.start ?? a.episode.day).localeCompare(
          b.episode.start ?? b.episode.day
        )
      );
    })
    .map(({ episode }) => episode);
};

const buildDayEpisode = (
  episode: Episode,
  observationsOf: (m: Episode | undefined) => string[],
  ctx: {
    mentions: Awaited<ReturnType<typeof readMentionsOn>>;
    ofDays: Awaited<ReturnType<typeof placedOn>>;
    people: Awaited<ReturnType<typeof readPeople>>;
    place: (m: Mention) => string | undefined;
    spans: ReturnType<typeof readEpisodeSpans>;
    stays: Awaited<ReturnType<typeof readStays>> | null;
  }
): DayEpisode => {
  const s = ctx.spans.get(episode);
  const stay =
    s !== undefined &&
    !s.allDay &&
    typeof s.from === "string" &&
    typeof s.to === "string" &&
    ctx.stays !== null
      ? stayOf(s.from, s.to, ctx.stays)
      : undefined;
  const its = ctx.ofDays.list.filter((p) => p.episode === episode);
  return {
    episode,
    facts: observationsOf(episode),
    ...(its.length > 0 ? { paid: paid(its) } : {}),
    stay: stay === undefined ? undefined : whereOf(stay),
    talkedAbout: talkedAboutOf(
      episode,
      ctx.mentions,
      ctx.place,
      ctx.people.refOf
    ).map(ctx.people.nameOf),
  };
};

interface AssembleDayPartsArgs {
  actions: LedgerEntry[];
  born: string[];
  byEpisode: Map<string, Episode>;
  context: Awaited<ReturnType<typeof dueContext>>;
  date: string;
  episodes: Episode[];
  held: Awaited<ReturnType<typeof currentSummaries>>;
  mentions: Awaited<ReturnType<typeof readMentionsOn>>;
  ofDays: Awaited<ReturnType<typeof placedOn>>;
  people: Awaited<ReturnType<typeof readPeople>>;
  spans: ReturnType<typeof readEpisodeSpans>;
  stays: Awaited<ReturnType<typeof readStays>> | null;
  withLifeNames: boolean;
}

const assembleDayParts = (args: AssembleDayPartsArgs): DayParts | string => {
  const ties = tiesNow(args.people);
  const place = (m: Mention): string | undefined =>
    placementOf(m, args.people, ties)?.ref;
  const deleted = deletionsNow();
  const epCtx = {
    mentions: args.mentions,
    ofDays: args.ofDays,
    people: args.people,
    place,
    spans: args.spans,
    stays: args.stays,
  };
  const visible = {
    channel: visibleSourceSqlOf("o.channel"),
    source: visibleSourceSqlOf("source"),
  };
  return withIndex((db) => {
    const of = shownEpisode(args.byEpisode, new Set(args.episodes));
    const facts = Map.groupBy(
      db
        .query<IndexRow & { unit: string }, [string, string]>(
          `select ${COLUMNS} from observations o where o.date = ? and o.importance >= ${KEEP_AT} and ${CURRENT}
           and ${visible.channel.sql} order by o.importance desc, o.at`
        )
        .all(args.date, ...visible.channel.args)
        .filter((f) => !isDeleted(f, deleted)),
      (f) => of(f.unit)
    );
    const factNames = args.withLifeNames
      ? lifeNamesOfTurns(
          db,
          [...facts.values()].flat().map((f) => f.ref ?? "")
        )
      : undefined;
    const observationsOf = (m: Episode | undefined): string[] => {
      const all = facts.get(m) ?? [];
      return [
        ...all
          .slice(0, EPISODE_FACTS)
          .map((r) => observationLine(r, factNames)),
        ...(all.length > EPISODE_FACTS
          ? [
              `(+${all.length - EPISODE_FACTS} more: \`search\` with \`from\` and \`to\` ${args.date})`,
            ]
          : []),
      ];
    };
    const units = db
      .query<UnitRow, [string, string]>(
        `select id, date, source, title, topics, importance from units where date = ? and ${visible.source.sql} order by source, title`
      )
      .all(args.date, ...visible.source.args)
      .filter((u) => !isGone(u.id, deleted));
    return {
      actions: args.actions,
      born: args.born,
      covered: readCoverage(db, args.date, args.date).days.get(args.date),
      done: args.context.done,
      episodeNames: args.withLifeNames
        ? lifeNamesOfEpisodes(db, args.episodes)
        : undefined,
      due: dueOf(args.date, args.context),
      episodes: args.episodes.map((ep) =>
        buildDayEpisode(ep, observationsOf, epCtx)
      ),
      facts: observationsOf(undefined),
      open: args.context.open,
      payments:
        args.ofDays.error === undefined
          ? args.ofDays.list.toSorted(byTime).map(paymentLine)
          : [`- Payments unknown: ${args.ofDays.error}`],
      refs: {
        episodes: args.episodes.map((e) => e.id),
        facts: [...facts.values()].flatMap((all) =>
          all.slice(0, EPISODE_FACTS).map((f) => f.id)
        ),
        payments: args.ofDays.list.map((p) => p.payment.id),
        summaries: args.held.map(summaryRefOf),
      },
      summaries: args.held.map(summaryLine),
      units,
      whereUnknown: args.episodes.length > 0 && args.stays === null,
    };
  });
};

/** Everything `dayLines` shows for `date`, with the ids it rests on; `shared` spares a caller asking many days. */
export const readDayParts = async (
  date: string,
  shared?: DayShared,
  /** Life's names, for a read a person or an agent sees; never for one a model's stored prose is made from. */
  withLifeNames = false
): Promise<DayParts | string> => {
  const people = shared?.people ?? (await readPeople());
  const actions = (shared?.ledger ?? readLedgerNearDay(date)).filter(
    (a) => isListed(a) && localDate(a.at) === date
  );
  const all = withoutHiddenEpisodes(
    shared?.all ??
      readEpisodesOverlapping(
        { from: daysBefore(date, 1), to: daysBefore(date, -1) },
        readCorrections()
      )
  );
  const spans = readEpisodeSpans(all, date, date);
  const episodes = episodesOnDay(date, spans);
  const [bornList, stays, context, summariesList] = await Promise.all([
    readBirthdaysNear(people, date),
    voiceServerMissing() === undefined
      ? readStays({ at: date }).catch(() => null)
      : Promise.resolve([]),
    dueContext(date, people, shared?.matters),
    // Conversation summaries are of recorded conversations alone: they hide with voice.
    isSourceHidden("voice")
      ? Promise.resolve([])
      : shared?.summaries
        ? Promise.resolve(shared.summaries)
        : currentSummaries(),
  ]);
  const born = bornList.map(
    (b) => `- ${b.name} (\`person ${b.id}\`): ${b.text}`
  );
  const ofDays = await placedOn(
    date,
    date,
    all,
    () => Promise.resolve(stays ?? []),
    spans
  );
  return assembleDayParts({
    actions,
    born,
    byEpisode: readBy(all),
    context,
    date,
    episodes,
    held: summariesList.filter((h) => localDate(h.at) === date),
    mentions: await readMentionsOn(date, undefined, people.resolve),
    ofDays,
    people,
    spans,
    stays,
    withLifeNames,
  });
};

const VERSION_HEX_LEN = 12;

/** `read_day`: the day's lines, its record first when the night wrote one (`dayRecordLines`). */
export const day = async (
  date: string,
  options?: {
    cursor?: string;
    sections?: readonly DaySection[];
    view?: "full" | "summary";
  }
): Promise<string> => {
  const parts = await readDayParts(date, undefined, true);
  if (typeof parts === "string") {
    return parts;
  }
  const record = readDayRecord(date);
  const recordLines =
    record === undefined ? undefined : dayRecordLines(record.reply);
  const full = dayLines({
    ...parts,
    open: [],
    ...(recordLines === undefined ? {} : { record: recordLines }),
  });
  // Default call (no view, no sections, no cursor): preserve exact historical output byte-for-byte.
  const hasSections =
    options?.sections !== undefined && options.sections.length > 0;
  const hasCursor =
    typeof options?.cursor === "string" && options.cursor !== "";
  if (
    options === undefined ||
    (options.view !== "summary" && !hasSections && !hasCursor)
  ) {
    return asData(full);
  }
  const version = digest(
    "sha256",
    [...full, ...parts.open].join("\n"),
    VERSION_HEX_LEN
  );
  const { staleNote, startOffset } = cursorStateOf(
    date,
    version,
    options.cursor
  );
  if (hasSections && options.sections !== undefined) {
    return daySectionsText(
      date,
      parts,
      recordLines,
      options.sections,
      staleNote,
      version,
      startOffset
    );
  }
  return daySummaryText(
    date,
    parts,
    recordLines,
    staleNote,
    `day:${date}:${version}`
  );
};

type DayRecordLine = Extract<
  ModelAnalysisResult,
  { read: typeof DAY_RECORD_READ }
>;
const { prompt: DAY_RECORD_PROMPT } = READS.day_record;

/** The newest day record of each day, from the lines made by the read's prompt, any version (`isPromptFamily`). */
export const dayRecordsOf = (
  lines: ModelAnalysisResult[]
): Map<string, DayRecordLine> => {
  const kept = new Map<string, DayRecordLine>();
  const matching = lines.filter(
    (reply): reply is DayRecordLine =>
      reply.read === DAY_RECORD_READ &&
      isPromptFamily(reply.madeBy.prompt, DAY_RECORD_PROMPT)
  );
  for (const reply of matching) {
    const held = kept.get(reply.day);
    if (held === undefined || held.at < reply.at) {
      kept.set(reply.day, reply);
    }
  }
  return kept;
};

const MONTH_PREFIX_LEN = 7;
const ADJACENT_DAY = 1;

/**
 * A day's record, none while it holds words he deleted since (it shows again once a night redoes it). It can be filed in
 * the adjacent UTC month when the local start or its projection crossed a month edge.
 */
export const readDayRecord = (
  date: string,
  where = READ_REPLIES
): DayRecordLine | undefined => {
  const record = dayRecordsOf(
    readRepliesOfMonths(
      [
        ...new Set(
          [
            daysBefore(date, ADJACENT_DAY),
            date,
            daysBefore(date, -ADJACENT_DAY),
          ].map((d) => d.slice(0, MONTH_PREFIX_LEN))
        ),
      ],
      "day_record",
      where
    ).flat()
  ).get(date);
  return record &&
    isHiddenUntilRedone(shownKeyOf.dayRecord(date), record.at, deletionsNow())
    ? undefined
    : record;
};
