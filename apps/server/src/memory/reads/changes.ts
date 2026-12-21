import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { linesOf, readLineCount, readLines } from "../../core/file-lines";
import { filesIn } from "../../core/files";
import { git } from "../../core/git";
import { OWNER_DATA_DIR } from "../../core/paths";
import { Correction } from "../../records/correction";
import { Extracted } from "../../records/extracted";
import { FactCheckAnswer } from "../../records/fact-check-answer";
import { INFERRED_USE_AT, InferredPerson } from "../../records/inferred-person";
import {
  isBookkeeping,
  isComplaint,
  isTaskLine,
  LedgerEntry,
} from "../../records/ledger-entry";
import { Observation, ObservationId } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import type { Unit } from "../../records/unit";
import { withCaughtUpStore } from "../../sources/voice-server/voice-store";
import type { VoiceTurn } from "../../sources/voice-server/voice-turns";
import { turnsBetween } from "../../sources/voice-server/voice-turns";
import { readCorrections } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import {
  isCut,
  isGone,
  isObservationDeleted,
  NO_DELETIONS,
} from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import {
  hides,
  hiding,
  isCitedOnlyByFrozen,
  isCurrent,
  observationStatusOf,
} from "../corrections/status-folds";
import { directoryPartiesOf, OWNER } from "../identity/read-truth";
import { readOrigins } from "../observations/observation-status";
import type { Key, Parsed } from "../pages/page-format";
import {
  citesOf,
  frozenTitles,
  headingOf,
  layoutOf,
  PageMeta,
  readLine,
} from "../pages/page-format";
import {
  hasFrozen,
  readParsedPages,
  readReaderStatusInputs,
} from "../pages/status-inputs";
import { readInferred } from "../people/inferred-people";
import {
  aboutNow,
  readPeople,
  readUnresolvedPeople,
} from "../people/read-people";
import { authorFrom, chatHandles } from "../people/who";
import { latestInUseOf } from "../refs/ref-kinds";
import { runAt } from "../runs/run-ids";
import {
  deletedObservationsOf,
  withoutLinesCiting,
} from "../search/index-rows";
import { readAppendedList } from "../store/appended-reads";
import {
  CORRECTIONS,
  EXTRACTED,
  FACT_CHECK_ANSWERS,
  INFERRED,
  LEDGER,
  OBSERVATIONS,
  SUPERSESSIONS,
} from "../store/memory-paths";
import { decode, encode, PAGE } from "../store/page-cursor";
import { readIndex } from "../store/read-index";
import { readUnit, readUnitsFor } from "../units/read-units";
import { kindOf } from "../units/sources";
import { turnsOnUnitDay } from "../units/unit-words";

// What changed in the memory, and why to trust it, as JSON for the status reads: `read_memory_changes` (every observation, supersession,
// correction, inferred person, action and page change, by cursor) and `read_observation` (one observation with its evidence).
// With run-log.ts (`read_processing_runs`) and host/status/life.ts (`lifeStatus`), the connector's status tools and `bun life memory changes|observation|status|runs`.
// Read-only: no model, no write, no source except `read_observation`'s cited unit (docs/status-reads.md). Lists are complete: every item is reachable through its cursor, never cut
// to "+N more". Contracts: docs/status-reads.md.

// --- the change feed -----------------------------------------------------------------------------------------------

/** Each source's position: one past the last line (or row) the cursor covers. A line's position never changes. */
type Cursor = Record<string, number>;
/** A feed's cursor as a client sends it back (`encode`d); none starts at the beginning. */
export const parseCursor = (s: string | undefined): Cursor =>
  decode(s, z.record(z.string(), z.int().min(0)), {});

/**
 * A feed source: one past its last position (cheap: `readLineCount`, a store's last row) and its items from a position,
 * each at its own (a file's line numbers, a store's sparse rows), read only when the cursor is behind it.
 */
export interface Source<R> {
  end: number;
  name: string;
  rows: (from: number) => Iterable<[number, R]>;
}
/** A list as a feed source, each item at its index. */
export const listSource = <R>(name: string, list: R[]): Source<R> => ({
  end: list.length,
  name,
  rows: (from) => list.slice(from).map((r, i) => [from + i, r]),
});
/** An append-only file as a feed source, up to its end when made: a page holds one block of its lines at a time (`readLines`). */
export function fileSource(path: string, name: string): Source<string> {
  const end = readLineCount(path);
  return {
    end,
    name,
    *rows(from) {
      let n = from;
      for (const line of readLines(path, from, end)) {
        yield [n, line];
        n += 1;
      }
    },
  };
}

