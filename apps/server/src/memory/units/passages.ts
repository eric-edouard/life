import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { z } from "zod";

import { BoundedCache } from "../../core/cached";
import { isReplayedCopy, MIN } from "../../core/clock";
import { CANDIDATES } from "../../core/embedder";
import type { FileStamp } from "../../core/file-stamp";
import { readFileStamp } from "../../core/file-stamp";
import { openReadOnly } from "../../core/sqlite";
import { chatGroups, SourceEvent } from "../../records/source";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import {
  deletedEventsOf,
  isCut,
  isGone,
  messageRefOf,
} from "../corrections/deletions";
import { hiddenSourcesNow } from "../corrections/hidden-sources";
import { nameKey } from "../identity/unit-names";
import { parseRef, parseThreadEntryRef } from "../refs/refs";
import { CORRECTIONS, PASSAGES } from "../store/memory-paths";
import { dayRanges } from "../time/zone-store";
import type { DayRange } from "../time/zone-time";
import { inRanges } from "../time/zone-time";
import { enabledSources, kindOf, sourceByName } from "./sources";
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

/** The passages of `range` (`mail`: mail's alone, or none of it) from the enabled sources but `hidden`: memory's reads
 * pass the sources he hid (`hiddenSourcesNow`); the writer's read is raw. `only`: these sources instead of `mail`'s side,
 * so no other's better matches fill a ranking first. */
