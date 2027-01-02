import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { clock, DAY, iso } from "../../core/clock";
import { EMBEDDER_MODEL, textHashOf } from "../../core/embedder";
import { sqliteAttachPath } from "../../core/platform";
import { openReadOnly, openWritable } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import { chatGroups, eventKey } from "../../records/source";
import { PASSAGES } from "../store/memory-paths";
import { readUserVersion } from "../store/projection";
import { localDate, readZones, windowRanges } from "../time/zone-store";
import type { Window } from "../time/zone-time";
import type { Passage } from "./passages";
import {
  PASSAGE_GAP,
  passagesOf,
  readPassageFilter,
  searchTextOf,
} from "./passages";
import type { Tables } from "./sources";
import {
  enabledSources,
  isSearched,
  kindOf,
  readySources,
  tables,
} from "./sources";
import { dayUnitId } from "./unit-ids";
import { searchableMail } from "./unit-rules";
import { isLifeOutput } from "./units";

const SCHEMA = `
create table if not exists passages (id text primary key, unit text, source text, chat text, start text, end text, hash text, text text, events text, normalized text, run_start text, run_end text);
create index if not exists passages_dates on passages(source, start, end);
create table if not exists coverage (source text, start text, end text, primary key(source,start));`;

const FTS_SCHEMA = `
create virtual table if not exists passage_search using fts5(normalized, content='passages', content_rowid='rowid', tokenize='trigram');
create trigger if not exists passages_ai after insert on passages begin
  insert into passage_search(rowid, normalized) values (new.rowid, new.normalized);
end;
create trigger if not exists passages_ad after delete on passages begin
  insert into passage_search(passage_search, rowid, normalized) values('delete', old.rowid, old.normalized);
end;
create trigger if not exists passages_au after update on passages begin
  insert into passage_search(passage_search, rowid, normalized) values('delete', old.rowid, old.normalized);
  insert into passage_search(rowid, normalized) values (new.rowid, new.normalized);
end;`;

/** Which recipe `normalized` follows (`searchTextOf`): 1 holds every script and a title. */
const SEARCH_TEXT_VERSION = 1;

/** Writes `normalized` again on the rows an older recipe wrote, from what they hold; the word index is rebuilt after. */
function refreshSearchTexts(db: Database) {
  if (readUserVersion(db) === SEARCH_TEXT_VERSION) {
    return;
  }
  for (const trigger of ["passages_ai", "passages_ad", "passages_au"]) {
    db.run(`drop trigger if exists ${trigger}`);
  }
  db.run("drop table if exists passage_search");
  const update = db.prepare("update passages set normalized = ? where id = ?");
  for (const { id } of db
    .query<{ id: string }, []>("select id from passages")
    .all()) {
    const row = db
      .query<{ source: string; text: string; title: string | null }, [string]>(
        "select source, text, json_extract(events, '$[0].chatName') title from passages where id = ?"
      )
      .get(id);
    if (row) {
      update.run(
        searchTextOf(row.source, row.title ?? undefined, row.text),
        id
      );
    }
  }
  db.run(`pragma user_version = ${SEARCH_TEXT_VERSION}`);
}

function ensurePassageSchema(db: Database) {
  db.run(SCHEMA);
  refreshSearchTexts(db);
  const hadFts =
    db
      .query<{ n: number }, []>(
        "select count(*) n from sqlite_master where type = 'table' and name = 'passage_search'"
      )
      .get()?.n === 1;
  db.run(FTS_SCHEMA);
  if (!hadFts) {
    db.run("insert into passage_search(passage_search) values('rebuild')");
  }
}

const rowOf = (events: SourceEvent[]): Passage => {
  const [first] = events;
  if (!first) {
    throw new Error("rowOf requires a non-empty event list");
  }
  const text = events.map((e) => e.text).join("\n");
  return {
    end: events.at(-1)?.at ?? first.at,
    events,
    hash: textHashOf(EMBEDDER_MODEL, text),
    id: eventKey(first),
    source: first.source,
    start: first.at,
    text,
    unit: dayUnitId(first),
  };
};