/**
 * One page of a feed: the items `item` makes of the rows past `cursor`, source by source in the given order, at most
 * `limit`. The new cursor covers exactly the rows scanned (a source read to its end, its end), so the next page starts
 * where this one stopped and rows written anywhere meanwhile are picked up, none twice. `remaining` counts the items past
 * the new cursor. A source not given keeps its place.
 */
export function feedPage<R, T>(
  sources: Source<R>[],
  cursor: Cursor,
  limit: number,
  item: (source: string, row: R, n: number) => T | null
) {
  const next: Cursor = { ...cursor };
  const items: T[] = [];
  let remaining = 0;
  for (const s of sources) {
    const from = pageStartOf(s, cursor);
    let taken = from;
    let full = false;
    for (const [n, row] of s.end > from ? s.rows(from) : []) {
      const it = item(s.name, row, n);
      full ||= items.length >= limit;
      if (full) {
        remaining += it ? 1 : 0;
      } else {
        if (it) {
          items.push(it);
        }
        taken = n + 1;
      }
    }
    next[s.name] = full ? taken : Math.max(taken, s.end);
  }
  return { cursor: encode(next), items, remaining };
}

/** Where a source's page starts: its place in the cursor, never past its end. */
function pageStartOf(s: Source<unknown>, cursor: Cursor) {
  const from = cursor[s.name] ?? 0;
  if (s.end < from) {
    throw new Error(
      `cursor is past the end of ${s.name}: start again without a cursor`
    );
  }
  return from;
}

const PEOPLE_PATH = /^memory\/pages\/people\//;
const AREAS_PATH = /^memory\/pages\/areas\//;
const MD = /\.md$/;
const DIFF_FILE = /^diff --git /m;
/** A frontmatter line of a page (`built: …`, `lines: …`): every other changed line is the page's text. */
const FRONT_KEY = new RegExp(`^(${Object.keys(PageMeta.shape).join("|")}):`);
const A_PATH = /^a\/(\S+)/;

/** memory/pages/people/x.md -> person:x, memory/pages/areas/y.md -> area:y. */
const pageRef = (path: string) =>
  path
    .replace(PEOPLE_PATH, "person:")
    .replace(AREAS_PATH, "area:")
    .replace(MD, "");

/** Every committed change to a page file, oldest first, one line per commit and file (git keeps every page version). */
function pageCommits() {
  const out = git(OWNER_DATA_DIR, [
    "log",
    "--reverse",
    "--no-renames",
    "--format=%x01%H%x09%cI%x09%s",
    "--name-only",
    "--",
    "memory/pages",
  ]).stdout.toString();
  return out.split("\u0001").flatMap((block) => {
    const [head = "", ...paths] = block.trim().split("\n");
    const [sha, at, subject] = head.split("\t");
    return paths
      .filter((p) => p.endsWith(".md"))
      .map((path) => JSON.stringify({ at, path, sha, subject }));
  });
}

/** The page lines each commit added and removed, by `<sha>:<path>`: body lines, not the frontmatter. One git call. */
export function pageDiffs(shas: string[]) {
  const out = new Map<string, { added: string[]; removed: string[] }>();
  if (shas.length === 0) {
    return out;
  }
  const text = git(OWNER_DATA_DIR, [
    "show",
    "--no-color",
    // Something frozen: the whole file as context, so each changed line is known by its section.
    `--unified=${hasFrozen() ? 100_000 : 0}`,
    "--format=%x01%H",
    ...new Set(shas),
    "--",
    "memory/pages",
  ]).stdout.toString();
  for (const block of text.split("\u0001").slice(1)) {
    const [sha = "", ...rest] = block.split("\n");
    for (const file of rest.join("\n").split(DIFF_FILE).slice(1)) {
      const path = A_PATH.exec(file)?.[1] ?? "";
      const frozen = frozenTitles(pageRef(path));
      const lines = file.split("\n");
      // The section of each line, from the headings in the context; a frozen section's lines are not shown.
      let section = "";
      const hidden = lines.map((l) => {
        section = headingOf(l.slice(1)) ?? section;
        return frozen.has(section);
      });
      const body = (sign: string) =>
        lines
          .filter(
            (l, i) =>
              !hidden[i] && l.startsWith(sign) && !l.startsWith(sign.repeat(3))
          )
          .map((l) => l.slice(1))
          .filter((l) => l.trim() !== "" && l !== "---" && !FRONT_KEY.test(l));
      out.set(`${sha}:${A_PATH.exec(file)?.[1]}`, {
        added: body("+"),
        removed: body("-"),
      });
    }
  }
  return out;
}

