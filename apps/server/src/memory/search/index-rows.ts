import type { Database } from "bun:sqlite";

import { sliceWellFormedOf } from "../../core/clip-words";
import { redact } from "../../core/redact";
import type { SourceName } from "../../core/source-name";
import type { Episode } from "../../records/episode";
import { KEEP_AT } from "../../records/unit";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isDeleted, isGone } from "../corrections/deletions";
import { visibleSourceSqlOf } from "../corrections/hidden-sources";
import { OWNER } from "../identity/read-truth";
import { episodeText } from "../pages/doubts";
import {
  citesOf,
  generated,
  parsePage,
  renderLine,
  shownBody,
} from "../pages/page-format";
import { who as named } from "../people/who";
import { readIndex } from "../store/read-index";
import { SURE_AT } from "../units/quote-check";
import { kindOf } from "../units/sources";
import { asData } from "../units/unit-lines";
import { clip } from "../units/units";
import type { LifeNames } from "./named-by-life";
import { lifeNameWords } from "./named-by-life";

// The index's rows as the read path prints them (LIFE_STATE_DIR/memory/index.sqlite, written by index-writer.ts): an
// observation's line, a unit's, an episode's, a page with its observations, and the read under the usual heading.
// Reading only.

export const LIMIT = 12;

/** An episode's text, each person by their ref: what the read path prints and both rankings read. */
export const episodeTextNow = (m: Episode) =>
  episodeText(m, (ref) => named({ speaker: ref }));

/** An episode as the read path prints it: its id (to correct it), `episodeText`, and units to `fetch`. */
export const episodeLine = (m: Episode, names?: LifeNames) =>
  `- ${m.id} ${episodeTextNow(m)}${typeof m.start === "string" && m.start !== "" ? "" : ` (${m.day}, undated)`}${withNames(names, m.id)} [${m.units.slice(0, 3).join(" ")}]`;

/** Who Life's names add to a unit or an episode; nothing unless the door passed them. */
const withNames = (names: LifeNames | undefined, id: string) => {
  const found = names?.get(id);
  return found
    ? ` (with ${found.map((n) => lifeNameWords(n)).join(", ")})`
    : "";
};

export const QUOTE_MAX = 140;
const TITLE_MAX = 50;

export interface IndexRow {
  channel: SourceName;
  confidence: number;
  date: string;
  id: string;
  people: string | null;
  quote: string;
  ref?: string;
  speaker: string | null;
  text: string;
  title: string | null;
  type: string;
  unit?: string;
  unitHash?: string | null;
  when: string | null;
}

/** Who said it, when not him: "by" a sender (exact), "heard as" a voice (the voice server names one wrongly about 5% of the time). Labelled, never filtered. */
const byOf = ({ channel, ref, speaker }: IndexRow, names?: LifeNames) => {
  if (typeof speaker !== "string" || speaker === "" || speaker === OWNER) {
    return "";
  }
  // A voice nobody named: the name of its turn, when the door passed one.
  const name = speaker.startsWith("unknown:")
    ? names?.get(ref ?? "")?.[0]
    : undefined;
  if (name) {
    return ` heard as ${lifeNameWords(name)}`;
  }
  return ` ${kindOf(channel) === "voice" ? "heard as" : "by"} ${named({ speaker })}`;
};

/** An observation hit, with its date if it carries one, who said it when not him, a doubt, and where it comes from: `(channel "unit title"; people ids)`. */
export const observationLine = (r: IndexRow, names?: LifeNames) => {
  const q = r.quote.replaceAll(/\s+/g, " ");
  const from = `${r.channel} "${clip(r.title ?? "", TITLE_MAX)}"${typeof r.people === "string" && r.people !== "" ? `; ${r.people}` : ""}`;
  const about = `${typeof r.when === "string" && r.when !== "" ? ` (for ${r.when})` : ""}${byOf(r, names)}${r.confidence < SURE_AT ? " (unsure)" : ""}`;
  return `- ${r.id} ${r.date} ${r.type}: ${r.text}${about} "${q.length > QUOTE_MAX ? `${sliceWellFormedOf(q, QUOTE_MAX)}…` : q}" (${from})`;
};