export function readPassageFilter(
  range: DayRange,
  mail?: boolean,
  hidden: readonly string[] = [],
  only?: readonly string[]
) {
  const ranges = dayRanges(range.from, range.to);
  const bounded =
    (range.from !== undefined && range.from !== "") ||
    (range.to !== undefined && range.to !== "");
  const hasMessage = bounded
    ? `and (start >= r.value ->> 0 or end < r.value ->> 1 or exists (
         select 1 from json_each(events) e
         where e.value ->> 'at' >= r.value ->> 0 and e.value ->> 'at' < r.value ->> 1
       ))`
    : "";
  const sources = enabledSources()
    .filter((s) =>
      only
        ? only.includes(s.name)
        : mail === undefined || (s.kind === "mail") === mail
    )
    .map((s) => s.name)
    .filter((s) => !hidden.includes(s));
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

/** A chat's name is no copy of its messages, where a mail's or a note's title and a photo's description are. A plugin he removed leaves its passages: nothing says what a title of theirs is. */
const isTitled = (source: string) => {
  const kind = sourceByName(source)?.kind;
  return kind !== undefined && kind !== "chat";
};

const isCopyCut = (e: SourceEvent, d: Deletions) =>
  isTitled(e.source) &&
  (isCut(messageRefOf(e.source, e.id), d) || isCut(e.id, d));

/** A message he cut words from keeps no copy of them: its title or a photo's description gives way to the text still left. */
const withoutCutCopies = (e: SourceEvent, d: Deletions): SourceEvent =>
  isCopyCut(e, d)
    ? {
        ...e,
        chatName: e.text.trim().split("\n", 1)[0]?.trimEnd(),
        photo: e.photo && { pictured: e.photo.pictured, scenes: [] },
      }
    : e;

/** Applies live deletions to a cached passage row: null when the whole unit or every message in it is gone. */
function visiblePassageOf(
  row: { events: SourceEvent[]; source: string; text: string; unit: string },
  d: Deletions
) {
  if (isGone(row.unit, d)) {
    return null;
  }
  const events = deletedEventsOf(row.source, row.events, d).map((e) =>
    withoutCutCopies(passageEvent(e), d)
  );
  if (events.length === 0) {
    return null;
  }
  const text = events.map((e) => e.text).join("\n");
  const changed = events.length !== row.events.length || text !== row.text;
  const isCopyGone = events.some((e) => isCopyCut(e, d));
  return { changed, events, isCopyGone, text };
}

interface DeletionNeedle {
  needle: string;
  source: string | null;
}

interface StalePassages {
  /** The words still left of a passage he cut or deleted from, its row written before or after he did. */
  changedTexts: ReadonlyMap<string, string>;
  /** The rows whose stored text, and so its vector, still holds what he took out. */
  staleIds: ReadonlySet<string>;
}

const stalePassageCache = new BoundedCache<string, StalePassages>(32);

const stampKeyOf = (stamp: FileStamp | undefined) =>
  stamp
    ? `${stamp.ino}:${stamp.birthtimeMs}:${stamp.size}:${stamp.mtimeMs}`
    : "";

const jsonInnerOf = (value: string) => JSON.stringify(value).slice(1, -1);

/**
 * Extracts JSON substring needles for every message-level deletion or cut that could touch `sources`.
 * Returns `null` if a ref yields an empty needle and requires a streaming fallback scan.
 */
function deletionNeedlesFor(
  sources: readonly string[],
  d: Deletions
): { key: string; needles: DeletionNeedle[] | null } {
  const sourceSet = new Set(sources);
  const byKey = new Map<string, DeletionNeedle>();
  const relevantRefs: string[] = [];
  const state = { hasEmptyNeedle: false };
  const consider = (ref: string) => {
    if (parseThreadEntryRef(ref) !== undefined) {
      return;
    }
    const parsed = parseRef(ref);
    let source: string | null;
    let rawId: string;
    if ("error" in parsed || parsed.kind === "conversation") {
      source = null;
      rawId = ref;
    } else if (parsed.kind === "message" && sourceSet.has(parsed.source)) {
      source = parsed.source;
      rawId = parsed.message;
    } else {
      return;
    }
    relevantRefs.push(ref);
    const needle = jsonInnerOf(rawId);
    if (needle.length === 0) {
      state.hasEmptyNeedle = true;
      return;
    }
    byKey.set(`${source ?? ""}\0${needle}`, { needle, source });
  };
  for (const ref of d.refs) {
    consider(ref);
  }
  for (const ref of d.cuts.keys()) {
    consider(ref);
  }
  if (relevantRefs.length === 0) {
    return { key: "", needles: [] };
  }
  const uniqueRefs = [...new Set(relevantRefs)].sort((a, b) =>
    a.localeCompare(b)
  );
  const key = JSON.stringify(
    uniqueRefs.map((ref) => [
      ref,
      d.refs.has(ref),
      (d.cuts.get(ref) ?? []).map((c) => [c.from, c.to, c.digest]),
    ])
  );
  if (state.hasEmptyNeedle) {
    return { key, needles: null };
  }
  const needles = [...byKey.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => v);
  return { key, needles };
}

interface PassageEventRow {
  events: string;
  id: string;
  source: string;
  text: string;
  unit: string;
}

const SourceEventsSchema = z.array(SourceEvent);

function recordStaleRow(
  row: PassageEventRow,
  d: Deletions,
  staleIds: Set<string>,
  changedTexts: Map<string, string>
) {
  const visible = visiblePassageOf(
    { ...row, events: SourceEventsSchema.parse(JSON.parse(row.events)) },
    d
  );
  if (!visible) {
    staleIds.add(row.id);
  } else if (visible.changed || visible.isCopyGone) {
    changedTexts.set(row.id, visible.text);
    if (visible.changed) {
      staleIds.add(row.id);
    }
  }
}

/**
 * Resolves the small set of passages modified or removed by message-level deletions/cuts, using SQL `instr`
 * to skip parsing `events` JSON for unaffected rows and caching the result by file + deletion stamp.
 */
function readStalePassages(
  db: Database,
  path: string,
  sources: readonly string[],
  d: Deletions,
  needles: DeletionNeedle[] | null,
  deletionsKey: string
): StalePassages {
  const cacheKey = `${path}\0${stampKeyOf(readFileStamp(path))}\0${stampKeyOf(readFileStamp(`${path}-wal`))}\0${sources.toSorted().join(",")}\0${deletionsKey}`;
  const cached = stalePassageCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const staleIds = new Set<string>();
  const changedTexts = new Map<string, string>();
  const seen = new Set<string>();
  const visit = (row: PassageEventRow) => {
    if (seen.has(row.id)) {
      return;
    }
    seen.add(row.id);
    recordStaleRow(row, d, staleIds, changedTexts);
  };
  if (needles === null) {
    const rows = db
      .query<PassageEventRow, [string]>(
        "select id, unit, source, text, events from passages where source in (select value from json_each(?))"
      )
      .iterate(JSON.stringify(sources));
    for (const row of rows) {
      visit(row);
    }
  } else {
    const unscoped: string[] = [];
    const bySource = new Map<string, string[]>();
    for (const item of needles) {
      if (item.source === null) {
        unscoped.push(item.needle);
      } else {
        const list = bySource.get(item.source) ?? [];
        list.push(item.needle);
        bySource.set(item.source, list);
      }
    }
    const scanNeedles = (
      sourceSql: string,
      sourceArg: string,
      list: readonly string[]
    ) => {
      const rows = db
        .query<PassageEventRow, [string, string]>(
          `select id, unit, source, text, events from passages where ${sourceSql} and exists (select 1 from json_each(?) n where instr(events, n.value) > 0)`
        )
        .iterate(sourceArg, JSON.stringify(list));
      for (const row of rows) {
        visit(row);
      }
    };
    for (const [source, list] of bySource) {
      scanNeedles("source = ?", source, list);
    }
    if (unscoped.length > 0) {
      scanNeedles(
        "source in (select value from json_each(?))",
        JSON.stringify(sources),
        unscoped
      );
    }
  }
  const result: StalePassages = { changedTexts, staleIds };
  let weight = 64 + staleIds.size * 64;
  for (const [id, text] of changedTexts) {
    weight += id.length + text.length;
  }
  stalePassageCache.set(cacheKey, result, weight);
  return result;
}

const unboundedPassageHashesCache = new BoundedCache<
  string,
  readonly { hash: string; id: string }[]
>(8);

const unboundedPassageHashesKey = (path: string, sources: readonly string[]) =>
  `${path}\0${stampKeyOf(readFileStamp(path))}\0${stampKeyOf(readFileStamp(`${path}-wal`))}\0${stampKeyOf(readFileStamp(CORRECTIONS))}\0${sources.join(",")}`;

function readPassageHashes(
  db: Database,
  path: string,
  f: ReturnType<typeof readPassageFilter>,
  d: Deletions | null,
  stale: StalePassages | null
): readonly { hash: string; id: string }[] {
  if (!(f.bounded || isReplayedCopy())) {
    const key = unboundedPassageHashesKey(path, f.sources);
    const cached = unboundedPassageHashesCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const rows =
      d === null
        ? db
            .query<{ id: string; hash: string }, string[]>(
              `select id, hash from passages where ${f.sql}`
            )
            .all(...f.args)
        : db
            .query<{ hash: string; id: string; unit: string }, string[]>(
              `select id, unit, hash from passages where ${f.sql}`
            )
            .all(...f.args)
            .filter(
              (row) =>
                !(isGone(row.unit, d) || stale?.staleIds.has(row.id) === true)
            )
            .map(({ hash, id }) => ({ hash, id }));
    unboundedPassageHashesCache.set(key, rows, rows.length * 80 + 64);
    return rows;
  }
  return d === null
    ? db
        .query<{ id: string; hash: string }, string[]>(
          `select id, hash from passages where ${f.sql}`
        )
        .all(...f.args)
    : db
        .query<{ hash: string; id: string; unit: string }, string[]>(
          `select id, unit, hash from passages where ${f.sql}`
        )
        .all(...f.args)
        .filter(
          (row) =>
            !(isGone(row.unit, d) || stale?.staleIds.has(row.id) === true)
        )
        .map(({ hash, id }) => ({ hash, id }));
}

/** Filters cached passage candidates against live deletions/cuts so deleted text never matches before rebuild. */
function filteredPassageCandidates(
  db: Database,
  path: string,
  f: ReturnType<typeof readPassageFilter>,
  where: string,
  args: string[],
  holdsWords: (text: string) => boolean,
  mail: boolean,
  hasVector: boolean,
  d: Deletions
) {
  const { key: deletionsKey, needles } = deletionNeedlesFor(f.sources, d);
  const stale =
    needles !== null && needles.length === 0
      ? null
      : readStalePassages(db, path, f.sources, d, needles, deletionsKey);
  const matching = db
    .query<{ id: string; unit: string }, string[]>(
      `select id, unit from passages where ${where} order by end desc`
    )
    .all(...args)
    .filter((row) => {
      if (isGone(row.unit, d)) {
        return false;
      }
      const left = stale?.changedTexts.get(row.id);
      return left === undefined
        ? stale?.staleIds.has(row.id) !== true
        : holdsWords(nameKey(left));
    });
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
  const hashes = hasVector ? [...readPassageHashes(db, path, f, d, stale)] : [];
  return { count: mail ? heldUnits.size : matching.length, hashes, held };
}

/** FTS5 trigram query for substring terms of length >= 3; null when none qualify. */
const passageFtsQueryOf = (terms: readonly string[]): string | null => {
  const indexed = terms.filter((t) => Array.from(t).length >= 3);
  if (indexed.length === 0) {
    return null;
  }
  return indexed.map((t) => `"${t.replaceAll('"', '""')}"`).join(" AND ");
};

const hasPassageFts = (db: Database): boolean =>
  db
    .query<{ n: number }, []>(
      "select count(*) n from sqlite_master where type = 'table' and name = 'passage_search'"
    )
    .get()?.n === 1;

const queryWordsOf = (words: string) =>
  nameKey(words).split(" ").filter(Boolean);

/**
 * What a passage is found by, stored as `normalized`: its words in every script, case and accents aside. A mail or a
 * note is found by its title too, which a note's later versions (their changed lines alone) don't repeat; a chat's name
 * is no word of its messages.
 */
export const searchTextOf = (
  source: string,
  title: string | undefined,
  text: string
) =>
  nameKey(
    title === undefined || !isTitled(source) || text.startsWith(title)
      ? text
      : `${title}\n${text}`
  );

/** Whether a passage's search text holds every one of `words`; no word to look for is held nowhere. */
const holdsEvery = (words: string) => {
  const terms = queryWordsOf(words);
  return (searchText: string) =>
    terms.length > 0 && terms.every((t) => searchText.includes(t));
};

/** Candidate ids/hashes only: texts and source events are loaded only after ranking. */
export function readPassageCandidates(
  words: string,
  range: DayRange,
  mail = false,
  path = PASSAGES,
  hasVector = false,
  only?: readonly string[]
) {
  if (!existsSync(path)) {
    return {
      count: 0,
      hashes: [] as { id: string; hash: string }[],
      held: [] as string[],
    };
  }
  const db = openReadOnly(path);
  const f = readPassageFilter(range, mail, hiddenSourcesNow(), only);
  const terms = queryWordsOf(words);
  const ftsQuery =
    terms.length > 0 && hasPassageFts(db) ? passageFtsQueryOf(terms) : null;
  const shortTerms =
    ftsQuery !== null ? terms.filter((t) => Array.from(t).length < 3) : terms;
  const textChecks = [
    ...(ftsQuery !== null
      ? [
          "rowid in (select rowid from passage_search where passage_search match ?)",
        ]
      : []),
    ...shortTerms.map(() => "instr(normalized, ?) > 0"),
  ];
  const where = `${f.sql} and ${textChecks.length > 0 ? textChecks.join(" and ") : "0"}`;
  const args = [
    ...f.args,
    ...(ftsQuery !== null ? [ftsQuery] : []),
    ...shortTerms,
  ];
  const d = deletionsNow();
  try {
    if (d.refs.size > 0 || d.cuts.size > 0) {
      return filteredPassageCandidates(
        db,
        path,
        f,
        where,
        args,
        holdsEvery(words),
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
      hashes: hasVector ? [...readPassageHashes(db, path, f, null, null)] : [],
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
  ids?: string[],
  only?: readonly string[]
): Passage[] {
  if (!existsSync(path)) {
    return [];
  }
  const db = openReadOnly(path);
  const f = readPassageFilter(range, mail, hiddenSourcesNow(), only);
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
        const raw = SourceEventsSchema.parse(JSON.parse(p.events));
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
  if (
    (range.from === undefined || range.from === "") &&
    (range.to === undefined || range.to === "")
  ) {
    return rows;
  }
  const nearSet = new Set(near);
  const holdsWords = holdsEvery(words);
  return rows.filter(
    (p) =>
      nearSet.has(p.id) ||
      holdsWords(
        searchTextOf(
          p.source,
          p.events[0]?.chatName,
          p.events.map((e) => e.text).join("\n")
        )
      )
  );
}