/**
 * The pages on disk, by ref, and the page lines citing each observation: not those of a frozen section, which readers
 * hide (`layoutOf`).
 */
function indexPages(parsedPages: Parsed[]) {
  const cites = new Map<string, { line: string; page: string }[]>();
  const pages = new Map<string, Record<Key, string[]>>();
  for (const parsed of parsedPages) {
    const { page } = parsed.meta;
    const { frozen } = layoutOf(page);
    pages.set(page, parsed.raw);
    for (const [key, lines] of Object.entries(parsed.raw)) {
      for (const line of frozen.includes(key as Key) ? [] : lines) {
        for (const id of readLine(key as Key, line).cites) {
          cites.set(id, [...(cites.get(id) ?? []), { line, page }]);
        }
      }
    }
  }
  return { cites, pages };
}

/** The observation ids the search index holds, each with what retired it; null when there is no index. */
const indexed = () =>
  readIndex(
    (db) =>
      new Map(
        db
          .query<{ id: string; superseded_by: string | null }, []>(
            "select id, superseded_by from observations"
          )
          .all()
          .map((r) => [r.id, r.superseded_by])
      )
  );

/** What decides where an observation stands and whether a correction shows yet: the small ledgers, the pages, the index. */
async function readContext() {
  // The page files are read once: the pages and what only a frozen section cites both come from them.
  const parsed = await readParsedPages();
  const [statusInputs, inferred] = await Promise.all([
    readReaderStatusInputs(readCorrections(), undefined, parsed),
    readInferred(),
  ]);
  // The latest record for a name as written wins (who.ts): its line number.
  const inferredLatest = new Map<string, number>();
  for (const [n, p] of inferred.entries()) {
    for (const s of p.namesAndHandles) {
      inferredLatest.set(s, n);
    }
  }
  return {
    ...statusInputs,
    index: indexed(),
    inferredLatest,
    pages: indexPages(parsed),
  };
}
type Context = Awaited<ReturnType<typeof readContext>>;

/**
 * Has a correction reached the index and the pages yet? Exact for hidden observations (still in the index, still cited
 * on a page) and for a kept line (on its page). null: does not apply, no index, or an identity correction (not tracked).
 */
function reflected(c: Correction, ctx: Context) {
  const h = hides(c);
  if (h) {
    const cited = (id: string) =>
      (ctx.pages.cites.get(id) ?? []).some((p) => !h.page || p.page === h.page);
    return {
      index:
        h.page || !ctx.index
          ? null
          : !h.observations.some((id) => ctx.index?.has(id)),
      pages: !h.observations.some(cited),
    };
  }
  if (c.kind === "keep-mine") {
    // Any section: a line under one its page lacks shows in Now.
    const lines = Object.values(ctx.pages.pages.get(c.page) ?? {}).flat();
    return { index: null, pages: lines.some((l) => l.includes(c.text)) };
  }
  return { index: null, pages: null };
}

interface Item {
  /** Refs the item is about: person:, area:, project:, task: (what `about` filters on). */
  about: string[];
  /** When it happened in his life (a line said, a request made); null when it is Life's own act. */
  happenedAt: string | null;
  /** Stable: the ledger and line (`corrections#24`), or the commit and file for a page. */
  id: string;
  /** The ledger record as written (a page change: its commit and path). */
  record: object;
  /** When Life recorded it; for an observation, the start of the run that wrote it. */
  recordedAt: string;
  run: string | null;
  type: string;
  [extra: string]: unknown;
}

/** The task an action line is part of, as a ref: an ask's own id, a task line's target (a reply on no task has none). */
const taskRef = (a: LedgerEntry) => {
  if (a.kind === "ask") {
    return `task:${a.id}`;
  }
  return isTaskLine(a) && a.target !== "chat" ? `task:${a.target}` : null;
};

