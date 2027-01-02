import type { Database } from "bun:sqlite";

import { isReplayedCopy } from "../../core/clock";
import { CANDIDATES } from "../../core/embedder";
import type { FileStamp } from "../../core/file-stamp";
import { readFileStamp } from "../../core/file-stamp";
import { fuse } from "../../core/fusion";
import { redact } from "../../core/redact";
import { thrownErrorOf } from "../../core/thrown-error";
import { readOwnerName } from "../../models/prompt-parts";
import { searchVoice } from "../../voice-server/voice-server-search";
import { readStore, withStore } from "../../voice-server/voice-store";
import { turnPlace, turnRef } from "../../voice-server/voice-turns";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isCut, isDeleted, isGone } from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import { directoryPartiesOf, OWNER } from "../identity/read-truth";
import { holdsName } from "../identity/unit-names";
import { hiddenIdsIn, withoutIds } from "../index/hidden-source-reads";
import {
  readEpisodesByIds,
  readEpisodesOverlapping,
} from "../index/memory-reads";
import {
  hasVoiceDeletionScope,
  isVoiceTurnDeleted,
  voiceDeletionScopeOf,
} from "../index/voice-deletion-scope";
import { situationBlock } from "../pages/situation-parts";
import type { StandingEpisodes } from "../pages/situation-reads";
import {
  citedOf,
  readSituationParts,
  readSituationRefs,
  standingPartsOf,
} from "../pages/situation-reads";
import {
  currentSummaries,
  summaryLine,
  summaryTextOf,
} from "../people/conversation-summaries";
import { readPeople } from "../people/read-people";
import { CORRECTIONS, INDEX } from "../store/memory-paths";
import { readIndex } from "../store/read-index";
import { dayNow, dayRanges, localDate, localTime } from "../time/zone-store";
import type { DayRange, InstantRange } from "../time/zone-time";
import { daysMeet, inDays } from "../time/zone-time";
import { readPassageCandidates } from "../units/passages";
import { listening } from "../units/sources";
import { chatHits, MAIL_HITS, mailHits } from "./chat-hits";
import { syncSearchedEpisodes } from "./episode-index-sync";
import type { IndexRow } from "./index-rows";
import {
  COLUMNS,
  CURRENT,
  episodeLine,
  episodeTextNow,
  LIMIT,
  observationLine,
  unitLine,
  unitRowsOf,
  withIndex,
} from "./index-rows";
import {
  lifeNamesOfEpisodes,
  lifeNamesOfTurns,
  lifeNamesOfUnits,
} from "./named-by-life";
import { focus, holdsAll } from "./text-match";
import { embedQuery, readNearestGroups } from "./vectors";

// `bun life memory search <words>` and the connector's `search`: episodes, observations and units matching the words
// (from LIFE_STATE_DIR/memory/index.sqlite), the exact spoken words (the voice server's search), chats and mail, each ranked by meaning
// and by words, fused (`fuse`), opening with the situations they bear on.

/** A section's first `limit` lines (its last, `newest`), saying so when there were more. */
const cut = (lines: string[], newest = false, limit = LIMIT) =>
  lines.length > limit
    ? [
        ...(newest ? lines.slice(-limit) : lines.slice(0, limit)),
        `(cut at ${limit}: narrow with \`from\` and \`to\`)`,
      ]
    : lines;

const VOICE_LIMIT = 20;
const VOICE_MAX = 300;
export const EPISODE_SYNC_BUSY_MS = 2000;

const WORD = /[\p{L}\p{N}]+/gu;

const hasDayBound = (r: DayRange) =>
  (r.from !== undefined && r.from !== "") ||
  (r.to !== undefined && r.to !== "");

/** Every word quoted, so FTS5 reads them as words, never as its query syntax. */
const ftsQuery = (q: string, op: "AND" | "OR") =>
  (q.match(WORD) ?? []).map((w) => `"${w}"`).join(` ${op} `);