type Readers = Partial<Tables["SEARCHED"]>;
/** Extend one chat's edge until a natural silence, in bounded storage reads. */
function edgeOf(
  events: SourceEvent[],
  source: string,
  chat: string,
  initial: number,
  direction: number,
  read: NonNullable<Readers[keyof Readers]>
) {
  const out: SourceEvent[] = [];
  let edge = initial;
  const ordered = events
    .filter((e) => e.source === source && e.chat === chat)
    .sort((a, b) => a.at.localeCompare(b.at));
  let last = (direction < 0 ? ordered[0] : ordered.at(-1))?.at;
  while (
    typeof last === "string" &&
    last !== "" &&
    Math.abs(Date.parse(last) - edge) <= PASSAGE_GAP &&
    edge > 0 &&
    edge < clock().getTime()
  ) {
    const start = Math.max(0, direction < 0 ? edge - DAY : edge);
    const end = direction < 0 ? edge : Math.min(edge + DAY, clock().getTime());
    const adjacent = read(new Date(start), new Date(end))
      .filter((e) => e.chat === chat && !isLifeOutput(e))
      .sort((a, b) => a.at.localeCompare(b.at));
    const list = direction < 0 ? adjacent.toReversed() : adjacent;
    let joined = 0;
    for (const event of list) {
      if (Math.abs(Date.parse(last) - Date.parse(event.at)) > PASSAGE_GAP) {
        break;
      }
      out.push(event);
      joined += 1;
      last = event.at;
    }
    edge = direction < 0 ? start : end;
    if (!joined || Math.abs(Date.parse(last) - edge) > PASSAGE_GAP) {
      break;
    }
  }
  return out;
}

/** A full natural run anchors the size-based cuts, even across many midnights. */
function readEdges(
  events: SourceEvent[],
  from: string,
  to: string,
  readers: Readers
) {
  const out = new Map(events.map((e) => [eventKey(e), e]));
  const chats = chatGroups(events.filter((e) => kindOf(e.source) === "chat"));
  for (const list of chats.values()) {
    const [first] = list;
    if (!first) {
      continue;
    }
    const read = readers[first.source];
    if (!read) {
      continue;
    }
    for (const direction of [-1, 1]) {
      const edge = Date.parse(direction < 0 ? from : to);
      for (const e of edgeOf(
        list,
        first.source,
        first.chat,
        edge,
        direction,
        read
      )) {
        out.set(eventKey(e), e);
      }
    }
  }
  return [...out.values()];
}

/** Natural run bounds are computed once, independently of the size-based passage cuts. */
function runBoundsOf(events: SourceEvent[]) {
  const bounds = new Map<string, { start: string; end: string }>();
  for (const list of chatGroups(events).values()) {
    let run: { start: string; end: string } | undefined;
    let last: SourceEvent | undefined;
    for (const e of list.toSorted(
      (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)
    )) {
      if (
        !(run && last) ||
        kindOf(e.source) !== "chat" ||
        Date.parse(e.at) - Date.parse(last.at) > PASSAGE_GAP
      ) {
        run = { end: e.at, start: e.at };
      }
      run.end = e.at;
      bounds.set(eventKey(e), run);
      last = e;
    }
  }
  return bounds;
}

