import { daysBefore } from "../../core/clock";
import { digest } from "../../core/hash";
import { isPromptFamily, readOwnerName } from "../../models/prompt-parts";
import type { Episode } from "../../records/episode";
import type { LedgerEntry } from "../../records/ledger-entry";
import { entryLine, isListed } from "../../records/ledger-entry";
import type {
  DayRecord,
  ModelAnalysisResult,
} from "../../records/model-analysis-result";
import { DAY_RECORD_READ } from "../../records/model-analysis-result";
import { KEEP_AT, SEARCHABLE_AT } from "../../records/unit";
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
import { BIRTHDAY_DAYS, readBirthdaysNear } from "../people/details";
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
  episodeLine,
  observationLine,
  unitLine,
  withIndex,
} from "../search/index-rows";
import type { LifeNames } from "../search/named-by-life";
import { lifeNamesOfEpisodes, lifeNamesOfTurns } from "../search/named-by-life";
import { READ_REPLIES } from "../store/memory-paths";
import { localDate, time } from "../time/zone-store";
import { daysOf } from "../time/zone-time";
import type { SourceDay } from "../units/coverage";
import { readCoverage } from "../units/coverage";
import { episodeRangesOf, readEpisodeSpans } from "../units/episode-span";
import { asData } from "../units/unit-lines";
import { byTime, euros, paid, paymentLine, placedOn } from "./payments";

// `bun life memory day <date>` and the connector's `read_day`: what happened that day (its episodes), what is due, its
// units (recorded conversations among them), its key observations and what Life changed.

/** Key observations shown under one episode (or in none), the most important first; the rest are counted. */
const EPISODE_FACTS = 10;

/** An episode of `read_day`: where he was during it (a stay, when the voice server says) and its key facts (`readBy`). */
export interface DayEpisode {
  episode: Episode;
  facts: string[];
  /** What was paid during it, in EUR, when payments are on and any was. */
  paid?: number;
  stay?: string;
  /** Who its units talked about without being in it (`talkedAboutOf`), by name. */
  talkedAbout?: string[];
}

/** A unit's episode among those shown (`readBy`'s pick), else undefined: its facts then sit under no episode. */
export const shownEpisode =
  (byEpisode: Map<string, Episode>, shown: Set<Episode>) => (unit: string) => {
    const m = byEpisode.get(unit);
    return m && shown.has(m) ? m : undefined;
  };

/**
 * The lines of `read_day`: the day's record when the night wrote one (`record`), the birthdays coming
 * (`birthdaysNear`), what is due that day (`dueOf`), what got done
 * (`doneOf`), what he did (its episodes in time order, each with where he was, what happened and its key facts), the
 * key facts in no episode, its units (conversations, chats, mail and the rest; those judged worth nothing only
 * counted; none shown when `units` is not given), then what Life changed for him.
 * `whereUnknown`: the voice server could not be read, so where he was is not shown.
 */
const episodeSectionLines = (
  owner: string,
  episodes: DayEpisode[],
  isWhereUnknown: boolean,
  names?: LifeNames
): string[] =>
  episodes.length === 0
    ? []
    : [
        `Episodes (what ${owner} did, in time order):`,
        ...episodes.flatMap(
          ({ facts: of, episode, paid: spent, stay, talkedAbout }) => [
            episodeLine(episode, names),
            ...(typeof stay === "string" && stay !== ""
              ? [`    Where ${owner} was: ${stay}`]
              : []),
            ...(talkedAbout !== undefined && talkedAbout.length > 0
              ? [`    Talked about: ${talkedAbout.join(", ")}`]
              : []),
            ...(typeof spent === "number" && spent !== 0
              ? [`    Paid: ${euros(spent)}`]
              : []),
            ...(episode.what === "" ? [] : [`    ${episode.what}`]),
            ...of.map((f) => `    ${f}`),
          ]
        ),
        ...(isWhereUnknown
          ? [
              `Where ${owner} was is unknown: the voice server could not be read.`,
            ]
          : []),
        "",
      ];

