import type { Database } from "bun:sqlite";

import { z } from "zod";

import { DAY, SECOND } from "../core/clock";
import { parseJsonWith } from "../core/json";
import { deletionsNow } from "../memory/corrections/corrections";
import { isProviderFailure } from "../wire/main-session-wire";
import { AGENT_SERVICE_RUN } from "./agent-service-read";
import { hasTable } from "./agent-service-shape";
import type { HandedKind } from "./agent-service-turn-reads";
import { HANDED_END, HANDED_END_JOINS } from "./agent-service-turn-reads";
import { handedCursorJoin, handedRecordName } from "./handed-work-reads";

/** The cards an entry's acts name. */
const CardActs = z.array(z.object({ requestForOwner: z.string().optional() }));

/**
 * Entry `entry`'s handed work, oldest first, one row per assignment: its oldest ask still owed a result (the
 * one its running turn began on), else its newest. Each with its kind, since when, its matter, and whether it runs.
 */
export const handedWorkOfEntry = (db: Database, entry: number) => {
  const rows = db
    .query<
      {
        ask: string;
        assignment_id: string;
        handed_at: string;
        kind: HandedKind;
        matter: string | null;
        owed: number;
        running: number;
      },
      [number]
    >(
      `select c.value is not null and json_extract(c.value, '$.deliveredAt') is null as owed, h.ask, h.kind, h.handed_at, h.assignment_id, s.matter_id as matter, ${HANDED_END} is null as running from handed_work h ${HANDED_END_JOINS}
        ${handedCursorJoin("left")}
        where h.entry_id = ? group by h.ask order by h.handed_at, h.rowid`
    )
    .all(entry);
  const shown = new Map<string, (typeof rows)[number]>();
  for (const h of rows) {
    if (shown.get(h.assignment_id)?.owed !== 1) {
      shown.set(h.assignment_id, h);
    }
  }
  return [...shown.values()].sort((a, b) =>
    a.handed_at.localeCompare(b.handed_at)
  );
};

/** Whether an agent works now on something entry `entry` handed over: its assignment is open and has an open turn, or it was handed over after `since` and no turn on it ended yet. Queued or waiting work doesn't count. */
export const isHandedWorkRunning = (
  db: Database,
  entry: number,
  since: string
) =>
  db
    .query(
      `select 1 from handed_work h ${HANDED_END_JOINS} where h.entry_id = ?1 and s.closed_at is null
        group by h.ask
        having (h.handed_at >= ?2 and ${HANDED_END} is null)
          or exists (select 1 from turn o where o.assignment_id = h.assignment_id and o.ended_at is null and o.${AGENT_SERVICE_RUN})`
    )
    .get(entry, since) !== null;

/** The phone needs a begun turn, not the estimate window used for handed work. A delivered update remains visible after later turns. */
export function handedActivityOf(
  db: Database,
  entry: number,
  h: { ask: string; assignment_id: string; handed_at: string }
) {
  return (
    db
      .query<
        {
          activity:
            | "stopped"
            | "reported"
            | "running"
            | "failed"
            | "unknown"
            | "assigned";
        },
        [string, string, string]
      >(
        `select case
      when json_extract(c.value, '$.stoppedAt') is not null then 'stopped'
      when json_extract(c.value, '$.result.isFailure') = 1 then 'failed'
      when json_extract(c.value, '$.deliveredAt') is not null then 'reported'
      when t.outcome in ('failed','cut') then 'failed'
      when s.closed_at is not null then 'unknown'
      when t.begun_at is not null and t.ended_at is null then 'running'
      else 'assigned' end as activity
    from assignment s
    left join cursor c on c.name = ?2
    left join turn t on t.id = (select id from turn where assignment_id = ?1 and started_at >= ?3 and ${AGENT_SERVICE_RUN} order by id desc limit 1)
    where s.id = ?1`
      )
      .get(h.assignment_id, handedRecordName(entry, h.ask), h.handed_at)
      ?.activity ?? "unknown"
  );
}

/** Whether a queued event `base` (or one matching `glob`) is neither consumed nor dropped yet. */
export const hasPendingEventMatching = (
  db: Database,
  base: string,
  glob: string
) =>
  Boolean(
    db
      .query(
        "select 1 from event where (event_id = ?1 or event_id glob ?2) and consumed_at is null and dropped_at is null"
      )
      .get(base, glob)
  );