/** The local days `from` to `to` (both included, either open) as a SQL condition on `col`, with its values. */
const between = (col: string, r: DayRange) => ({
  args: [r.from, r.to]
    .filter((d): d is string => d !== undefined && d !== "")
    .map((d) => d.slice(0, 10)),
  sql: `${r.from !== undefined && r.from !== "" ? ` and ${col} >= ?` : ""}${r.to !== undefined && r.to !== "" ? ` and ${col} <= ?` : ""}`,
});

/** Rows of `sql` (taking the ids as JSON) for `ids`, in their order. */
function rowsFor<R extends { id: string }>(
  db: Database,
  sql: string,
  ids: string[]
) {
  const byId = new Map(
    db
      .query<R, [string]>(sql)
      .all(JSON.stringify(ids))
      .map((r) => [r.id, r])
  );
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** The candidates for a section's FTS query, by stored hash and by words. */
function candidatesOf(
  db: Database,
  query: string,
  hasVector: boolean,
  sql: { hashes: string; words: string },
  args: string[]
) {
  return {
    hashes: hasVector
      ? db
          .query<{ id: string; hash: string }, string[]>(sql.hashes)
          .all(...args)
      : [],
    held: query
      ? db
          .query<{ id: string }, string[]>(sql.words)
          .all(query, ...args)
          .map((r) => r.id)
      : [],
  };
}

const rankedIds = (near: string[], held: string[]) =>
  fuse([near, held])
    .slice(0, LIMIT + 1)
    .map(([id]) => id);

function unitCandidates(
  db: Database,
  q: string,
  range: DayRange,
  hasVector: boolean,
  op: "AND" | "OR",
  d: Deletions
) {
  const u = between("u.date", range);
  const found = candidatesOf(
    db,
    ftsQuery(q, op),
    hasVector,
    {
      hashes: `select u.id, h.hash from units u join search_hashes h on h.id = u.id where 1${u.sql}`,
      words: `select u.id from unit_search s join units u on u.id = s.id
          where unit_search match ?${u.sql} order by rank limit ${CANDIDATES}`,
    },
    u.args
  );
  if (d.refs.size === 0) {
    return found;
  }
  return {
    hashes: found.hashes.filter((r) => !isGone(r.id, d)),
    held: found.held.filter((id) => !isGone(id, d)),
  };
}

interface IndexedObs {
  channel: string;
  id: string;
  ref: string;
  unit: string;
  unitHash: string | null;
}

const isIndexedObsDeleted = (o: IndexedObs, d: Deletions) =>
  isDeleted(
    {
      channel: o.channel,
      id: o.id,
      ref: o.ref,
      unit: o.unit,
      unitHash: o.unitHash ?? undefined,
    },
    d
  );

function observationCandidates(
  db: Database,
  q: string,
  range: DayRange,
  hasVector: boolean,
  d: Deletions
) {
  const o = between("o.date", range);
  const query = ftsQuery(q, "AND");
  const hashes = hasVector
    ? db
        .query<IndexedObs & { hash: string }, string[]>(
          `select o.id, o.unit, o.channel, o.ref, l.made_hash as unitHash, h.hash from observations o left join observation_lines l on l.id = o.id join search_hashes h on h.id = o.id where ${CURRENT}${o.sql}`
        )
        .all(...o.args)
        .filter((r) => !isIndexedObsDeleted(r, d))
        .map(({ hash, id }) => ({ hash, id }))
    : [];
  const held = query
    ? db
        .query<IndexedObs, string[]>(
          `select o.id, o.unit, o.channel, o.ref, l.made_hash as unitHash from search s join observations o on o.id = s.id left join observation_lines l on l.id = o.id
            where search match ? and ${CURRENT}${o.sql} order by rank limit ${CANDIDATES}`
        )
        .all(query, ...o.args)
        .filter((r) => !isIndexedObsDeleted(r, d))
        .map((r) => r.id)
    : [];
  return { hashes, held };
}

function matchedLines(
  db: Database,
  obsIds: string[],
  unitIds: string[],
  d: Deletions = deletionsNow(),
  withLifeNames = false,
  limit = LIMIT
) {
  const hits = rowsFor<IndexRow>(
    db,
    `select ${COLUMNS} from observations o where o.id in (select value from json_each(?)) and ${CURRENT}`,
    obsIds
  ).filter((r) => !isDeleted(r, d));
  const said = withLifeNames
    ? lifeNamesOfTurns(
        db,
        hits.map((r) => r.ref ?? "")
      )
    : undefined;
  const observations = hits.map((r) => observationLine(r, said));
  const found = unitRowsOf(db, unitIds, d);
  const inUnits = withLifeNames
    ? lifeNamesOfUnits(
        db,
        found.map((u) => u.id)
      )
    : undefined;
  const units = found.map((u) => unitLine(u, inUnits));
  if (observations.length + units.length === 0) {
    return ["(nothing found)"];
  }
  return [
    ...cut(observations, false, limit),
    ...(units.length > 0
      ? ["", "Units (titles, summaries, topics):", ...cut(units, false, limit)]
      : []),
  ];
}

// A hidden word alone must not confirm a guess through an agent-visible source link.
export function supportsVoiceQuery(query: string, text: string) {
  const visible = text.replaceAll(
    /\[(?:(?:secret|key block|IBAN|number) removed|line removed: looked like a secret)\]/g,
    " "
  );
  return visible === text || holdsAll(query)(visible);
}

/** A passage of `search` as it shows: a turn of its span gone whole, cut in, or inside a deleted unit/episode drops it, since its words are the voice server's as they were. */
export const shownVoiceHitsOf = <
  H extends {
    capturedFrom?: string | null;
    conversationId?: string;
    firstTurn: number;
    jobId: string;
    lastTurn: number;
  },
>(
  hits: H[],
  d: Deletions = deletionsNow()
) => {
  const scope = hasVoiceDeletionScope(d) ? voiceDeletionScopeOf(d) : undefined;
  return hits.filter((h) => {
    if (
      h.conversationId !== undefined &&
      (isGone(h.conversationId, d) || isCut(h.conversationId, d))
    )
      return false;
    for (let i = h.firstTurn; i <= h.lastTurn; i += 1) {
      if (
        isVoiceTurnDeleted(
          {
            at: i === h.firstTurn ? h.capturedFrom : undefined,
            conversationId: h.conversationId,
            jobId: h.jobId,
            turnIndex: i,
          },
          d,
          scope
        )
      ) {
        return false;
      }
    }
    return true;
  });
};

/**
 * The voice section of `search`: the voice server's best passages for the words, each under its first turn's ref, which
 * opens and plays that moment, then its conversation's id, which plays it whole. Never a turn's bare number: a model
 * joined it to the conversation's id, a link that opens nothing.
 */
async function voiceHits(
  words: string,
  ranges: InstantRange[],
  limit = VOICE_LIMIT
) {
  if (isSourceHidden("voice")) {
    return ["(voice: the owner hid it from memory)"];
  }
  if (!listening()) {
    return ["(no voice source)"];
  }
  try {
    const found = await Promise.all(
      ranges.map((range) => searchVoice(words, range, limit))
    );
    if (isSourceHidden("voice") || !listening()) return ["(nothing found)"];
    const key = (h: (typeof found)[number][number]) =>
      `${h.jobId}:${h.firstTurn}:${h.lastTurn}`;
    const byKey = new Map(found.flat().map((h) => [key(h), h]));
    const hits = shownVoiceHitsOf(
      fuse(found.map((rows) => rows.map(key))).flatMap(
        ([id]) => byKey.get(id) ?? []
      )
    )
      .map((h) => ({ ...h, text: redact(h.text) }))
      .filter((h) => supportsVoiceQuery(words, h.text))
      .slice(0, limit);
    if (hits.length === 0) {
      return ["(nothing found)"];
    }
    return await withStore(
      (store) =>
        hits.flatMap((h) => {
          const p = turnPlace(store, h.jobId, h.firstTurn);
          const at =
            h.capturedFrom !== null && h.capturedFrom !== ""
              ? localTime(h.capturedFrom)
              : "?";
          const conversation = p?.conversation ?? h.conversationId;
          const cited = p
            ? `${turnRef(h.jobId, h.firstTurn, p.at)} ${at} in ${conversation}`
            : `${conversation} ${at}`;
          return `- ${cited}: ${focus(h.text, words, VOICE_MAX).replaceAll(/\s*\n\s*/g, " / ")}`;
        }),
      readStore
    );
  } catch (error) {
    return [`(voice search unavailable: ${thrownErrorOf(error).message})`];
  }
}

interface UnboundedIndexHashes {
  epItems: readonly { id: string; text: string }[];
  episodeHashes: readonly { id: string; hash: string }[];
  observationHashes: readonly { id: string; hash: string }[];
  stamp: string;
  unitHashes: readonly { id: string; hash: string }[];
}

let keptIndexHashes: UnboundedIndexHashes | undefined;

const fileStampKeyOf = (stamp: FileStamp | undefined) =>
  stamp
    ? `${stamp.ino}:${stamp.birthtimeMs}:${stamp.size}:${stamp.mtimeMs}`
    : "";

function readUnboundedIndexHashes(
  db: Database,
  d: Deletions
): UnboundedIndexHashes {
  const stamp = `${INDEX}\0${fileStampKeyOf(readFileStamp(INDEX))}\0${fileStampKeyOf(readFileStamp(`${INDEX}-wal`))}\0${fileStampKeyOf(readFileStamp(CORRECTIONS))}`;
  if (keptIndexHashes?.stamp === stamp) {
    return keptIndexHashes;
  }
  const epItems = db
    .query<{ id: string; text: string }, []>(
      "select s.id, s.text from searched_texts s where s.id in (select distinct episode from episode_days) order by s.at"
    )
    .all();
  const episodeHashes = db
    .query<{ id: string; hash: string }, [string]>(
      "select id, hash from search_hashes where id in (select value from json_each(?))"
    )
    .all(JSON.stringify(epItems.map((i) => i.id)));
  const observationHashes = db
    .query<IndexedObs & { hash: string }, []>(
      `select o.id, o.unit, o.channel, o.ref, l.made_hash as unitHash, h.hash from observations o left join observation_lines l on l.id = o.id join search_hashes h on h.id = o.id where ${CURRENT}`
    )
    .all()
    .filter((r) => !isIndexedObsDeleted(r, d))
    .map(({ hash, id }) => ({ hash, id }));
  const unitRows = db
    .query<{ id: string; hash: string }, []>(
      "select u.id, h.hash from units u join search_hashes h on h.id = u.id"
    )
    .all();
  const unitHashes =
    d.refs.size === 0 ? unitRows : unitRows.filter((r) => !isGone(r.id, d));
  keptIndexHashes = {
    epItems,
    episodeHashes,
    observationHashes,
    stamp,
    unitHashes,
  };
  return keptIndexHashes;
}

/** The stored hashes of a section's texts, and the ids holding every word. */
function textCandidates(
  db: Database,
  items: { id: string; text: string }[],
  holds: (text: string) => boolean,
  hasVector: boolean
) {
  return {
    hashes: hasVector
      ? db
          .query<{ id: string; hash: string }, [string]>(
            "select id, hash from search_hashes where id in (select value from json_each(?))"
          )
          .all(JSON.stringify(items.map((i) => i.id)))
      : [],
    held: items
      .filter((i) => holds(i.text))
      .toReversed()
      .map((i) => i.id),
  };
}

/** Per-phase timings emitted from `search` into `search.worker.roundtrip` span counters. */
export interface SearchPhases {
  embedMs?: number;
  formatMs?: number;
  indexMs?: number;
  passagesMs?: number;
  syncMs?: number;
  vectorMs?: number;
  voiceMs?: number;
}

const roundMs = (ms: number) => Math.round(ms * 10) / 10;

/**
 * `from`/`to` (local days, both included) bound every section. Each ranks by meaning and by words, fused (`fuse`).
 * Every section leaves out what he deleted (`deletionsNow`), the same for every reader.
 */
export async function search(
  words: string,
  asked: DayRange & {
    busyMs?: number;
    limit?: number;
    withLifeNames?: boolean;
  },
  extraSituationRefs: (ref: string) => readonly string[],
  onPhases?: (phases: SearchPhases) => void
) {
  const phases: SearchPhases = {};
  const busyMs = asked.busyMs ?? EPISODE_SYNC_BUSY_MS;
  const limit = Math.min(LIMIT, asked.limit ?? LIMIT);
  const voiceLimit =
    asked.limit === undefined
      ? VOICE_LIMIT
      : Math.min(VOICE_LIMIT, asked.limit);
  // A replayed copy's search ends at its clock's day, asked or not: nothing later is found.
  const today = dayNow();
  const o =
    isReplayedCopy() &&
    (asked.to === undefined || asked.to === "" || asked.to > today)
      ? { ...asked, to: today }
      : asked;
  const ranges = dayRanges(o.from, o.to);
  const holds = holdsAll(words);
  const voiceStarted = performance.now();
  const voice = voiceHits(words, ranges, voiceLimit).then((lines) => {
    phases.voiceMs = roundMs(performance.now() - voiceStarted);
    return lines;
  });
  const embedStarted = performance.now();
  const [{ note, vector }, summaries] = await Promise.all([
    embedQuery(words).then((res) => {
      phases.embedMs = roundMs(performance.now() - embedStarted);
      return res;
    }),
    // Conversation summaries are of recorded conversations alone: they hide with voice.
    (isSourceHidden("voice")
      ? Promise.resolve([])
      : currentSummaries(readStore)
    ).catch(
      (error: unknown) =>
        `(conversation summaries unavailable: ${error instanceof Error ? error.message : String(error)})`
    ),
  ]);
  const corrections = readCorrections();
  const syncStarted = performance.now();
  const rangedEpisodes = hasDayBound(o)
    ? readEpisodesOverlapping(
        { from: o.from ?? "0000-01-01", to: o.to ?? "9999-12-31" },
        corrections,
        INDEX,
        busyMs
      ).filter(inDays(o))
    : null;
  if (!rangedEpisodes) {
    syncSearchedEpisodes(corrections, INDEX, busyMs);
  }
  phases.syncMs = roundMs(performance.now() - syncStarted);
  const spoken =
    typeof summaries === "string"
      ? []
      : summaries.filter((h) => daysMeet(o, localDate(h.at)));
  const d = deletionsNow();
  const indexStarted = performance.now();
  const allCandidates = withIndex((db) => {
    const isUnbounded = !hasDayBound(o);
    if (isUnbounded && vector !== undefined) {
      const cached = readUnboundedIndexHashes(db, d);
      return {
        episodes: {
          hashes: cached.episodeHashes,
          held: cached.epItems
            .filter((i) => holds(i.text))
            .toReversed()
            .map((i) => i.id),
        },
        observations: {
          hashes: cached.observationHashes,
          held: observationCandidates(db, words, o, false, d).held,
        },
        summaries: textCandidates(
          db,
          spoken.map((h) => ({ id: h.ref, text: summaryTextOf(h) })),
          holds,
          true
        ),
        units: {
          hashes: cached.unitHashes,
          held: unitCandidates(db, words, o, false, "AND", d).held,
        },
      };
    }
    const epItems = rangedEpisodes
      ? rangedEpisodes.map((m) => ({ id: m.id, text: episodeTextNow(m) }))
      : db
          .query<{ id: string; text: string }, []>(
            "select s.id, s.text from searched_texts s where s.id in (select distinct episode from episode_days) order by s.at"
          )
          .all();
    return {
      episodes: textCandidates(db, epItems, holds, vector !== undefined),
      observations: observationCandidates(
        db,
        words,
        o,
        vector !== undefined,
        d
      ),
      summaries: textCandidates(
        db,
        spoken.map((h) => ({ id: h.ref, text: summaryTextOf(h) })),
        holds,
        vector !== undefined
      ),
      units: unitCandidates(db, words, o, vector !== undefined, "AND", d),
    };
  });
  if (typeof allCandidates === "string") {
    onPhases?.(phases);
    return allCandidates;
  }
  phases.indexMs = roundMs(performance.now() - indexStarted);
  // What he hid from memory leaves after ranking's inputs are read (their caches stay whole) and before any is ranked.
  const gone = withIndex((db) => hiddenIdsIn(db));
  const candidates =
    typeof gone === "string"
      ? allCandidates
      : {
          episodes: withoutIds(allCandidates.episodes, gone.episodes),
          observations: withoutIds(
            allCandidates.observations,
            gone.observations
          ),
          summaries: allCandidates.summaries,
          units: withoutIds(allCandidates.units, gone.units),
        };
  const passagesStarted = performance.now();
  const chat = readPassageCandidates(
    words,
    o,
    false,
    undefined,
    vector !== undefined
  );
  const mail = readPassageCandidates(
    words,
    o,
    true,
    undefined,
    vector !== undefined
  );
  phases.passagesMs = roundMs(performance.now() - passagesStarted);
  const vectorStarted = performance.now();
  const near = readNearestGroups(vector, {
    chats: chat.hashes,
    episodes: candidates.episodes.hashes,
    mail: mail.hashes,
    observations: candidates.observations.hashes,
    summaries: candidates.summaries.hashes,
    units: candidates.units.hashes,
  });
  phases.vectorMs = roundMs(performance.now() - vectorStarted);
  const formatStarted = performance.now();
  const ranked = fuse([near.episodes, candidates.episodes.held]).map(
    ([id]) => id
  );
  const topIds = ranked.slice(0, limit);
  const top = new Set(topIds);
  const found = rangedEpisodes
    ? rangedEpisodes.filter((m) => top.has(m.id))
    : readEpisodesByIds(topIds, corrections, INDEX, 0).filter(inDays(o));
  const rankedSummaries = fuse([near.summaries, candidates.summaries.held]).map(
    ([id]) => id
  );
  const topSummaries = rankedSummaries.slice(0, limit);
  const foundSummaries = topSummaries.flatMap(
    (id) => spoken.find((h) => h.ref === id) ?? []
  );
  const mailLimit =
    asked.limit === undefined ? MAIL_HITS : Math.min(MAIL_HITS, asked.limit);
  const [situations, voiceLines, chats, mailLines] = await Promise.all([
    readSituations(
      words,
      (cited) => readEpisodesByIds(cited, corrections, INDEX, 0),
      new Set(found.map((m) => m.id)),
      extraSituationRefs
    ),
    voice,
    chatHits(
      words,
      o,
      vector,
      { candidates: chat, near: near.chats },
      asked.limit
    ),
    mailHits(
      words,
      o,
      vector,
      { candidates: mail, near: near.mail },
      asked.limit
    ),
  ]);
  const inEpisodes =
    o.withLifeNames === true
      ? (readIndex((db) => lifeNamesOfEpisodes(db, found)) ?? undefined)
      : undefined;
  const lines = withIndex((db) => [
    ...(note === undefined ? [] : [note, ""]),
    ...situations,
    ...(found.length > 0
      ? [
          "Episodes (what happened):",
          ...found.map((m) => episodeLine(m, inEpisodes)),
          ...(ranked.length > limit
            ? [`(the best ${limit}: narrow with \`from\` and \`to\`)`]
            : []),
          "",
        ]
      : []),
    ...(foundSummaries.length > 0
      ? [
          "Conversation summaries (long conversations recorded in person, written from every line; `fetch <ref>` opens one):",
          ...foundSummaries.map(summaryLine),
          ...(rankedSummaries.length > limit
            ? [`(the best ${limit}: narrow with \`from\` and \`to\`)`]
            : []),
          "",
        ]
      : []),
    ...(typeof summaries === "string" ? [summaries, ""] : []),
    "Observations and units:",
    ...matchedLines(
      db,
      rankedIds(near.observations, candidates.observations.held),
      rankedIds(near.units, candidates.units.held),
      d,
      o.withLifeNames,
      limit
    ),
    "",
    `Voice (exact spoken words, the best ${voiceLimit}: narrow with \`from\`/\`to\` for others; each: the moment's ref, its time, its conversation's id. \`fetch\` opens either; a link to the ref plays that moment, a link to the id the whole conversation):`,
    ...voiceLines,
    "",
    "Chats and notes (the best passages: a chat's messages close in time, a note's version, or one photo with its place, scenes, words and description; each heading says where to read more):",
    ...chats,
    "",
    `Mail (no newsletters: the best ${mailLimit} thread-days; each its unit, \`fetch <unit>\` for the thread):`,
    ...mailLines,
  ]);
  phases.formatMs = roundMs(performance.now() - formatStarted);
  onPhases?.(phases);
  return lines;
}

/**
 * The situations a search opens with, so its hits are read knowing where things stand: whole, those of the people
 * `words` name (him aside); then, from every other situation, his own too (as long as his life is busy, one read away),
 * the parts citing an episode the search shows (`shown`). `episodes`: those there are.
 */
export async function readSituations(
  words: string,
  episodes: StandingEpisodes | ((cited: string[]) => StandingEpisodes),
  shown: ReadonlySet<string>,
  extraSituationRefs: (ref: string) => readonly string[]
) {
  const { names, nameOf, refOf, truth } = await readPeople();
  const aliases = (ref: string) =>
    directoryPartiesOf(truth).find((p) => `person:${p.id}` === ref)?.aliases ??
    [];
  const refs = await readSituationRefs();
  const whole = refs.filter(
    (ref) =>
      ref !== OWNER && holdsName(words, [names.get(ref), ...aliases(ref)])
  );
  const title = (ref: string) =>
    ref === OWNER
      ? `${readOwnerName()}'s situation`
      : `Situation with ${nameOf(ref)}`;
  // Each situation read once; of the others only the parts citing a shown episode, so one episode read serves all.
  const blocks = [
    ...whole.map((ref) => ({
      parts: readSituationParts(ref),
      ref,
      title: title(ref),
    })),
    ...refs
      .filter((ref) => !whole.includes(ref))
      .map((ref) => ({
        parts: readSituationParts(ref).filter((p) =>
          p.cites.some((id) => shown.has(id))
        ),
        ref,
        title: `${title(ref)}, on the episodes below`,
      })),
  ].filter((b) => b.parts.length > 0);
  const standing =
    typeof episodes === "function"
      ? episodes(citedOf(blocks.flatMap((b) => b.parts)))
      : episodes;
  return blocks.flatMap((b) =>
    situationBlock(
      b.title,
      standingPartsOf(b.ref, b.parts, standing, refOf, extraSituationRefs)
    )
  );
}

export { clipFlat, excerptOf } from "./excerpt";
export { CJK_OR_THAI } from "./screen-words-index";
export { readRespellings, spelledAs } from "./respelling";
export { startsWords } from "./text-match";
export {
  openScreenWords,
  readScreenWordsDaySummary,
  screenWordsFoundWithMeaning,
  searchScreenWordsForPhone,
} from "./screen-words-read";
export type { ChatSearchHit, IndexedSource } from "./chat-search-index";
export {
  ChatSearchCursor,
  chatsNamedOf,
  indexChatsOnce,
  searchChatIndex,
} from "./chat-search-index";