export interface UnitRow {
  date: string;
  id: string;
  /** Its verdict's, or null when it has none yet. */
  importance?: number | null;
  source: SourceName;
  title: string;
  topics: string;
}

export const unitLine = (u: UnitRow, names?: LifeNames) =>
  `- ${u.id} ${u.date} ${u.source}: ${clip(u.title, 80)}${u.topics ? ` [${u.topics}]` : ""}${withNames(names, u.id)}`;

export const COLUMNS = `o.id, o.date, o.type, o.text, o.quote, o.channel, o.confidence, o."when", o.speaker, o.ref, o.unit,
  (select made_hash from observation_lines where id = o.id) as unitHash,
  (select title from units where id = o.unit) as title,
  (select group_concat(replace(replace(person, 'person:', ''), 'unknown:', ''), ', ') from unit_people where unit = o.unit) as people`;
export const CURRENT = "o.superseded_by is null";

/** Shared observation columns + join needed by `isIndexedObsDeleted` across index search and page-deletion reads. */
export interface IndexedObs {
  channel: string;
  id: string;
  ref: string;
  unit: string;
  unitHash: string | null;
}
export const OBS_DELETION_COLUMNS =
  "o.id, o.unit, o.channel, o.ref, l.made_hash as unitHash";
export const OBS_DELETION_JOIN = "left join observation_lines l on l.id = o.id";

/** Whether an indexed observation row (`OBS_DELETION_COLUMNS` + `OBS_DELETION_JOIN`) was deleted by id, ref, unit or old unit hash. */
export const isIndexedObsDeleted = (o: IndexedObs, d: Deletions) =>
  isDeleted({ ...o, unitHash: o.unitHash ?? undefined }, d);

/** An observation's and a unit's text, as both rankings read them (`unit_search` holds a unit's). */
export const OBSERVATION_TEXT = "o.text || char(10) || o.quote";
export const UNIT_TEXT =
  "coalesce(s.title, '') || char(10) || coalesce(s.summary, '') || char(10) || coalesce(s.topics, '')";

/** Current, non-deleted, visible-source observations matching `clause` (importance >= `KEEP_AT`), ordered by `orderBy`. */
export function readVisibleObservations(
  db: Database,
  clause: string,
  value: string,
  orderBy = "o.date desc, o.at desc",
  deleted = deletionsNow()
): IndexRow[] {
  const visible = visibleSourceSqlOf("o.channel");
  return db
    .query<IndexRow, [string, string]>(
      `select ${COLUMNS} from observations o ${clause} and o.importance >= ${KEEP_AT} and ${CURRENT}
       and ${visible.sql} order by ${orderBy}`
    )
    .all(value, ...visible.args)
    .filter((r) => !isDeleted(r, deleted));
}

/** The observations `clause` finds worth a page line, newest first: `limit` of them (-1: all). */
export function latest(
  db: Database,
  clause: string,
  value: string,
  limit = LIMIT
) {
  const rows = readVisibleObservations(db, clause, value);
  return limit < 0 ? rows : rows.slice(0, limit);
}

const NOT_BUILT =
  "Life's memory index isn't built yet (bun life memory index).";

/** `lines` from the index under the usual heading, or a read's data as it is; says so when it isn't built. */
export function withIndex(read: (db: Database) => string[]): string;
export function withIndex<T extends object>(
  read: (
    db: Database
  ) => string[] | (T extends PromiseLike<unknown> ? never : T)
): string | T;
export function withIndex<T extends object>(
  read: (db: Database) => string[] | T
): string | T {
  const out = readIndex((db) => ({ value: read(db) }));
  if (out === null) {
    return NOT_BUILT;
  }
  return Array.isArray(out.value) ? asData(out.value) : out.value;
}

