import { join } from "node:path";

import { clock } from "../../core/clock";
import { linesOf } from "../../core/file-lines";
import { filesIn } from "../../core/files";
import { git } from "../../core/git";
import { OWNER_DATA_DIR } from "../../core/paths";
import { InferredPerson } from "../../records/inferred-person";
import { Observation, ObservationId } from "../../records/observation";
import { readCorrections } from "../corrections/corrections";
import {
  isGone,
  isObservationDeleted,
  NO_DELETIONS,
  whyNow,
} from "../corrections/deletions";
import {
  hiddenRecordWordsOf,
  isSourceHidden,
} from "../corrections/hidden-sources";
import {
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
import { deletedObservationsOf } from "../search/index-rows";
import { lifeNameWords, lifeNamesOfTurns } from "../search/named-by-life";
import {
  CORRECTIONS,
  FACT_CHECK_ANSWERS,
  INFERRED,
  LEDGER,
  OBSERVATIONS,
  SUPERSESSIONS,
} from "../store/memory-paths";
import { PAGE } from "../store/page-cursor";
import { readIndex } from "../store/read-index";
import { readUnit } from "../units/read-units";
import { kindOf } from "../units/sources";
import { deletedQuotesOf, quoteKeyOf } from "../units/unit-lines";
import type { ChangeContext, ChangeFilter } from "./change-feed-items";
import {
  itemOf,
  matchesFilter,
  PageCommitRef,
  pageRef,
  redactFeedItems,
  whyIdsOf,
} from "./change-feed-items";
import type { Source } from "./feed-page";
import { feedPage, fileSource, listSource, parseCursor } from "./feed-page";

export { feedPage, fileSource, parseCursor, type Source } from "./feed-page";

// What changed in the memory, and why to trust it, as JSON for the status reads: `read_memory_changes` (every observation, supersession,
// correction, inferred person, action and page change, by cursor) and `read_observation` (one observation with its evidence).
// With run-log.ts (`read_processing_runs`) and host/status/life.ts (`lifeStatus`), the connector's status tools and `bun life memory changes|observation|status|runs`.
// Read-only: no model, no write, no source except `read_observation`'s cited unit (docs/status-reads.md). Lists are complete: every item is reachable through its cursor, never cut
// to "+N more". Contracts: docs/status-reads.md.

// --- the change feed -----------------------------------------------------------------------------------------------

const DIFF_FILE = /^diff --git /m;
/** A frontmatter line of a page (`built: …`, `lines: …`): every other changed line is the page's text. */
const FRONT_KEY = new RegExp(`^(${Object.keys(PageMeta.shape).join("|")}):`);
const A_PATH = /^a\/(\S+)/;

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
              hidden[i] !== true &&
              l.startsWith(sign) &&
              !l.startsWith(sign.repeat(3))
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
const PAGE_KEYS: readonly Key[] = [
  "between_us",
  "earlier",
  "health",
  "now",
  "views",
];

function indexPages(parsedPages: Parsed[]) {
  const cites = new Map<string, { line: string; page: string }[]>();
  const pages = new Map<string, Record<Key, string[]>>();
  for (const parsed of parsedPages) {
    const { page } = parsed.meta;
    const { frozen } = layoutOf(page);
    pages.set(page, parsed.raw);
    for (const key of PAGE_KEYS) {
      const lines = parsed.raw[key];
      for (const line of frozen.includes(key) ? [] : lines) {
        for (const id of readLine(key, line).cites) {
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
async function readContext(): Promise<ChangeContext> {
  // The page files are read once: the pages and what only a frozen section cites both come from them.
  const parsed = await readParsedPages();
  const statusInputs = await readReaderStatusInputs(
    readCorrections(),
    undefined,
    parsed
  );
  const inferred = readInferred();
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

/**
 * The observations among `ids` he deleted: by the index's rows (id, message ref, unit, unit hash), and by the ledger's
 * origins (the same), so one not indexed yet, or no index at all, is still caught.
 */
async function readGoneObservations(ids: string[], ctx: ChangeContext) {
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
const goneCitesOf = (lines: string[], ctx: ChangeContext) =>
  readGoneObservations(lines.flatMap(citesOf), ctx);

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
  const commits = page.items.flatMap((it) => {
    if (it.type !== "page.changed") {
      return [];
    }
    const parsed = PageCommitRef.safeParse(it.record);
    return parsed.success ? [parsed.data] : [];
  });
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
  const inferredPairs = page.items.flatMap((it) => {
    if (it.type !== "inferred_person") {
      return [];
    }
    const parsed = InferredPerson.safeParse(it.record);
    return parsed.success ? parsed.data.evidence : [];
  });
  const d = ctx.deleted ?? NO_DELETIONS;
  const hasDeletions =
    d.refs.size > 0 || d.cuts.size > 0 || d.oldHashes.size > 0;
  const deletedEvidence =
    inferredPairs.length > 0 && hasDeletions
      ? await (async () => {
          const people = await readPeople();
          return await deletedQuotesOf(
            inferredPairs,
            people.resolve,
            people.truth,
            d
          );
        })()
      : new Set<string>();
  return {
    count: page.items.length,
    cursor: page.cursor,
    items: redactFeedItems(page.items, diffs, gone, deletedEvidence),
    observedAt: clock().toISOString(),
    remaining: page.remaining,
  };
}

// --- one observation with its evidence -----------------------------------------------------------------------------------

/** The name Life gives the unnamed voice a fact was heard from, marked as its own reading. */
const heardName = ({ source, speaker }: Observation) => {
  const name = speaker.startsWith("unknown:")
    ? readIndex((db) => lifeNamesOfTurns(db, [source.ref]).get(source.ref)?.[0])
    : undefined;
  return name ? lifeNameWords(name) : undefined;
};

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
    return ns.flatMap((n) => {
      const raw = lines[n];
      return raw !== undefined
        ? [
            {
              id: `${monthName(m)}#${n}`,
              o: Observation.parse(JSON.parse(raw)),
            },
          ]
        : [];
    });
  });
  if (versions.length === 0) {
    throw new Error(`no observation ${id}`);
  }
  const ctx = await readContext();
  const chosen = versions.find((v) => isCurrent(ctx, v.o)) ?? versions.at(-1);
  if (!chosen) {
    throw new Error(`no observation ${id}`);
  }
  const { o } = chosen;
  if (isCitedOnlyByFrozen(o, ctx)) {
    throw new Error(
      `observation ${id} is hidden while an add-on that wrote it is off`
    );
  }
  if (observationStatusOf(o, ctx).state === "deleted") {
    throw new Error(`observation ${id} was deleted`);
  }
  if (isSourceHidden(o.source.channel)) {
    throw new Error(hiddenRecordWordsOf(id));
  }
  const people = await readPeople();
  const unit = await readUnit(o.unit);
  const chats = chatHandles(unit ? [unit] : []);
  const now =
    aboutNow(
      [o],
      await readUnresolvedPeople(),
      directoryPartiesOf(people.truth),
      people.inferred,
      people.contacts,
      people,
      chats
    )[0] ?? o;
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
  const inferredEvidence = now.subjects.flatMap(
    (ref) => inferred.get(ref)?.evidence ?? []
  );
  const deletedInferredEvidence = await deletedQuotesOf(
    inferredEvidence,
    people.resolve,
    people.truth,
    ctx.deleted ?? NO_DELETIONS
  );
  const isAllEvidenceGone = (p: InferredPerson) =>
    p.evidence.length > 0 &&
    p.evidence.every((e) =>
      deletedInferredEvidence.has(quoteKeyOf(e.unit, e.quote))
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
          ...(chat === true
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
      name:
        heardName(o) ??
        now.speakerName ??
        people.names.get(now.speaker) ??
        null,
      now: now.speaker,
    },
    status: whyNow(status, goneNamed),
    subjects: now.subjects.map((ref) => {
      const inferredPerson = inferred.get(ref);
      const isGuessGone =
        inferredPerson !== undefined && isAllEvidenceGone(inferredPerson);
      return {
        filed: o.subjects.includes(ref),
        inferred: inferredPerson
          ? {
              confidence: inferredPerson.confidence,
              relation: isGuessGone ? null : inferredPerson.relation,
            }
          : null,
        name: isGuessGone ? null : (people.names.get(ref) ?? null),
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