const unitSectionLines = (units: UnitRow[] | undefined): string[] => {
  if (units === undefined) {
    return [];
  }
  const isNoise = (u: UnitRow): boolean =>
    typeof u.importance === "number" && u.importance < SEARCHABLE_AT;
  const noise = units.filter(isNoise).length;
  const noiseSuffix = noise > 0 ? `; ${noise} worth nothing not listed` : "";
  return [
    `Units (${units.length}; \`fetch <unit id>\`${noiseSuffix}):`,
    ...units.filter((u) => !isNoise(u)).map((u) => unitLine(u)),
  ];
};

const labelledSection = (heading: string, lines: string[]): string[] =>
  lines.length > 0 ? [heading, ...lines, ""] : [];

type DayTextSection =
  | "born"
  | "done"
  | "due"
  | "facts"
  | "open"
  | "payments"
  | "summaries";

interface DayLinesInput extends Partial<Record<DayTextSection, string[]>> {
  actions?: readonly LedgerEntry[];
  covered?: SourceDay[];
  episodeNames?: LifeNames;
  episodes?: DayEpisode[];
  /** The day's record as the night wrote it (`dayRecordLines`), shown first. */
  record?: string[];
  units?: UnitRow[];
  whereUnknown?: boolean;
}

const actionSectionLines = (actions: readonly LedgerEntry[]): string[] =>
  actions.length > 0
    ? [
        "",
        "Actions (what Life changed, and why):",
        ...actions.map(
          (a) => `- ${time(a.at)} ${a.kind}: ${entryLine(a)} (${a.why})`
        ),
      ]
    : [];

export const dayLines = (input: DayLinesInput): string[] => {
  const owner = readOwnerName();
  return [
    ...labelledSection(
      "Day record (written by Life the night after):",
      input.record ?? []
    ),
    ...labelledSection(
      `Birthdays (this day and the next ${BIRTHDAY_DAYS}):`,
      input.born ?? []
    ),
    ...labelledSection(
      `Due (open items, most pressing first: to-dos, promises and ${owner}'s to-do items for this day or up to a week overdue, waiting items on their day, undated ones and replies ${owner} owes the day after and 3 days after):`,
      input.due ?? []
    ),
    ...labelledSection(
      `Open on no matter (as of today, most pressing first: every to-do, promise and to-do item of ${owner}'s Life follows no matter for):`,
      input.open ?? []
    ),
    ...labelledSection(
      "Done (matters that ended this day, and how):",
      input.done ?? []
    ),
    ...episodeSectionLines(
      owner,
      input.episodes ?? [],
      input.whereUnknown ?? false,
      input.episodeNames
    ),
    ...labelledSection(
      "Conversation summaries (long conversations recorded in person, written from every line; `fetch <ref>` opens one):",
      input.summaries ?? []
    ),
    ...labelledSection("Key observations in no episode:", input.facts ?? []),
    ...labelledSection(
      `Payments (${owner}'s accounts and wallet, in time order):`,
      input.payments ?? []
    ),
    ...unitSectionLines(input.units),
    ...coveredLines(input.covered ?? []),
    ...actionSectionLines(input.actions ?? []),
  ];
};

/**
 * A day's coverage as lines: which capturing sources were captured, which Life did not see (and why), which it cannot
 * tell. An empty list (no capturing source on) gives none.
 */
export function coveredLines(covered: SourceDay[]) {
  const named = (state: SourceDay["state"]) =>
    covered
      .filter((c) => c.state === state)
      .map((c) => `${c.label}${c.why ? ` (${c.why})` : ""}`)
      .join(state === "captured" ? ", " : "; ");
  const row = (title: string, state: SourceDay["state"]) =>
    named(state) ? [`- ${title}: ${named(state)}`] : [];
  return covered.length > 0
    ? [
        "",
        'Coverage (sources that capture on their own; "not seen" is not "quiet"):',
        ...row("Captured", "captured"),
        ...row("Not seen", "not_seen"),
        ...row("Unknown", "unknown"),
      ]
    : [];
}