const refs = (list: unknown[]) =>
  list.filter((x): x is string => typeof x === "string" && x !== "");

/** The item one source line is: its record, typed by its source, with when and what it is about. */
function itemOf(
  source: string,
  line: string,
  n: number,
  ctx: Context
): Item | null {
  if (!line) {
    return null;
  }
  const id = `${source}#${n}`;
  const raw = JSON.parse(line);
  if (source === "pages") {
    const { at, ...record } = raw as { at: string; path: string; sha: string };
    const about = [pageRef(record.path)];
    const recordedAt = new Date(at).toISOString();
    const pageId = `page:${record.sha}:${record.path}`;
    return {
      about,
      happenedAt: null,
      id: pageId,
      record,
      recordedAt,
      run: null,
      type: "page.changed",
    };
  }
  if (source === "corrections") {
    const c = Correction.parse(raw);
    const r = c as Record<string, unknown>;
    const about = refs([r.page, r.person, r.from, r.to]);
    return {
      about,
      happenedAt: null,
      id,
      record: c,
      recordedAt: c.at,
      reflected: reflected(c, ctx),
      run: null,
      type: `correction.${c.kind}`,
    };
  }
  if (source === "supersessions") {
    const s = Supersession.parse(raw);
    return {
      about: refs([s.page]),
      happenedAt: null,
      id,
      record: s,
      recordedAt: s.at,
      run: s.madeBy.run,
      type: "observation.superseded",
    };
  }
  if (source === "inferred") {
    const p = InferredPerson.parse(raw);
    return {
      about: refs([`person:${p.id}`, p.area && `area:${p.area}`]),
      // The latest record for a name as written wins: an older one no longer decides any name.
      current: p.namesAndHandles.some((s) => ctx.inferredLatest.get(s) === n),
      happenedAt: null,
      id,
      record: p,
      recordedAt: p.at,
      run: p.madeBy.run,
      type: "inferred_person",
      used: p.confidence >= INFERRED_USE_AT,
    };
  }
  if (source === "ledger") {
    const a = LedgerEntry.parse(raw);
    if (isBookkeeping(a) || isComplaint(a)) {
      return null;
    }
    const run = typeof a.via === "string" ? null : a.via.run;
    return {
      about: refs([taskRef(a)]),
      happenedAt: a.instruction?.at ?? a.at,
      id,
      record: a,
      recordedAt: a.at,
      run,
      // An ask is handed to the agent, not done by Life, and its task's lines are the agent's or Life's chasing: no outcome of their own.
      type:
        isTaskLine(a) || a.kind === "ask"
          ? `ledger.${a.kind}`
          : `ledger.${a.result}`,
    };
  }
  if (source === "fact-check-answers") {
    const r = FactCheckAnswer.parse(raw);
    return {
      about: [],
      happenedAt: null,
      id,
      record: r,
      recordedAt: r.at,
      run: null,
      type: `fact_check_answer.${r.answer ?? "undone"}`,
    };
  }
  const o = Observation.parse(raw);
  if (isCitedOnlyByFrozen(o, ctx) || isSourceHidden(o.source.channel)) {
    return null;
  }
  const status = observationStatusOf(o, ctx);
  return {
    about: refs([...o.subjects, o.speaker, o.area && `area:${o.area}`]),
    happenedAt: o.at,
    id,
    // He deleted its words: the item says so by its ids alone, never his words.
    record:
      status.state === "deleted"
        ? { id: o.id, madeBy: o.madeBy, unit: o.unit }
        : o,
    recordedAt: runAt(o.madeBy.run),
    run: o.madeBy.run,
    status,
    type: "observation.extracted",
  };
}

/**
 * The observations among `ids` he deleted: by the index's rows (id, message ref, unit, unit hash), and by the ledger's
 * origins (the same), so one not indexed yet, or no index at all, is still caught.
 */
async function readGoneObservations(ids: string[], ctx: Context) {
  if (ids.length === 0) {
    return new Set<string>();
  }
  const d = ctx.deleted ?? NO_DELETIONS;
  const wanted = new Set(ids);
  const origins = [...(await readOrigins()).values()]
    .flat()
    .filter((o) => wanted.has(o.id));
  return new Set([
    ...(readIndex((db) => deletedObservationsOf(db, ids, d)) ?? []),
    ...ids.filter((id) => isGone(id, d)),
    ...origins.filter((o) => isObservationDeleted(o, d)).map((o) => o.id),
  ]);
}