/** Every record state Life has told him now, as the entries' `ask_key` keep them. */
export const toldNowKeys = (db: Database) =>
  new Set(
    db
      .query<{ key: string }, []>(
        "select ask_key as key from thread_entry where kind = 'told_now' and ask_key like 'told:%'"
      )
      .all()
      .flatMap((r) => r.key.slice("told:".length).split("+"))
  );

/** What Life told him now since `since`, oldest first (`kind` `told_now`; excludes any legacy `peer_*` rows). */
export const toldNowSince = (db: Database, since: string) =>
  db
    .query<{ at: string; id: number; refs: string; said: string }, [string]>(
      "select id, asked_at as at, answer as said, refs from thread_entry where kind = 'told_now' and (ask_key is null or ask_key not like 'peer_%') and deleted_at is null and asked_at >= ? order by asked_at, id"
    )
    .all(since);

/** Worker late-reply / recurring updates (`insertLateReplyEntry` with an active worker turn) since `since`, oldest first. */
export const workerUpdatesSince = (db: Database, since: string) =>
  db
    .query<{ at: string; id: number; refs: string; said: string }, [string]>(
      "select id, asked_at as at, answer as said, refs from thread_entry where follows is not null and turn_id is not null and answer is not null and deleted_at is null and asked_at >= ? order by asked_at, id"
    )
    .all(since);

/** His words told to matter `id`'s workers, oldest first; a deleted thread entry's never. Its kind: `redraft` is a change he asked of a draft. */
export const toldOnMatterOf = (db: Database, id: string) =>
  db
    .query<{ at: string; kind: string; words: string }, [string]>(
      "select min(h.handed_at) as at, h.kind, e.words from handed_work h join assignment s on s.id = h.assignment_id join thread_entry e on e.id = h.entry_id where s.matter_id = ? and e.deleted_at is null and e.words is not null group by h.entry_id, h.kind order by min(h.handed_at), h.rowid"
    )
    .all(id);

/**
 * Every entry of the turns that made `cards` (asked from a day before `oldest`), oldest first, with the cards each made:
 * a card is kept on its turn's first entry, and what he added while the turn ran is on the entries after it. A deleted one
 * is there with its mark, so what rests on it can go too.
 */
export const entriesOfCards = (
  db: Database,
  cards: readonly string[],
  oldest?: string
) => {
  if (cards.length === 0 || oldest === undefined) {
    return [];
  }
  const from = new Date(Date.parse(oldest) - DAY).toISOString();
  const wanted = new Set(cards);
  const rows = db
    .query<
      {
        acts: string;
        asked_at: string;
        deleted_at: string | null;
        id: number;
        refs: string;
        turn_id: number | null;
        words: string | null;
      },
      [string]
    >(
      "select id, asked_at, words, refs, turn_id, acts, deleted_at from thread_entry where asked_at >= ? order by id"
    )
    .all(from)
    .map(({ acts, ...e }) => {
      const fromActs = parseJsonWith(
        acts,
        CardActs,
        "thread entry acts"
      ).flatMap((a) =>
        a.requestForOwner !== undefined && wanted.has(a.requestForOwner)
          ? [a.requestForOwner]
          : []
      );
      // `blankThreadEntries` clears `acts` and keeps opaque card ids in `refs` so a deleted ask stays linked to its card.
      const fromDeletedRefs =
        e.deleted_at === null
          ? []
          : parseJsonWith(
              e.refs,
              z.array(z.string()),
              "thread entry refs"
            ).filter((r) => wanted.has(r));
      return {
        ...e,
        cards: [...new Set([...fromActs, ...fromDeletedRefs])],
      };
    });
  const byTurn = new Map<number, string[]>();
  for (const e of rows) {
    if (e.turn_id !== null && e.cards.length > 0) {
      byTurn.set(e.turn_id, [...(byTurn.get(e.turn_id) ?? []), ...e.cards]);
    }
  }
  return rows.flatMap((e) => {
    const made =
      e.turn_id === null ? e.cards : (byTurn.get(e.turn_id) ?? e.cards);
    return made.length > 0 ? [{ ...e, cards: made }] : [];
  });
};