/** Previously published edge refs widen a retry even when those messages were deleted at the source. */
function refreshedOf(
  events: SourceEvent[],
  from: string,
  to: string,
  readers: Readers,
  path: string,
  hasGap: boolean
) {
  const intervals = new Map<string, { from: string; to: string }>();
  const db = existsSync(path) ? openReadOnly(path) : null;
  try {
    for (const [source, read] of Object.entries(readers)) {
      if (!read) {
        continue;
      }
      const old = db
        ?.query<
          { first: string | null; last: string | null },
          [string, string, string]
        >(
          "select min(run_start) first,max(run_end) last from passages where source = ? and run_end >= ? and run_start < ?"
        )
        .get(source, from, to);
      const priorFirst = old?.first;
      const priorLast = old?.last;
      const start =
        typeof priorFirst === "string" && priorFirst !== "" && priorFirst < from
          ? priorFirst
          : from;
      const end =
        typeof priorLast === "string" && priorLast !== "" && priorLast >= to
          ? iso(Date.parse(priorLast) + 1)
          : to;
      intervals.set(source, { from: start, to: end });
    }
  } finally {
    db?.close();
  }
  const refreshed = Object.entries(readers).flatMap(([source, read]) => {
    const r = intervals.get(source);
    if (!(read && r)) {
      return [];
    }
    return !hasGap && r.from === from && r.to === to
      ? events.filter((e) => e.source === source)
      : read(new Date(r.from), new Date(r.to));
  });
  return { events: refreshed.filter((e) => !isLifeOutput(e)), intervals };
}

/** One boundary storage query per source/interval, shared by every chat in that interval. */
function cachedReaders(readers: Readers): Readers {
  return Object.fromEntries(
    Object.entries(readers).map(([source, read]) => {
      const cache = new Map<string, SourceEvent[]>();
      return [
        source,
        (from: Date, to?: Date) => {
          const key = `${from.toISOString()}|${to?.toISOString() ?? ""}`;
          let events = cache.get(key);
          if (!events) {
            events = read?.(from, to) ?? [];
            cache.set(key, events);
          }
          return events;
        },
      ];
    })
  );
}

function publishPassageRows(
  db: Database,
  eligible: SourceEvent[],
  bounds: ReturnType<typeof runBoundsOf>
) {
  const insert = db.prepare(
    `insert into passages (id, unit, source, chat, start, end, hash, text, events, normalized, run_start, run_end)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict(id) do update set
       unit = excluded.unit,
       source = excluded.source,
       chat = excluded.chat,
       start = excluded.start,
       end = excluded.end,
       hash = excluded.hash,
       text = excluded.text,
       events = excluded.events,
       normalized = excluded.normalized,
       run_start = excluded.run_start,
       run_end = excluded.run_end`
  );
  for (const [source, list] of Map.groupBy(eligible, (e) => e.source)) {
    const groups =
      kindOf(source) === "mail"
        ? searchableMail(list).flatMap((g) => g.map((e) => [e]))
        : passagesOf(list);
    for (const group of groups) {
      const [first] = group;
      if (!first) {
        continue;
      }
      const p = rowOf(group);
      const run = bounds.get(p.id) ?? { end: p.end, start: p.start };
      insert.run(
        p.id,
        p.unit,
        p.source,
        first.chat,
        p.start,
        p.end,
        p.hash,
        p.text,
        JSON.stringify(p.events),
        searchTextOf(p.source, first.chatName, p.text),
        run.start,
        run.end
      );
    }
  }
}