/** The ids a day's lines rest on, for a day record's digest: never a name. */
export interface DayRefs {
  episodes: string[];
  facts: string[];
  payments: string[];
  summaries: string[];
}

/** Everything `dayLines` shows for one day, and the ids it rests on. */
export interface DayParts {
  actions: LedgerEntry[];
  born: string[];
  covered?: SourceDay[];
  done: string[];
  episodeNames?: LifeNames;
  due: string[];
  episodes: DayEpisode[];
  facts: string[];
  /** His owner steps (`ownerStepsOf`), whatever their day: shown only when section `open` is named. */
  open: string[];
  payments: string[];
  refs: DayRefs;
  summaries: string[];
  units: UnitRow[];
  whereUnknown: boolean;
}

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
        ranges[0]?.from ?? (span.from ? Date.parse(span.from) : undefined);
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

export const DAY_SECTIONS = [
  "record",
  "birthdays",
  "due",
  "open",
  "done",
  "episodes",
  "summaries",
  "facts",
  "units",
  "actions",
  "payments",
  "coverage",
] as const;
export type DaySection = (typeof DAY_SECTIONS)[number];

/** Safe page size for `read_day` section slices, well below the connector's 30,000-character agent budget. */
const DAY_SECTION_PAGE_CHARS = 20_000;
const DAY_CURSOR =
  /^day:(?<date>\d{4}-\d{2}-\d{2}):(?<version>[0-9a-f]{12})(?::(?<offset>\d+))?$/u;
const TOP_SUMMARY_ITEMS = 5;
const VERSION_HEX_LEN = 12;

const parseDayCursor = (
  cursor: string | undefined
): { date: string; offset: number; version: string } | undefined => {
  if (typeof cursor !== "string" || cursor === "") {
    return undefined;
  }
  const groups = DAY_CURSOR.exec(cursor)?.groups;
  if (!(groups?.date && groups.version)) {
    return undefined;
  }
  return {
    date: groups.date,
    offset: groups.offset ? Number.parseInt(groups.offset, 10) : 0,
    version: groups.version,
  };
};

const splitOversizedLine = (line: string, maxChars: number): string[] => {
  if (line.length <= maxChars) {
    return [line];
  }
  const out: string[] = [];
  for (let i = 0; i < line.length; i += maxChars) {
    out.push(line.slice(i, i + maxChars));
  }
  return out;
};

const daySectionsText = (
  date: string,
  parts: DayParts,
  recordLines: string[] | undefined,
  sections: readonly DaySection[],
  staleNote: string[],
  version: string,
  startOffset: number
): string => {
  const pick = new Set<DaySection>(sections);
  const filtered = dayLines({
    actions: pick.has("actions") ? parts.actions : [],
    born: pick.has("birthdays") ? parts.born : [],
    covered: pick.has("coverage") ? parts.covered : [],
    done: pick.has("done") ? parts.done : [],
    due: pick.has("due") ? parts.due : [],
    episodes: pick.has("episodes") ? parts.episodes : [],
    facts: pick.has("facts") ? parts.facts : [],
    open: pick.has("open") ? parts.open : [],
    payments: pick.has("payments") ? parts.payments : [],
    ...(pick.has("record") && recordLines !== undefined
      ? { record: recordLines }
      : {}),
    summaries: pick.has("summaries") ? parts.summaries : [],
    ...(pick.has("units") ? { units: parts.units } : {}),
    whereUnknown: pick.has("episodes") ? parts.whereUnknown : false,
  });
  const lines = filtered.flatMap((line) =>
    splitOversizedLine(line, DAY_SECTION_PAGE_CHARS)
  );
  const from = Math.max(0, Math.min(startOffset, lines.length));
  const page: string[] = [];
  let chars = staleNote.reduce((sum, line) => sum + line.length + 1, 0);
  let nextOffset = from;
  while (nextOffset < lines.length) {
    const line = lines[nextOffset] ?? "";
    if (page.length > 0 && chars + line.length + 1 > DAY_SECTION_PAGE_CHARS) {
      break;
    }
    page.push(line);
    chars += line.length + 1;
    nextOffset += 1;
  }
  const hasMore = nextOffset < lines.length;
  const moreNote = hasMore
    ? [
        `More: ${lines.length - nextOffset} lines remaining; call read_day with the same sections and cursor to continue.`,
      ]
    : [];
  const offsetSuffix = hasMore ? `:${nextOffset}` : "";
  const cursorLine = `Cursor: day:${date}:${version}${offsetSuffix}`;
  return asData([...staleNote, ...page, ...moreNote, cursorLine]);
};