/** His words handed to assignment `id`, oldest first, each entry once: what its work was asked for. */
export const handedWordsOfAssignment = (db: Database, id: string) =>
  db
    .query<{ id: number; refs: string; words: string | null }, [string]>(
      "select e.id, e.refs, e.words from thread_entry e where e.id in (select entry_id from handed_work where assignment_id = ?) and e.deleted_at is null and e.words is not null order by e.id"
    )
    .all(id);

/** A quiet line's ref, as a deletion names it (`threadEntriesHolding`): its assignment and its revision, so a deletion hides that line only; the agent service deletes it on its tick. */
export const quietLineRefOf = (line: { assignment_id: string; rev: string }) =>
  `quiet:${line.assignment_id}@${line.rev}`;

/** Whether a deletion named this quiet line (hidden until the agent service deletes it). */
export const isQuietLineDeleted = (line: {
  assignment_id: string;
  rev: string;
}) => deletionsNow().refs.has(quietLineRefOf(line));

/** Assignment `id`'s quiet line (docs/glossary.md): what its agent last said it does now and when it expects the work done; none before it gave one, or once a deletion named it. */
export function quietLineOf(db: Database, id: string) {
  if (!hasTable(db, "quiet_line")) {
    return undefined;
  }
  const line = db
    .query<
      {
        assignment_id: string;
        at: string;
        doing: string;
        eta: string | null;
        rev: string;
      },
      [string]
    >(
      "select assignment_id, doing, eta, at, rev from quiet_line where assignment_id = ?"
    )
    .get(id);
  return line && !isQuietLineDeleted(line) ? line : undefined;
}

/**
 * The non-deleted thread entries reacted to since `since` (ms): their last reaction (the writer appends each new one last,
 * `react`) is at or after it, read by the whole second through `thread_entry_reacted_at`; a caller keeps its exact instant.
 */
export const reactedThreadEntriesSince = (
  db: Database,
  since: number
): { answer: string | null; id: number; reactions: string; refs: string }[] =>
  db
    .query<
      { answer: string | null; id: number; reactions: string; refs: string },
      [number]
    >(
      "select id, answer, reactions, refs from thread_entry where reactions != '[]' and deleted_at is null and unixepoch(json_extract(reactions, '$[#-1].at')) >= ?"
    )
    .all(Math.floor(since / SECOND));

/** Every quiet line's words, by assignment; none in a store the agent service has not opened since quiet lines came. */
export const quietLinesOf = (db: Database) =>
  hasTable(db, "quiet_line")
    ? db
        .query<{ assignment_id: string; doing: string; rev: string }, []>(
          "select assignment_id, doing, rev from quiet_line order by assignment_id"
        )
        .all()
    : [];

/** Delivery health needs only the entry id and timing, including whether he deleted it. */
export const askTimingOf = (db: Database, key: string) =>
  db
    .query<
      { id: number; answered: string | null; deleted: string | null },
      [string]
    >(
      "select id, answered_at as answered, deleted_at as deleted from thread_entry where ask_key = ?"
    )
    .get(key);

const newestInstantOf = (times: readonly string[]): string | null => {
  let best: { at: string; ms: number } | undefined;
  for (const at of times) {
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && (best === undefined || ms > best.ms)) {
      best = { at, ms };
    }
  }
  return best?.at ?? null;
};

/**
 * Latest main-session provider answer and provider failure timestamps (from `thread_entry`, bounded scans).
 * Times only, never text; distinguishes real provider answers (`turn_id` set) and `PROVIDER_FAILURE` / `StoredFailure`
 * errors from voice refusals, Stop, or local stream/host interruptions.
 */
export const readProviderTurnTimes = (
  db: Database
): { lastAnswerAt: string | null; lastFailureAt: string | null } => {
  const answers = db
    .query<{ answered_at: string }, []>(
      "select answered_at from thread_entry where turn_id is not null and follows is null and answer is not null and error is null and answered_at is not null order by id desc limit 20"
    )
    .all();
  const failures = db
    .query<{ answered_at: string; error: string }, []>(
      "select answered_at, error from thread_entry where follows is null and error is not null and answered_at is not null order by id desc limit 200"
    )
    .all();
  return {
    lastAnswerAt: newestInstantOf(answers.map((r) => r.answered_at)),
    lastFailureAt: newestInstantOf(
      failures
        .filter((r) => isProviderFailure(r.error))
        .map((r) => r.answered_at)
    ),
  };
};