/** Reconcile complete chat runs together; retries and adjacent months replace the same global passage identities. */
function preparePassages(
  events: SourceEvent[],
  window: Window,
  skipped: string[] = [],
  readers?: Readers,
  path = PASSAGES,
  deferredDays: ReadonlySet<string> = new Set()
) {
  const ranges = windowRanges(window, readZones());
  const from = ranges[0]?.from;
  const to = ranges.at(-1)?.to;
  if (
    !(
      typeof from === "string" &&
      from !== "" &&
      typeof to === "string" &&
      to !== ""
    )
  ) {
    return Object.assign(() => undefined, { window });
  }
  const sources = readers ?? {
    ...tables().SEARCHED,
    ...tables().SEARCHED_MAIL,
  };
  const selected = new Set(
    Object.keys(sources).filter((s) => !skipped.includes(s))
  );
  const active = cachedReaders(
    Object.fromEntries(
      Object.entries(sources).filter(([source]) => selected.has(source))
    )
  );
  // Passages preserve complete chat runs even when a local date has several UTC intervals.
  const refreshed = refreshedOf(
    events,
    from,
    to,
    active,
    path,
    ranges.length > 1
  );
  const expanded = [...refreshed.intervals].flatMap(([source, r]) =>
    readEdges(
      refreshed.events.filter((e) => e.source === source),
      r.from,
      r.to,
      { [source]: active[source] }
    )
  );
  const bounds = runBoundsOf(expanded);
  const dates = expanded.map((e) => localDate(e.at)).sort();
  const context = {
    from: dates[0] ?? window.from,
    to: dates.at(-1) ?? window.to,
  };
  const publish = (deferred: ReadonlySet<string> = deferredDays) => {
    const blocked = new Set(
      expanded
        .filter((e) => deferred.has(localDate(e.at)))
        .map((e) => bounds.get(eventKey(e)))
    );
    const eligible = expanded.filter(
      (e) => !blocked.has(bounds.get(eventKey(e)))
    );
    mkdirSync(dirname(path), { recursive: true });
    const db = openWritable(path, 30_000);
    try {
      db.run("pragma recursive_triggers = on");
      db.transaction(() => {
        ensurePassageSchema(db);
        for (const [source, r] of refreshed.intervals) {
          db.query(
            "delete from passages where source = ? and end >= ? and start < ?"
          ).run(source, r.from, r.to);
          if (!blocked.size) {
            db.query("insert or replace into coverage values (?, ?, ?)").run(
              source,
              from,
              to
            );
          }
        }
        for (const list of chatGroups(expanded).values()) {
          const ordered = list.toSorted((a, b) => a.at.localeCompare(b.at));
          const [first] = ordered;
          if (!first) {
            continue;
          }
          db.query(
            "delete from passages where source = ? and chat = ? and end >= ? and start <= ?"
          ).run(
            first.source,
            first.chat,
            first.at,
            ordered.at(-1)?.at ?? first.at
          );
        }
        publishPassageRows(db, eligible, bounds);
      }).immediate();
    } finally {
      db.close(true);
    }
  };
  return Object.assign(publish, { window: context });
}

/** The collected windows must span every source without a gap before absent hashes can safely be pruned. */
function preparePassageTexts(db: Database): boolean {
  if (!existsSync(PASSAGES)) {
    db.run(
      "create temp view passage_texts as select null as at, null as hash, null as text where 0"
    );
    return false;
  }
  db.run("attach database ? as passage_store", [sqliteAttachPath(PASSAGES)]);
  const f = readPassageFilter({});
  let parameter = 0;
  const where = f.sql.replaceAll("?", () => {
    const value = f.args[parameter];
    parameter += 1;
    return `'${String(value).replaceAll("'", "''")}'`;
  });
  db.run(
    `create temp view passage_texts as select end as at, hash, text from passage_store.passages where ${where}`
  );
  const ready = readySources();
  const searched = enabledSources().filter(isSearched);
  const isWhole = searched.every((source) => {
    if (!ready.includes(source)) {
      return false;
    }
    // A read that fails can't say the source is whole.
    let earliest: string | null | undefined;
    try {
      earliest = source.holding?.()?.earliest;
    } catch {
      return false;
    }
    if (typeof earliest !== "string" || earliest === "") {
      return true;
    }
    let edge = earliest;
    for (const r of db
      .query<{ start: string; end: string }, [string]>(
        "select start,end from passage_store.coverage where source = ? order by start"
      )
      .all(source.name)) {
      if (r.start > edge) {
        return false;
      }
      if (r.end > edge) {
        edge = r.end;
      }
    }
    return edge >= clock().toISOString();
  });
  return isWhole;
}

export { preparePassages, preparePassageTexts };