/** The observations cited in page `lines` he deleted. */
const goneCitesOf = (lines: string[], ctx: Context) =>
  readGoneObservations(lines.flatMap(citesOf), ctx);

/**
 * The voice units among `units` holding a turn he deleted or cut, by the turns the watcher's store holds in their span
 * (as `spokenLines` reads their words). A chapter is never read again under a new hash, nor is a day not yet read again.
 */
async function readUnitsWithDeletedTurns(units: string[], d: Deletions) {
  if (d.refs.size + d.cuts.size === 0) {
    return [];
  }
  const cachedUnits = readUnitsFor(units);
  const found = new Set(cachedUnits.map((u) => u.id));
  // shortcut: with no index, `readUnit` scans only the last week's days, so an older voice unit's quote is kept. Upgrade if an index can be missing for long.
  const rest = await Promise.all(
    [...new Set(units)].filter((id) => !found.has(id)).map(readUnit)
  );
  const voice = [...cachedUnits, ...rest].filter(
    (u): u is Unit => u !== undefined && kindOf(u.source) === "voice"
  );
  if (voice.length === 0) {
    return [];
  }
  const isDeletedTurn = (t: VoiceTurn) =>
    isGone(`${t.jobId}:${t.turnIndex}`, d) ||
    isCut(`${t.jobId}:${t.turnIndex}`, d);
  try {
    return await withCaughtUpStore((store) =>
      voice
        .filter((u) =>
          turnsOnUnitDay(turnsBetween(store, u.key, u.start, u.end), u).some(
            isDeletedTurn
          )
        )
        .map((u) => u.id)
    );
  } catch {
    // No caught-up store to tell which turns they hold: their quotes may be his deleted words.
    return voice.map((u) => u.id);
  }
}

/**
 * The units among `units` a deletion reached: deleted whole, read under a hash a deletion changed, or a voice unit
 * holding a turn he deleted. A quote from one may hold his deleted words.
 */
async function readDeletedUnits(units: string[], ctx: Context) {
  const d = ctx.deleted ?? NO_DELETIONS;
  const wanted = new Set(units);
  // shortcut: a chat or mail unit not yet read again under the deleted hash is missed. Upgrade when evidence carries refs.
  return new Set([
    ...units.filter((u) => isGone(u, d)),
    ...(d.oldHashes.size > 0 && wanted.size > 0
      ? readAppendedList(EXTRACTED, Extracted)
          .filter((r) => wanted.has(r.unit) && d.oldHashes.has(r.unitHash))
          .map((r) => r.unit)
      : []),
    ...(await readUnitsWithDeletedTurns(units, d)),
  ]);
}

/** What a why rests on: a supersession's two observations, or a retired status's `by`. */
interface WhyOf {
  by?: string | null;
  observation?: string;
  why?: string | null;
}

/** A why is written from the words of the observations it names: none when he deleted either, their ids kept. */
const whyNow = <T extends WhyOf>(r: T, gone: ReadonlySet<string>): T =>
  typeof r.why === "string" &&
  [r.by, r.observation].some((id) => id && gone.has(id))
    ? { ...r, why: null }
    : r;

/** The observation ids an item's why rests on. */
const whyIdsOf = (it: Item) => {
  const r = (it.type === "observation.superseded" ? it.record : it.status) as
    | WhyOf
    | undefined;
  return [r?.by, r?.observation].filter((x): x is string => Boolean(x));
};

export interface ChangeFilter {
  /** A ref the change is about: person:<id>, area:<id>, project:<id>, task:<id> (an ask and its lines). */
  about?: string;
  cursor?: string;
  limit?: number;
  /** A run id (`madeBy.run`). */
  run?: string;
  /** Recorded at or after this ISO instant. */
  since?: string;
  /** Types or type prefixes: observation, observation.superseded, correction, inferred_person, ledger, ledger.ask, ledger.update, ledger.nudge, ledger.steer, ledger.failed, fact_check_answer, page. */
  types?: string[];
}

