import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { MIN } from "../../core/clock";
import { CANDIDATES } from "../../core/embedder";
import { openReadOnly } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import { chatGroups } from "../../records/source";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { deletedEventsOf, isGone } from "../corrections/deletions";
import { normalize } from "../identity/unit-names";
import { parseRef } from "../refs/refs";
import { PASSAGES } from "../store/memory-paths";
import { dayRanges } from "../time/zone-store";
import type { DayRange } from "../time/zone-time";
import { inRanges } from "../time/zone-time";
import { enabledSources, kindOf } from "./sources";
import { textOf } from "./units";

// Rebuildable source text, independent of index.sqlite. Each passage belongs to its first message's unit.
export const PASSAGE_GAP = 30 * MIN;
const MAX_MESSAGES = 12;
const MAX_CHARS = 700;
/** Cache a call with two records (`phoneCall.history`) as text. An observed outcome conflict survives without its exact window. */
function passageEvent(e: SourceEvent): SourceEvent {
  const { phoneCall, ...message } = e;
  return phoneCall?.history === undefined
    ? { ...e, text: textOf(e) }
    : { ...message, text: textOf(e, false) };
}

/** A chat's consecutive messages, anchored after a natural silence; writing a neighboring day keeps the same cuts. */
export function passagesOf(events: SourceEvent[]) {
  const passages: SourceEvent[][] = [];
  // A phone call is searched by its line, as every reader shows it.
  const chats = chatGroups(events.map(passageEvent));
  for (const list of chats.values()) {
    let open: SourceEvent[] = [];
    let chars = 0;
    for (const e of list.toSorted(
      (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)
    )) {
      const last = open.at(-1);
      if (
        last &&
        kindOf(e.source) === "chat" &&
        open.length < MAX_MESSAGES &&
        chars + e.text.length <= MAX_CHARS &&
        Date.parse(e.at) - Date.parse(last.at) <= PASSAGE_GAP
      ) {
        open.push(e);
        chars += e.text.length;
      } else {
        open = [e];
        chars = e.text.length;
        passages.push(open);
      }
    }
  }
  return passages;
}

export interface Passage {
  end: string;
  events: SourceEvent[];
  hash: string;
  id: string;
  source: string;
  start: string;
  text: string;
  unit: string;
}
type Stored = Omit<Passage, "events"> & { events: string };

export function readPassageFilter(range: DayRange, mail?: boolean) {
  const ranges = dayRanges(range.from, range.to);
  const bounded = !!(range.from || range.to);
  const hasMessage = bounded
    ? `and (start >= r.value ->> 0 or end < r.value ->> 1 or exists (
         select 1 from json_each(events) e
         where e.value ->> 'at' >= r.value ->> 0 and e.value ->> 'at' < r.value ->> 1
       ))`
    : "";
  const sources = enabledSources()
    .filter((s) => mail === undefined || (s.kind === "mail") === mail)
    .map((s) => s.name);
  return {
    args: [
      JSON.stringify(ranges.map(({ from, to }) => [from ?? "", to])),
      JSON.stringify(sources),
    ],
    bounded,
    ranges,
    sources,
    sql: `exists (select 1 from json_each(?) r where end >= r.value ->> 0 and start < r.value ->> 1 ${hasMessage}) and source in (select value from json_each(?))`,
  };
}

/** Applies live deletions to a cached passage row: null when the whole unit or every message in it is gone. */
function visiblePassageOf(
  row: { events: SourceEvent[]; source: string; text: string; unit: string },
  d: Deletions
) {
  if (isGone(row.unit, d)) {
    return null;
  }
  const events = deletedEventsOf(row.source, row.events, d).map(passageEvent);
  if (events.length === 0) {
    return null;
  }
  const text = events.map((e) => e.text).join("\n");
  const changed = events.length !== row.events.length || text !== row.text;
  return { changed, events, text };
}

/** Whether `d` holds any message-level deletion or cut that could touch one of `sources`. */
function hasMessageDeletionFor(sources: readonly string[], d: Deletions) {
  const sourceSet = new Set(sources);
  const touches = (ref: string) => {
    const parsed = parseRef(ref);
    if ("error" in parsed || parsed.kind === "conversation") {
      return true;
    }
    return parsed.kind === "message" && sourceSet.has(parsed.source);
  };
  for (const ref of d.refs) {
    if (touches(ref)) {
      return true;
    }
  }
  for (const ref of d.cuts.keys()) {
    if (touches(ref)) {
      return true;
    }
  }
  return false;
}