/** The page's text without its frozen sections (`shownBody`), each Between us line followed by the days of its first and latest evidence. */
export function withSpans(text: string, dateOf: (id: string) => string[]) {
  const parsed = parsePage(text);
  let body = shownBody(text);
  for (const l of parsed ? generated(parsed).between_us : []) {
    const days = l.cites.flatMap(dateOf).toSorted();
    const rendered = renderLine("between_us", l);
    // A function, so a `$` in the line is never read as a replacement pattern.
    body = body.replace(rendered, () =>
      days.length > 0
        ? `${rendered} (since ${days[0]} · last evidence ${days.at(-1)})`
        : rendered
    );
  }
  return body;
}

/** The ids among `ids` whose observation he deleted: the id itself, or its words (`isIndexedObsDeleted` on its index row and the unit version it was read from). */
export function deletedObservationsOf(
  db: Database,
  ids: readonly string[],
  d: Deletions
) {
  const rows = db
    .query<IndexedObs, [string]>(
      `select ${OBS_DELETION_COLUMNS} from observations o ${OBS_DELETION_JOIN}
        where o.id in (select value from json_each(?))`
    )
    .all(JSON.stringify([...new Set(ids)]));
  return new Set([
    ...ids.filter((id) => isGone(id, d)),
    ...rows.filter((r) => isIndexedObsDeleted(r, d)).map((r) => r.id),
  ]);
}

/** `lines` without those citing an observation in `gone`: a page line rests on its cites, so his deletion takes it at read. */
export const withoutLinesCiting = (
  lines: readonly string[],
  gone: ReadonlySet<string>
) => lines.filter((l) => !citesOf(l).some((id) => gone.has(id)));

/** A page's text without the lines citing an observation he deleted, before the night rebuilds it. */
export function pageTextNow(
  db: Database,
  text: string,
  d: Deletions = deletionsNow()
) {
  const lines = text.split("\n");
  return withoutLinesCiting(
    lines,
    deletedObservationsOf(db, lines.flatMap(citesOf), d)
  ).join("\n");
}

/** A page, whole but for the lines his deletions took (`pageTextNow`), with when it was built and where the observations newer than it are (`newer`); nothing when there is none. */
export function pageBlock(db: Database, text: string | null, newer: string) {
  const meta =
    typeof text === "string" && text !== "" ? parsePage(text)?.meta : undefined;
  const dates = db.query<{ date: string }, [string]>(
    "select date from observations where id = ?"
  );
  return typeof text === "string" && text !== "" && meta
    ? [
        `(page built ${meta.built.slice(0, 16).replace("T", " ")} UTC: newer observations are ${newer}, not on it yet)`,
        redact(
          withSpans(pageTextNow(db, text), (id) =>
            dates.all(id).map((r) => r.date)
          )
        ),
      ]
    : [];
}

/** A page, whole, then the observations found for it. */
export function pageAndLatest(
  db: Database,
  text: string | null,
  found: string[]
) {
  const page = pageBlock(db, text, "below");
  return [
    ...(page.length > 0 ? [...page, ""] : []),
    "Latest observations:",
    ...(found.length > 0 ? found : ["(none)"]),
  ];
}

export const section = (title: string, lines: string[]) =>
  lines.length > 0 ? ["", title, ...lines] : [];

/** The units of `ids`, in their order (skipping any deleted since the last rebuild). */
export const unitRowsOf = (
  db: Database,
  ids: string[],
  d: Deletions = deletionsNow()
): UnitRow[] => {
  const byId = new Map(
    db
      .query<UnitRow, [string]>(
        "select id, date, source, title, topics from units where id in (select value from json_each(?))"
      )
      .all(JSON.stringify(ids))
      .map((r) => [r.id, r])
  );
  return ids
    .flatMap((id) => byId.get(id) ?? [])
    .filter((u) => !isGone(u.id, d));
};