export const matchesFilter = (
  it: Pick<Item, "about" | "recordedAt" | "run" | "type">,
  f: ChangeFilter
) =>
  (!f.types?.length ||
    f.types.some((t) => it.type === t || it.type.startsWith(`${t}.`))) &&
  // A run id as `read_processing_runs` gives it (`memory.extract/<run>`) or bare.
  (!f.run || it.run === f.run.slice(f.run.lastIndexOf("/") + 1)) &&
  (!f.since || it.recordedAt >= new Date(f.since).toISOString()) &&
  (!f.about || it.about.includes(f.about));

const monthName = (file: string) =>
  `observations/${file.replace(".jsonl", "")}`;

/**
 * The change feed: every observation extracted, superseded, correction, inferred identity, logged action and committed
 * page change, past `cursor`. Sources in a fixed order (corrections, supersessions, inferred, actions, fact-check answers, each month of
 * observations, pages); sort a page by `recordedAt` to show it. Page changes carry the lines added and removed.
 */
export async function changeFeed(f: ChangeFilter = {}) {
  const months = await filesIn(OBSERVATIONS);
  const pageLines = pageCommits();
  const sources: Source<string>[] = [
    fileSource(CORRECTIONS, "corrections"),
    fileSource(SUPERSESSIONS, "supersessions"),
    fileSource(INFERRED, "inferred"),
    fileSource(LEDGER, "ledger"),
    fileSource(FACT_CHECK_ANSWERS, "fact-check-answers"),
    ...months.map((m) => fileSource(join(OBSERVATIONS, m), monthName(m))),
    listSource("pages", pageLines),
  ];
  const ctx = await readContext();
  const page = feedPage(
    sources,
    parseCursor(f.cursor),
    f.limit ?? PAGE,
    (s, line, n) => {
      const it = itemOf(s, line, n, ctx);
      return it && matchesFilter(it, f) ? it : null;
    }
  );
  const commits = page.items.flatMap((it) =>
    it.type === "page.changed"
      ? [it.record as { path: string; sha: string }]
      : []
  );
  const diffs = pageDiffs(commits.map((c) => c.sha));
  // His deleted words never show: not on a page line citing a deleted observation, not in the why of a supersession
  // (or a retired status) touching one, not in an inferred person's quote from a unit a deletion reached. Their ids stay.
  const gone = await readGoneObservations(
    [
      ...[...diffs.values()].flatMap((x) =>
        [...x.added, ...x.removed].flatMap(citesOf)
      ),
      ...page.items.flatMap((it) => whyIdsOf(it)),
    ],
    ctx
  );
  const deletedUnits = await readDeletedUnits(
    page.items.flatMap((it) =>
      it.type === "inferred_person"
        ? (it.record as InferredPerson).evidence.map((e) => e.unit)
        : []
    ),
    ctx
  );
  const recordNow = (it: Item) => {
    if (it.type === "observation.superseded") {
      return whyNow(it.record as Supersession, gone);
    }
    if (it.type === "inferred_person") {
      const p = it.record as InferredPerson;
      return {
        ...p,
        evidence: p.evidence.map((e) =>
          deletedUnits.has(e.unit) ? { deleted: true, unit: e.unit } : e
        ),
      };
    }
    return it.record;
  };
  return {
    count: page.items.length,
    cursor: page.cursor,
    items: page.items.map((it): Item => {
      const c = it.record as { path?: string; sha?: string };
      const diff = diffs.get(`${c.sha}:${c.path}`);
      return it.type === "page.changed"
        ? {
            ...it,
            ...(diff && {
              added: withoutLinesCiting(diff.added, gone),
              removed: withoutLinesCiting(diff.removed, gone),
            }),
          }
        : {
            ...it,
            record: recordNow(it),
            ...(it.status ? { status: whyNow(it.status, gone) } : {}),
          };
    }),
    observedAt: clock().toISOString(),
    remaining: page.remaining,
  };
}

// --- one observation with its evidence -----------------------------------------------------------------------------------

/**
 * One observation with everything that says how far to trust it: the observation and its lifecycle, the source (channel,
 * ref, time, speaker, quote), the unit to read it in (`fetch`, `read_chat_history`), who it is about as filed and as resolved now
 * (inferred people marked, with their confidence), the owner's corrections, supersessions, the pages that cite it and
 * whether the index still holds it. Every version of the observation in the ledger is listed.
 */