const daySummaryText = (
  date: string,
  parts: DayParts,
  recordLines: string[] | undefined,
  staleNote: string[],
  cursor: string
): string =>
  asData([
    ...staleNote,
    `Day summary for ${date} (expand any section with \`read_day\` \`sections\` + \`cursor\`):`,
    ...(recordLines !== undefined && recordLines.length > 0
      ? [`- record: ${recordLines.length} lines (first: ${recordLines[0]})`]
      : []),
    `- birthdays: ${parts.born.length}`,
    `- due: ${parts.due.length}`,
    ...parts.due.slice(0, TOP_SUMMARY_ITEMS).map((line) => `  ${line}`),
    ...(parts.due.length > TOP_SUMMARY_ITEMS
      ? [`  (+${parts.due.length - TOP_SUMMARY_ITEMS} more in section "due")`]
      : []),
    `- open on no matter: ${parts.open.length} (section "open")`,
    `- done: ${parts.done.length}`,
    `- episodes: ${parts.episodes.length}`,
    ...parts.episodes
      .slice(0, TOP_SUMMARY_ITEMS)
      .map(({ episode }) => `  ${episodeLine(episode, parts.episodeNames)}`),
    ...(parts.episodes.length > TOP_SUMMARY_ITEMS
      ? [
          `  (+${parts.episodes.length - TOP_SUMMARY_ITEMS} more in section "episodes")`,
        ]
      : []),
    `- facts: ${parts.facts.length}`,
    `- units: ${parts.units.length}`,
    `- summaries: ${parts.summaries.length}`,
    `- actions: ${parts.actions.length}`,
    `- payments: ${parts.payments.length}`,
    ...(parts.covered !== undefined && parts.covered.length > 0
      ? coveredLines(parts.covered)
      : []),
    `Cursor: ${cursor}`,
  ]);

const cursorStateOf = (
  date: string,
  version: string,
  cursorArg: string | undefined
): { staleNote: string[]; startOffset: number } => {
  const hasCursor = typeof cursorArg === "string" && cursorArg !== "";
  const parsed = parseDayCursor(cursorArg);
  const isFresh =
    parsed !== undefined && parsed.date === date && parsed.version === version;
  return {
    staleNote:
      hasCursor && !isFresh
        ? [
            `Note: day ${date} changed since cursor ${cursorArg}; showing current state.`,
          ]
        : [],
    startOffset: isFresh ? parsed.offset : 0,
  };
};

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

/** A day's record as lines: its headline, its summary, then the people, projects, places and links it lists. */
export const dayRecordLines = (r: DayRecord): string[] => [
  `- ${r.headline}`,
  r.summary,
  ...(r.people.length > 0
    ? [
        "",
        "People:",
        ...r.people.map((p): string => {
          const refPart =
            typeof p.ref === "string" && p.ref !== "" ? ` (${p.ref})` : "";
          return `- ${p.name}${refPart}: ${p.role}`;
        }),
      ]
    : []),
  ...(r.projects.length > 0
    ? [
        "",
        "Projects:",
        ...r.projects.flatMap((p) => [
          `- ${p.project ?? "No project"}: ${p.what}`,
          ...(p.matters.length > 0
            ? [`    Matters: ${p.matters.join(", ")}`]
            : []),
        ]),
      ]
    : []),
  ...(r.places.length > 0
    ? ["", "Places:", ...r.places.map((p) => `- ${p.place}, ${p.from}-${p.to}`)]
    : []),
  ...(r.links.length > 0
    ? ["", "Links:", ...r.links.map((l) => `- ${l.day}: ${l.what}`)]
    : []),
];
