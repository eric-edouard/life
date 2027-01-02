import { readOwnerName } from "../../models/prompt-parts";
import type { Episode } from "../../records/episode";
import type { LedgerEntry } from "../../records/ledger-entry";
import { entryLine } from "../../records/ledger-entry";
import type { DayRecord } from "../../records/model-analysis-result";
import { SEARCHABLE_AT } from "../../records/unit";
import { BIRTHDAY_DAYS } from "../people/details";
import type { UnitRow } from "../search/index-rows";
import { episodeLine, unitLine } from "../search/index-rows";
import type { LifeNames } from "../search/named-by-life";
import { time } from "../time/zone-store";
import type { SourceDay } from "../units/coverage";
import { asData } from "../units/unit-lines";
import { euros } from "./payments";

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

/**
 * A day's coverage as lines: which capturing sources were captured, which Life did not see (and why), which it cannot
 * tell. An empty list (no capturing source on) gives none.
 */
export function coveredLines(covered: SourceDay[]) {
  const named = (state: SourceDay["state"]) =>
    covered
      .filter((c) => c.state === state)
      .map(
        (c) =>
          `${c.label}${typeof c.why === "string" && c.why !== "" ? ` (${c.why})` : ""}`
      )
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

/**
 * The lines of `read_day`: the day's record when the night wrote one (`record`), the birthdays coming
 * (`birthdaysNear`), what is due that day (`dueOf`), what got done
 * (`doneOf`), what he did (its episodes in time order, each with where he was, what happened and its key facts), the
 * key facts in no episode, its units (conversations, chats, mail and the rest; those judged worth nothing only
 * counted; none shown when `units` is not given), then what Life changed for him.
 * `whereUnknown`: the voice server could not be read, so where he was is not shown.
 */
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

const parseDayCursor = (
  cursor: string | undefined
): { date: string; offset: number; version: string } | undefined => {
  if (typeof cursor !== "string" || cursor === "") {
    return undefined;
  }
  const groups = DAY_CURSOR.exec(cursor)?.groups;
  if (
    !(
      groups !== undefined &&
      typeof groups.date === "string" &&
      groups.date !== "" &&
      typeof groups.version === "string" &&
      groups.version !== ""
    )
  ) {
    return undefined;
  }
  return {
    date: groups.date,
    offset:
      typeof groups.offset === "string" && groups.offset !== ""
        ? Number.parseInt(groups.offset, 10)
        : 0,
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

export const daySectionsText = (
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

export const daySummaryText = (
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

export const cursorStateOf = (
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