export async function readObservation(id: string) {
  if (!ObservationId.safeParse(id).success) {
    throw new Error("an observation id is obs_ and 12 hex");
  }
  const versions = [...(await readOrigins())].flatMap(([m, origins]) => {
    const ns = origins.flatMap((r) => (r.id === id ? [r.n] : []));
    const lines = ns.length > 0 ? linesOf(join(OBSERVATIONS, m)) : [];
    return ns.map((n) => ({
      id: `${monthName(m)}#${n}`,
      o: Observation.parse(JSON.parse(lines[n] as string)),
    }));
  });
  if (versions.length === 0) {
    throw new Error(`no observation ${id}`);
  }
  const ctx = await readContext();
  const o = (versions.find((v) => isCurrent(ctx, v.o)) ?? versions.at(-1))
    ?.o as Observation;
  if (isCitedOnlyByFrozen(o, ctx)) {
    throw new Error(
      `observation ${id} is hidden while an add-on that wrote it is off`
    );
  }
  if (observationStatusOf(o, ctx).state === "deleted") {
    throw new Error(`observation ${id} was deleted`);
  }
  if (isSourceHidden(o.source.channel)) {
    throw new Error(
      `observation ${id} is hidden: the owner hid ${o.source.channel} from memory`
    );
  }
  const people = await readPeople();
  const unit = await readUnit(o.unit);
  const chats = chatHandles(unit ? [unit] : []);
  const now = aboutNow(
    [o],
    await readUnresolvedPeople(),
    directoryPartiesOf(people.truth),
    people.inferred,
    people.contacts,
    people,
    chats
  )[0] as Observation;
  const inferred = latestInUseOf(people.inferred);
  const handle = o.speaker === OWNER ? "me" : (authorFrom(o, chats) ?? null);
  const chat = unit && kindOf(unit.source) === "chat";
  // The page lines citing it, but those also resting on an observation he deleted.
  const citing = ctx.pages.cites.get(id) ?? [];
  const goneOnPages = await goneCitesOf(
    citing.map((c) => c.line),
    ctx
  );
  const citingNow = citing.filter(
    (c) => !citesOf(c.line).some((x) => goneOnPages.has(x))
  );
  const replaces = [...ctx.retired.values()].filter(
    (s) => s.by === id && s.observation !== id
  );
  const status = observationStatusOf(o, ctx);
  const goneNamed = await readGoneObservations(
    [
      ...replaces.map((s) => s.observation),
      ...(status.state === "retired" ? [status.by] : []),
    ],
    ctx
  );
  return {
    corrections: [
      ...hiding(ctx.corrections, id),
      ...ctx.corrections.filter(
        (c) => "nameOrHandle" in c && c.nameOrHandle === handle
      ),
    ],
    index: ctx.index
      ? { holds: ctx.index.has(id), supersededBy: ctx.index.get(id) ?? null }
      : null,
    observation: o,
    observedAt: clock().toISOString(),
    pages: citingNow,
    read: unit
      ? [
          { id: unit.id, tool: "fetch" },
          ...(chat
            ? [
                {
                  chat: unit.key,
                  from: o.date,
                  to: o.date,
                  tool: "read_chat_history",
                },
              ]
            : []),
        ]
      : [],
    replaces: replaces.map((s) => whyNow(s, goneNamed)),
    speaker: {
      filed: o.speaker,
      handle,
      name: now.speakerName ?? people.names.get(now.speaker) ?? null,
      now: now.speaker,
    },
    status: whyNow(status, goneNamed),
    subjects: now.subjects.map((ref) => {
      const inferredPerson = inferred.get(ref);
      return {
        filed: o.subjects.includes(ref),
        inferred: inferredPerson
          ? {
              confidence: inferredPerson.confidence,
              relation: inferredPerson.relation,
            }
          : null,
        name: people.names.get(ref) ?? null,
        ref,
      };
    }),
    unit: unit
      ? {
          date: unit.date,
          id: unit.id,
          key: unit.key,
          source: unit.source,
          title: unit.title,
        }
      : null,
    versions: versions.map((v) => ({
      id: v.id,
      prompt: v.o.madeBy.prompt,
      recordedAt: runAt(v.o.madeBy.run),
      run: v.o.madeBy.run,
      status: observationStatusOf(v.o, ctx).state,
    })),
  };
}