/** Filters cached passage candidates against live deletions/cuts so deleted text never matches before rebuild. */
function filteredPassageCandidates(
  db: Database,
  f: ReturnType<typeof readPassageFilter>,
  where: string,
  args: string[],
  terms: string[],
  mail: boolean,
  hasVector: boolean,
  d: Deletions
) {
  const needsEvents = hasMessageDeletionFor(f.sources, d);
  const matching = needsEvents
    ? db
        .query<
          {
            events: string;
            id: string;
            source: string;
            text: string;
            unit: string;
          },
          string[]
        >(
          `select id, unit, source, text, events from passages where ${where} order by end desc`
        )
        .all(...args)
        .filter((row) => {
          const visible = visiblePassageOf(
            { ...row, events: JSON.parse(row.events) as SourceEvent[] },
            d
          );
          if (!visible) {
            return false;
          }
          const norm = normalize(visible.text);
          return terms.length > 0 && terms.every((t) => norm.includes(t));
        })
    : db
        .query<{ id: string; unit: string }, string[]>(
          `select id, unit from passages where ${where} order by end desc`
        )
        .all(...args)
        .filter((row) => !isGone(row.unit, d));
  const heldUnits = new Set<string>();
  const held: string[] = [];
  for (const row of matching) {
    if (mail) {
      if (heldUnits.has(row.unit)) {
        continue;
      }
      heldUnits.add(row.unit);
    }
    if (held.length < CANDIDATES) {
      held.push(row.id);
    }
  }
  let hashes: { hash: string; id: string }[] = [];
  if (hasVector) {
    hashes = needsEvents
      ? db
          .query<
            {
              events: string;
              hash: string;
              id: string;
              source: string;
              text: string;
              unit: string;
            },
            string[]
          >(
            `select id, unit, source, hash, text, events from passages where ${f.sql}`
          )
          .all(...f.args)
          .flatMap((row) => {
            const visible = visiblePassageOf(
              { ...row, events: JSON.parse(row.events) as SourceEvent[] },
              d
            );
            // Exclude stale pre-deletion embeddings so deleted words cannot match semantically before rebuild.
            return visible && !visible.changed
              ? [{ hash: row.hash, id: row.id }]
              : [];
          })
      : db
          .query<{ hash: string; id: string; unit: string }, string[]>(
            `select id, unit, hash from passages where ${f.sql}`
          )
          .all(...f.args)
          .filter((row) => !isGone(row.unit, d))
          .map(({ hash, id }) => ({ hash, id }));
  }
  return { count: mail ? heldUnits.size : matching.length, hashes, held };
}

/** Candidate ids/hashes only: texts and source events are loaded only after ranking. */
export function readPassageCandidates(
  words: string,
  range: DayRange,
  mail = false,
  path = PASSAGES,
  hasVector = false
) {
  if (!existsSync(path)) {
    return {
      count: 0,
      hashes: [] as { id: string; hash: string }[],
      held: [] as string[],
    };
  }
  const db = openReadOnly(path);
  const f = readPassageFilter(range, mail);
  const terms = normalize(words).split(" ").filter(Boolean);
  const where = `${f.sql} and ${terms.length ? terms.map(() => "instr(normalized, ?) > 0").join(" and ") : "0"}`;
  const args = [...f.args, ...terms];
  const d = deletionsNow();
  try {
    if (d.refs.size > 0 || d.cuts.size > 0) {
      return filteredPassageCandidates(
        db,
        f,
        where,
        args,
        terms,
        mail,
        hasVector,
        d
      );
    }
    return {
      count:
        db
          .query<{ n: number }, string[]>(
            `select count(${mail ? "distinct unit" : "*"}) n from passages where ${where}`
          )
          .get(...args)?.n ?? 0,
      hashes: hasVector
        ? db
            .query<{ id: string; hash: string }, string[]>(
              `select id, hash from passages where ${f.sql}`
            )
            .all(...f.args)
        : [],
      held: db
        .query<{ id: string }, string[]>(
          `select id${mail ? ", max(end)" : ""} from passages where ${where}${mail ? " group by unit" : ""} order by ${mail ? "max(end)" : "end"} desc limit ${CANDIDATES}`
        )
        .all(...args)
        .map((p) => p.id),
    };
  } finally {
    db.close();
  }
}

/** Source text for selected ranked rows, or an explicit bounded rebuild/embedding read. */
export function readPassages(
  range: DayRange = {},
  mail = false,
  path = PASSAGES,
  ids?: string[]
): Passage[] {
  if (!existsSync(path)) {
    return [];
  }
  const db = openReadOnly(path);
  const f = readPassageFilter(range, mail);
  const d = deletionsNow();
  const hasDeletions = d.refs.size > 0 || d.cuts.size > 0;
  let rows: Passage[];
  try {
    rows = db
      .query<Stored, string[]>(
        `select id, unit, source, start, end, hash, text, events from passages where ${f.sql}${ids ? " and id in (select value from json_each(?))" : ""} order by end desc`
      )
      .all(...f.args, ...(ids ? [JSON.stringify(ids)] : []))
      .flatMap((p) => {
        const raw = JSON.parse(p.events) as SourceEvent[];
        const events = f.bounded
          ? raw.filter((e) => inRanges(e.at, f.ranges))
          : raw;
        if (!hasDeletions) {
          return [{ ...p, events: events.map(passageEvent) }];
        }
        const visible = visiblePassageOf({ ...p, events }, d);
        return visible
          ? [{ ...p, events: visible.events, text: visible.text }]
          : [];
      });
  } finally {
    db.close();
  }
  return rows;
}

/** For bounded queries, drop non-semantic passages whose in-range events no longer hold all query words. */
export function boundedPassagesOf(
  rows: Passage[],
  words: string,
  range: DayRange,
  near: string[]
) {
  if (!(range.from || range.to)) {
    return rows;
  }
  const nearSet = new Set(near);
  const terms = normalize(words).split(" ").filter(Boolean);
  return rows.filter((p) => {
    if (nearSet.has(p.id)) {
      return true;
    }
    const text = normalize(p.events.map((e) => e.text).join("\n"));
    return terms.length > 0 && terms.every((t) => text.includes(t));
  });
}
